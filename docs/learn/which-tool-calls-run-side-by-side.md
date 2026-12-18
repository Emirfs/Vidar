# Which tool calls run side by side?

A model often asks for several tool calls in one answer: read three files, or write three new files. Vidar's
loop (`runTurn` in `packages/harness/src/engine.ts`) walks through them in the model's order and cuts them
into runs. A run of calls goes at once (`Promise.all`); the next run starts when it is done.

## Two kinds of run

| Run | Which calls | Why they cannot get in each other's way |
| --- | --- | --- |
| reads | consecutive calls of tier `read`, except `ask`, `todo`, `notes`, `rewind`, `cd`, `task`, `memory`, `handover` (`SEQUENTIAL_READS`) and a call the advisor blocked | they change nothing |
| file changes | consecutive `write` and `edit` calls on independent files (`parallelChange`) | each changes exactly the one file its `path` names, and no two files in the run are the same or one inside the other |

Everything else runs alone, in order: a `move` (two places), a `delete` (may take a folder), a `shell`
command (can touch anything; two commands in the same folder are not independent), tools reached through
`call_tool`, and every call of other tiers. Reads and changes never share a run, so a read never sees a file
half written, and the read-first gate (ADR 0041) still sees every read before the change it allows.

A file change joins a run only when:

- the turn's approval mode lets file changes through without asking (`write` or `yolo`), so no approval
  card is involved;
- the advisor did not object to it;
- the conversation is not in plan mode;
- `AgentStart.parallelChanges` is not off.

"Independent" is decided on the absolute path, without case on Windows and macOS: `a.txt` and `./a.txt` are
one file and wait for each other; `src` and `src/x.ts` are nested and wait too.

## What stays the same

- **Order of results.** The model gets the results in the order it asked for them, whichever finished first.
- **Approvals.** Calls that do ask still ask one at a time (`asking` in `runTool`): a second card never
  appears while one is open.
- **Steering.** A message you send while the agent works reaches the model after the running run of calls,
  as it did after a run of reads; the calls planned after it are skipped.
- **Checkpoints.** Every changed file is kept before its first change (`Checkpoints.beforeWrite` stores the
  snapshot before it waits, so two calls on one file could not take two), and the turn's checkpoint undoes
  them all.
- **Prewalk.** The first file change hands the turn to the cheaper model once; the others in the run do
  nothing more.

## Measuring it

The eval set has a task made for it (`feature-three-locales`: three new files and an index). Compare with
the switch off:

```sh
bun run eval -- --a anthropic/claude-haiku-4-5 --b-session '{"parallelChanges":false}'
```

The table's tool time and wall time show the difference; the passes show that nothing was lost. It has not
been run on a real model yet.
