# How does a run work?

A **run** is one agent working on one prompt in one folder, from the moment you press Enter until you
finish or stop it. This note follows one run through the code.

## 1. You start it
On the Conversations page you pick an engine (cockpit agent, Claude Code, omp) and a folder, or use the
new-run dialog (`apps/desktop/src/NewRunDialog.tsx`). Either sends one message to the service:

```json
{ "type": "run_start", "id": "r7", "cwd": "~/GitHub/app", "engine": "claude", "prompt": "Fix the failing test" }
```

The folder is any folder, like the one a terminal opens in. Without `cwd` the run uses the project's
folder (`projectId`), and without either your home folder. There is nothing to register first: a
**project** is only a saved folder that groups the runs inside it, worked out each time the list is
built (`projectFor` in `apps/service/src/projects.ts`).

The `id` is only for the reply: the service answers with an `ack` carrying the same id, so the button
knows whether it worked and can show the error right next to itself.

## 2. The service starts an engine
`RunManager.start` (`apps/service/src/runs.ts`) saves the run in SQLite, records your prompt as the
first event, and calls `engine.start(...)`. An **engine** is an adapter that speaks to one agent
program:

| Engine | How we talk to it |
| --- | --- |
| Claude Code | The Claude Agent SDK: a TypeScript library that runs Claude Code and streams JSON messages back (`packages/engines/src/claude.ts`) |
| omp | `omp --mode rpc`: a child process that reads JSON lines on stdin and writes JSON lines on stdout (`packages/engines/src/omp.ts`) |

Each adapter translates its agent's own messages into **one shared event list** (`RunEvent` in
`packages/protocol/src/runs.ts`): `message`, `tool_call`, `tool_result`, `approval`, `usage`,
`status`, and a few more. Nothing after this point knows which agent is running.

## 3. Every event is saved, then sent
For each event, the run manager:
1. numbers it (`seq` 1, 2, 3…) and writes it to the `run_events` table,
2. updates the run's summary (status, token totals, pending approvals),
3. broadcasts it to every open window.

Saving first means a window that opens later, or reconnects, asks for the run's history and gets
exactly what happened. Nothing lives only in a window.

## 4. An approval pauses the run
When Claude Code wants to run a shell command that is not on its allow list, the SDK calls our
`canUseTool` function and **waits for its promise**. The adapter turns that into two events,
`status: waiting` and `approval`, and the run sits there until you answer. Your *Allow* or *Deny*
button sends `run_answer`; the adapter resolves the promise and the agent continues.

## 5. Statuses
```mermaid
stateDiagram-v2
  [*] --> starting
  starting --> working
  working --> waiting: needs approval
  waiting --> working: you answer
  working --> idle: turn finished
  idle --> working: you reply
  idle --> done: Finish run
  working --> cancelled: Stop
  working --> failed: error
  working --> interrupted: service stopped
```
*Waiting* and *idle* both mean "your turn"; that is what the Runs badge and the window title count.

## 6. What if the window closes?
Nothing happens to the run: it belongs to the service. If the **service** stops, the agent
processes stop with it; on the next start the service marks those runs `interrupted` so the list
never shows a run as working when nothing is running.
