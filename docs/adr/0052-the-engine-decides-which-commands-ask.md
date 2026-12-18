# 0052. The engine decides which commands ask

Status: accepted (2026-12-18)

## Context

Every `shell` call of Vidar's agent had the tier `exec`. In Always ask and Write mode, `git status` asked
exactly like `rm -rf src`, so the owner switched to YOLO, where nothing asks, not even a force push. The
harness work of the current phase (roadmap, Current, step 4) takes other agents' useful ideas in Vidar's own
way. Side by side:

| Source | What it does | What Vidar takes | What it leaves |
| ------ | ------------ | ---------------- | -------------- |
| opencode | ordered `{permission, pattern, action}` rules, last match wins, per agent | owner rules with three effects, per folder | last-match-wins: one later `allow *` silently undoes a deny |
| Claude Code | allow / ask / deny lists, deny > ask > allow; compound commands split and checked per part; a built-in read-only set | the precedence, the per-part allow, a read-only set | prefix syntax `Bash(git push:*)`; rules in project files the agent itself can edit |
| Hermes | a fixed list of dangerous patterns that always ask; a "smart" model approval | the always-ask list, tested on raw text | a model as the one that grants: here a model never grants |
| pi | no permission system (trusts the user's sandbox) | — | — |
| Vidar today | approval modes, tiers, `alwaysAsk`, `unasked`, the advisor's blocker, approval cards on every surface | all of it: the decision only sets the existing fields | — |

## Decision

1. **One decision per shell call, made by the engine** (`packages/harness/src/command-rules.ts`):
   deny rule › ask rule › allow rules › risky pattern › read-only › unknown. It only sets what the loop
   already honours: `refusal` (new: refused before asking), `alwaysAsk`, `unasked`, `tier: "read"`. Nothing
   else in `engine.ts` changes, and the approval mode keeps deciding `unknown`.
2. **Read-only is proven, not guessed** (`command-check.ts`): a conservative parser refuses every construct
   that could run something else; each command in the table checks its own arguments. A read-only command
   runs as a read in every mode, plan mode included.
3. **Risky is matched on the raw text** and asks in every mode, YOLO and bots included. Builds may still
   delete their own output folders, and `--force-with-lease` to a feature branch does not ask, so the
   owner's follow-up task keeps working.
4. **Rules are the computer's, kept by the service** (`ui_state` `command_rules`), changed only by the owner
   in Settings (`command_rules_set`, owner role, refused to `vidar_do`). Not in project files: an agent in
   Write mode can edit files, and a rule it could write would be no rule. Deny and ask match the pattern
   anywhere in the raw text; allow must match whole parsed parts.
5. **The decision is recorded** as `tool_result.permission { verdict, reason, rule? }` (protocol 118,
   additive; `verdict` is a plain string so a later kind does not break older clients). It is also the hook
   for a later model layer: such a layer may only look at `unknown` and may make a call ask; it never makes
   anything `read`, `allow` or unasked by itself.
6. **Failure keeps today's behaviour**: if deciding throws, the call stays `exec` and the mode decides.

## Threat model

The agent (or a prompt injection it read) wants to run a command the owner would not allow without asking.

- **Hiding a write inside a read**: sequences, pipelines, subexpressions, script blocks, call operator,
  splatting, .NET calls, redirection, aliases with `&`, environment assignments and quoting tricks all make
  the command `unknown` or are split and checked part by part.
- **Argument injection** (a file named `-delete`, a variable that expands to flags): sh words with `$` or file
  patterns are refused by commands with writing flags; PowerShell does not re-split a variable's value.
- **Loosening the rules**: rules live in the service's database, changeable only from the owner's window.
- **Hiding a risky command from the patterns**: patterns run on raw text, quoted or nested.

Known escapes, accepted for now:

- A destructive command the patterns do not know is `unknown`; in YOLO it runs (as before this change).
  Examples: `python -c "shutil.rmtree(...)"`, `[IO.Directory]::Delete(...)`, a script file.
- Repository configuration can run programs during read-only git commands (`core.fsmonitor`, diff
  drivers, textconv). In Write mode the agent can edit `.git/config` and then run `git status` unasked.
- A deny rule matches text, not meaning: `Remove-Item` does not catch `rm`, `del` or `ri`.
- Writing directly into the service's SQLite database from a YOLO shell could change the stored rules.
- `--force-with-lease` without a branch name pushes the current branch, which may be `main`.
- Raw-text risk patterns also match inside harmless text (`rg "DROP TABLE"`): those ask.
- `PATH` is trusted: a program earlier on `PATH` with a read-only name (`git.exe`) runs as read.
- A risky operation spelled in a way no pattern knows (through a variable, a script's own name) is `unknown`: it asks only in modes that ask for `unknown`.

## Consequences

- Read-only shell commands stop asking in Always ask and Write; the measured share is 36 of 212 commands
  (17 %) in this computer's history. Risky ones ask even in YOLO; none of the 212 was risky.
- `COMMAND_RULES_MAX` (200) is provisional: no owner rules exist yet to measure against. Measure it from the
  `command_rules` value once the owner has used the setting for a month.
- The regenerable folder list and the risk patterns are judgement, not measurement; extend them from
  `tool_result.permission` records (`verdict: "risky"` the owner allowed every time).
