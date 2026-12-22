# How does the agent move through its gates?

Vidar's prompt has long told the agent to read before it edits, to do every part of a request, and to call
something done only when it works. The agent still skipped these rules now and then, because a sentence in
a prompt is only advice. A **gate** turns a rule into a check in the loop (`packages/harness/src/engine.ts`).
A turn that fails a gate does not go ahead; the agent gets an error that says what to do instead (ADR 0041).

There are four gates. The owner turns each one on or off in Settings › Agent behaviour › Gates. Reading
before a change starts on. Checks, proof and the completion review start off, so the plan is the agent's
own list, as omp's is, until the owner asks for more (ADR 0041, amended). An agent cannot change a gate for
itself.

## 1. Checks: every step says how it will be shown to work

A plan step (`TodoItem`) carries two new fields besides its text:

- `surfaces`: where the step shows up: `desktop`, `phone`, `service`, `bot`, `device`, `text` (the English
  and Turkish catalogs), `docs`, or a free word;
- `check`: how it will be shown to work, such as "`bun test …`" or "a picture at 375 px".

When the agent writes its plan with the `todo` tool, `createTodo` (`todo.ts`) refuses an open step without a
check. The whole change is refused and the plan stays as it was:

```text
The plan was not changed:
- Step 1 ("Fix the dialog") has no check: say how it will be shown to work …
```

## 2. Read first: no change to a file nobody looked at

`ResearchTrail` (`gates.ts`) remembers every path that `read`, `grep`, `glob`, `ast_grep` and `lsp` touched
(a search without a path counts as the whole working folder). Reads by helper agents count too.

Before an `edit`, `write`, `delete` or `move` runs, `runTool` asks the trail about the target. The change
may go ahead if the file itself, its folder or any parent folder up to the working folder was read.
Otherwise the call fails before the approval card would even show:

```text
Read before you change src/app.ts: read the file (or grep or glob its folder …) first …
```

A file the agent changed counts as read, so it can edit what it just wrote. The trail is forgotten
whenever the conversation forgets the reads (a compaction, a rewind, a clear), just as the re-read guard
forgets them.

## 3. Proof: done means shown, not said

Marking a step `done` needs `proof`: a test's result, a picture, a file and line, a tool result, or the
owner's words. A step that touches `desktop` or `phone` needs more. The agent must have pictured the page at
that width during this message of the owner:

| Surface | A picture at |
| --- | --- |
| `desktop` | 1024 px or wider |
| `phone` | 480 px or narrower |

`ui_responsive` and `ui_screenshot` (`ui.ts`) tell the loop the width each picture was laid out at, so the
check is free. A step proven in an earlier message keeps its proof and is not asked again.

A step the agent built but could not check is **untried**, with the reason. It counts as closed, so plan
reminders let the turn end, but it never reads as done (see "Why did the agent mark a step not tried?").

## 4. Completion review: the plan against the owner's words

The agent may finish its turn with every step closed. If the plan changed during this message, the loop
first makes one more model call: `reviewCompletion` in `review.ts`. The call uses the profile's reviewer or
advisor model, or the turn's own model when the profile has none. On the turn's own model it is the
conversation's next request with the review asked for in one more message, so the conversation before it is
read from the prompt cache (ADR 0063). Another model gets only that message, under the review's instructions
as its system prompt. The message holds:

- the owner's message and anything they sent while the agent worked, word for word;
- the final plan with surfaces, checks, proofs and reasons;
- the files the agent changed.

It answers with **gaps** of three kinds:

| Kind | What it means |
| --- | --- |
| `missing` | the owner asked for something no step covers |
| `place` | a broad ask ("everywhere", "on the phone too") names a place the plan left out |
| `unproven` | a done step's proof does not show what the step says |

Each missing work or left-out place becomes a new open step. An unproven step is reopened. The agent goes
back to work with a reminder that lists them. The review runs at most twice per owner message, so it cannot
keep a turn going for ever. A review that fails (no account, an answer that is not JSON) lets the turn end
and says why.

## What you see

- **The plan** above the thread shows each step's surfaces and its check, proof or reason. "Not tried"
  steps are counted apart from done ones.
- **A refused call** shows as a failed tool call whose result says which gate stopped it.
- **A "Completion review" row** says "Nothing missing", lists the gaps it opened, or says it could not run.
- **A "Plan report" card** ends the turn. It comes from the plan itself (the `plan_report` event), not
  from the model's summary, so you read what is done, not tried or dropped without trusting prose.

## Where it does not apply

- A consultation from another computer passes no gates.
- Claude Code and omp runs are other engines with their own loops.
- The gates hold Vidar's own agent: chats, runs and bots.
