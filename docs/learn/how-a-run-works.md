# How does a run work?

A **run** is a conversation with one agent (Claude Code, omp or Vidar's own) in one folder. It starts
with your first prompt and never ends: you can always write to it again, days later or after a restart.
This note follows one run through the code.

## 1. You start it
On the Conversations page you pick an engine (Vidar agent, Claude Code, omp) and a folder, or use the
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
button sends `run_answer`; the adapter resolves the promise and the agent continues. In YOLO (or for file
edits in the write mode) the adapter allows the call itself and no card appears.

## 5. Statuses
```mermaid
stateDiagram-v2
  [*] --> starting
  starting --> working
  working --> waiting: needs approval
  waiting --> working: you answer
  working --> idle: turn finished
  working --> cancelled: Stop
  working --> failed: error
  working --> interrupted: service stopped
  idle --> starting: you write again
  cancelled --> starting: you write again
  failed --> starting: you write again
  interrupted --> starting: you write again
```
Only *starting*, *working* and *waiting* are busy (`BUSY_STATUSES`); every other status takes your next
message. The app shows them as Ready (idle, and `done` in runs from before ADR 0018), Stopped, Failed
(the last turn) and Paused. Stop ends only the turn in progress; there is no "finish".

## 6. The engine comes and goes; the run stays
An agent process costs memory, so `RunManager` releases a run's engine once it has been at rest for ten
minutes, when its turn fails, when the service stops, and right after a scheduled run's turn. The run
itself stays. When you write again, `RunManager.send` sees no loaded engine and starts a new one with
`resume` filled in (`RunStart.resume` in `packages/engines/src/types.ts`):

| Engine | How it goes on |
| --- | --- |
| Claude Code | The SDK's `session_id` was saved in `runs.session`; the new `query()` gets `resume: <id>` and Claude Code reloads its own transcript |
| omp | The adapter asked omp for its `sessionFile` after `ready`; the new process starts with `omp --resume <file>` |
| Vidar | Every change to the agent's conversation was stored in `run_context`; `toModelMessages` rebuilds it, as for chats |

A run on a second PC resumes there, under the same run id; while that PC is offline the service refuses
the message and says so. What only the old engine knew is gone: an approval or question it was waiting on
shows as expired, and checkpoints can no longer be undone (`RunSummary.undoable` lists the ones that can).

## 7. What if the window closes?
Nothing happens to the run: it belongs to the service. If the **service** stops, the agent processes stop
with it; a turn that was in progress becomes `interrupted` (on the next start if the service died
without saying so), and your next message picks the conversation up again.
