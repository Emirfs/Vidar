# How does the eval set measure a change to the loop?

A change to Vidar's own loop (a summary made in the background, tools that run side by side, a cheaper
model for helpers) is meant to save time or money without losing quality. "Without losing quality" has to
be shown, not said. The eval set shows it: the same small tasks, run before and after the change, with a
pass or a fail for each and what each run cost.

## The tasks

`EVAL_TASKS` in `packages/harness/src/eval/tasks.ts` holds 20 tasks of the kinds of work this repository
is made of: fixing a bug, adding a small feature, renaming across files, writing tests, finding something
in a 3 000-line file or among 40 files, reading a command output too long for the model to see whole,
changing one line of a big file, adding Turkish lines, documenting a setting, removing duplicated code.

Each task has:

| Part | What it is |
| --- | --- |
| `files` | a small project, written to a fresh temporary folder |
| `prompt` | what the agent is asked, as the owner would write it |
| `hidden` | the check's own files, written only after the agent has finished, so it cannot read or change them |
| `check` | a command run in the folder; exit 0 is a pass (usually `bun test ./__eval__/` or `bun ./__eval__/check.ts`) |
| `solve` | a reference solution |

The set tests itself (`tasks.test.ts`): every check must fail on the untouched project and pass after
`solve`. A task whose check passes untouched would measure nothing; one that fails after `solve` would
blame the agent for the set's own mistake.

Some tasks are there for a particular part of the loop. `long-output-failed-job` prints 4 000 lines and
the failed one sits where a long result is cut (the first 12 000 and last 4 000 characters are kept, the
middle is archived), so it shows whether the agent gets the cut part back. `feature-three-locales` writes
three independent files. `big-file-one-line` fails if anything but the one line changed.

## A run

`runEvalTask` (`runner.ts`) starts the loop with `startAgent`, as a run of the `vidar` engine would be:
mode `run`, YOLO, nobody watching (`unattended`: no forced first plan, no completion review), the core
tools with every group behind `load_tools`, and the owner's default gates. An approval is allowed and a
question gets "nobody is watching, decide yourself". When the turn ends the check runs. A turn still
working after 15 minutes is stopped and fails.

What a run cost is read from its own events (`measure`): model calls, tool calls, tokens, cost from the
`usage` events, and where the time went from `timingOf` ("Where does a turn spend its time?").

## Variants and the table

A variant is a model plus whatever a change switches: a profile, gate settings, or any `AgentStart`
setting. `runEval` runs every task on every variant (and `repeat` times), and `evalTable` writes one row per
task and one column per variant, then each variant's totals and how it compares with the first:

```text
| Task | A | B |
| fix-plural (fix) | pass · 3 calls · 21k · $0.041 · 12.0s | pass · 3 calls · 21k · $0.012 · 9.1s |
…
B against A: passed +0, calls -4%, tokens -2%, cost -71%, wall time -24%
```

(The numbers above show the shape, not a measurement.)

## Running it on a real model

The set's own tests and the runner's tests use scripted models and run in CI. A run on a real model spends
money, so only the owner starts one:

```sh
bun run eval -- --a anthropic/claude-sonnet-4-5 --b anthropic/claude-haiku-4-5 --estimate
bun run eval -- --a anthropic/claude-sonnet-4-5 --b anthropic/claude-haiku-4-5 --out eval.json
```

`--estimate` measures the first request's size without calling a model and prices the run from the
catalog. Its other numbers (12 calls per task, 2 500 tokens added per call, 400 written) are guesses until
a real run's table replaces them (`ESTIMATE` in `runner.ts`). The command reads the service's accounts
from its database, read-only, and uses API keys and local models only unless `--logins` is given. The calls
do not reach the ledger; the table says what they cost.
