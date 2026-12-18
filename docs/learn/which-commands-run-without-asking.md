# Which shell commands run without asking?

Before command rules, every `shell` call of Vidar's agent had the same tier (`exec`): `git status` asked
exactly like `rm -rf`. In Write mode that meant a question for every look around, so the owner moved to
YOLO, where nothing asks at all. Now the engine decides per command, in this order
(`packages/harness/src/command-rules.ts`, `decideCommand`):

| Order | What matches | What happens | Event `verdict` |
| ----- | ------------ | ------------ | --------------- |
| 1 | an owner's **deny** rule | refused in every mode, YOLO included; nothing runs | `deny` |
| 2 | an owner's **ask** rule | waits for the owner in every mode | `ask` |
| 3 | **allow** rules cover every part | runs unasked (plan mode still refuses it) | `allow` |
| 4 | a **risky** pattern | waits for the owner in every mode | `risky` |
| 5 | every part **only reads** | runs as a read: unasked in every mode, plan mode too | `read` |
| 6 | anything else | the approval mode decides, as before | `unknown` |

The decision travels with the call (`PreparedCall.permission`) and is stored on its `tool_result` event
(`permission: { verdict, reason, rule }`). Open a shell step in a chat to see the line: "Only reads: ran
without asking", "Risky: asked first in every mode" and so on.

## 1. How "only reads" is decided
`packages/harness/src/command-check.ts`, `classifyCommand(command, shell)`. It is pure: text in, class out.

- `parseCommand` splits the command into simple commands at `;`, `&&`, `||`, `|` and line breaks and takes
  the quotes off. It **refuses** anything it does not follow completely: `$(…)`, backticks, `( )`, `{ }`
  (script blocks), `<`, a single `&` (background job, PowerShell's call operator), `@` (splatting),
  `::` (.NET calls), `--%`, typographic quotes, and output redirection except to `$null` / `/dev/null` or
  one stream into another (`2>&1`). A refused command is never `read`.
- Every simple command must be in a table of read-only commands, by its bare name (`git.exe` counts as
  `git` in PowerShell; a path such as `.\git.exe` does not count). Each entry checks its arguments:
  `git` only with subcommands that read (`status`, `log`, `diff`, `branch -a`, `config --get` …) and never
  with `-c`, `--output`, `--ext-diff`; `find` without `-exec`/`-delete`; `sort` without `-o`; `uniq` with one
  operand; `rg` without `--pre`; `gh pr view/list/diff/checks`; a toolchain asked for its version only.
- In sh, a word with `$` or a file pattern is "dynamic": the shell may turn it into flags (a file named
  `-delete`), so commands whose flags can write refuse dynamic words.
- PowerShell runs `-NoProfile` (`shell.ts`), so its aliases are the built-in ones.

## 2. How "risky" is decided
A list of patterns tested against the **raw** text, so it errs towards asking: quoting the command inside
`bash -c "…"` or `cmd /c …` does not hide it. The groups: recursive delete, force push / mirror / remote
delete, `reset --hard` and other ways to throw away work, disks and power, the registry, permissions and
accounts, dropping database data, publishing and deploying, piping a download into a shell, stopping
processes by name (that can stop Vidar's own service), and the fork bomb.

One exception keeps builds quiet: a recursive delete whose every target is a relative folder a build makes
again (`node_modules`, `dist`, `build`, `target`, `.next`, `coverage`, …) is not risky by itself.
`--force-with-lease` to a branch other than `main`/`master` is not risky either, so the follow-up task's
rebase-and-push keeps working.

## 3. The owner's rules
Settings › Agent › Behaviour › Command rules (`CommandRulesSettings.tsx`), kept by the service in
`ui_state` `command_rules` (`apps/service/src/command-rules.ts`) and handed to the harness once with
`setCommandRules`; each call reads the current list. A rule is words with `*` for any text, without case;
`git push *` also matches `git push`. It applies everywhere or in one saved project's folder and below.

- `deny` and `ask` look for the pattern **anywhere** in the raw command (from a word's start to a word's
  end), so `echo x; git push`, `bash -c "git push"` and `$(git push)` are all caught.
- `allow` must match a **whole** simple command, and only applies when the command parses: every part
  must be allowed by a rule or only read by itself (`git status; bun test x` with `bun test *` allowed).
- An allow is the only thing that lets a risky command run unasked: it is the owner's explicit word.

An agent cannot change the rules: `command_rules_set` is owner-only and `vidar_do` refuses it
(`vidar-control.ts`).

## 4. When something goes wrong
If deciding throws, the call stays as the shell tool prepared it: tier `exec`, so it asks as it did before.
`unknown` keeps today's behaviour too. A model's answer never grants anything; a later "decide" layer may
look at `unknown` commands, but the read and risky classes and the owner's rules stay the engine's.

## 5. What it does not stop
See ADR 0052 for the threat model. In short: commands the patterns do not know (a Python one-liner that
deletes a tree, `[IO.Directory]::Delete` is `unknown`, so YOLO runs it); a repository's own git config
(`core.fsmonitor`, diff drivers) running a program during `git status`; and a deny rule written for
`Remove-Item` not catching its alias `rm`: name each alias you mean.

## 6. What it measured
Over the 212 shell commands in this computer's Vidar database (2026-12-18), the classifier calls 36 (17 %)
read-only, 0 risky and 176 unknown. Most unknowns are builds and tests (`bunx`, `bun`), git writes, and
PowerShell with a script block or parentheses, which the parser refuses on purpose.
