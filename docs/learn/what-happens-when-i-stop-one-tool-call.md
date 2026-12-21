# What happens when I stop one tool call?

That call ends, and only that call. The agent reads that it was cancelled and goes on with the same turn.
Stop in the message box is different: it ends the whole turn.

While Vidar's own agent works, every running row in the turn's tool fold (a shell command, a fetch, a
helper, an MCP server's tool) has a **Stop this call** button under it. A row that waits for your approval
has none: its approval card answers it.

## 1. The wire
The button sends `chat_tool_cancel { chatId, callId }` or `run_tool_cancel { runId, callId }`
(`packages/protocol/src/index.ts`, protocol 122). `callId` is the id of the call's `tool_call` event, the
same id the row is drawn from (`StopCall` in `apps/desktop/src/Turns.tsx`).

Who may send it is decided like Stop: `team.ts` puts both requests next to `chat_stop` and `run_stop`. A
viewer may not; a member may only for their own chat or run. An agent driving Vidar through `vidar_*`
tools may not cancel calls of its own conversation (`SELF_CHANGES` in `vidar-control.ts`).

## 2. To the engine
`ChatManager.cancelTool` and `RunManager.cancelTool` (`apps/service/src/chats.ts`, `runs.ts`) call the
engine's `cancelTool(callId)`. It answers `false` when no call with that id is running (it already ended,
or it has not started yet); the service then refuses the request with "This tool call is no longer
running." Claude Code and omp runs have no `cancelTool`, so the service refuses it for them. A run on a
second PC forwards it to the worker (`MainRunToolCancel`), which does the same there.

## 3. One signal per call
In `startAgent` (`packages/harness/src/engine.ts`), `runTool` makes an `AbortController` for each call. The
tool's `ToolContext.signal` is `AbortSignal.any([session's signal, call's signal])`, so Stop still ends
every call, and the call's own controller ends only this one. While the call runs, the controller sits in
`runningCalls` under the call's id; `cancelTool` aborts it.

What a tool does on its signal:

- `shell` ends the command's whole process tree (`runShell`);
- `fetch` drops the request;
- an MCP tool's call is aborted and the server gets `notifications/cancelled` (`McpClient`);
- `task` hands its signal to each helper as `Agent.signal`. A helper's model calls race it and its own
  tool calls are chained to it, so the helper stops and spends no more tokens.

## 4. What the model reads
`runTool` does not take the tool's own answer. The abort resolves a second promise that races the tool's
work, and that promise's result is what the model gets:
`Cancelled by the user while it ran. Do not count it as done; run it again only if it is still needed.`
(`CANCELLED_BY_USER`). It goes to the model as an error result (`isError`), and the call's `tool_result`
event carries `cancelled: true`, which the row shows as "cancelled".

Before the turn goes on, the call gets up to three seconds (`CANCEL_GRACE_MS`) to end on its signal. A
shell command's process tree is gone by then, so nothing it started still holds files when the model writes
its next step. A tool that ignores its signal is left behind after that; whatever it returns later is
dropped.

Calls that ran beside it in the same batch (reads run side by side) are not touched: they keep their real
results. Once every call of the batch has its result, the loop calls the model again, still in the same
turn.

## How it is checked
`packages/harness/src/engine.test.ts`, "cancelling one tool call": an MCP tool that ends only on its signal
is cancelled while a read runs beside it; the next model request holds the cancelled text as an error and
the read's real output, and the turn ends with the model's next answer. A second test cancels a `task` call
and sees the helper's model call aborted. `apps/service/src/team.test.ts` cancels a running shell command
through the WebSocket, and checks that another member and a viewer are refused.
