# What happens when I send a message while the agent works?

It waits in the conversation's **queue** and reaches the agent at the right moment, like in omp. The
message box stays usable during a turn:

- **Enter** sends a **steer**: the agent reads it as soon as the tool call that is running finishes, in the
  same turn.
- **Alt+Enter** sends a **follow-up**: it waits until the turn ends and then starts the next one.

Queued messages are listed above the message box with a × to take one back. **Stop** ends the turn and
empties the queue; the texts that were waiting come back into the box, so nothing typed is lost.

## 1. The wire
`chat_send` and `run_send` (`packages/protocol/src/index.ts`) carry an optional `mode`, `steer` or
`follow_up`. At rest the message simply starts a turn and `mode` does not matter. While the turn works,
or waits on an approval or a question, the service queues it (steer when no mode is given) and lists it in
`ChatSummary.queued` / `RunSummary.queued` as `{ id, text, mode }`. `chat_unqueue` / `run_unqueue` with
that id (`queuedId`) drop one.

## 2. Who holds the queue
Vidar's own loop holds it. `ChatManager.send` and `RunManager.send` (`apps/service/src/chats.ts`,
`runs.ts`) give a busy agent the message at once with an id: `handle.send(text, controls, { id, mode })`.
In `startAgent` (`packages/harness/src/engine.ts`) a follow-up goes to the `inbox`, a steer to `steering`.

Claude Code, omp and a second PC's runs cannot be steered. For them `RunManager` keeps the message itself
and sends it, as a normal message, once the run is at rest (`#flush`); a steer then behaves like a
follow-up. The same happens while a run waits for its automatic retry.

## 3. How a steer gets in
`runTurn` runs the tool calls of one model message. Before it starts the next call it looks at
`steering`; when something is there, the calls the model planned after the finished one do not run. Each
still gets a result, `Skipped: the user sent a message.` (`SKIPPED_BY_STEER`), because every tool call needs
an answer. Then the message is added to the conversation as a user message and the loop calls the model
again: same turn, one checkpoint, one `idle` at the end.

A shell command does not make a steer wait. Commands have no time limit, so one that waits for something
that never happens (a loop polling a pull request) would hold the steer forever. A steer aborts
`steer`, a signal the loop hands the main agent's tools as `ToolContext.steered`; the `shell` tool ends the
command's whole process tree on it and answers with the output so far and
`[Stopped because the user sent a message; …]`. Other tools finish first. Helpers are never steered, so
their commands go on.

A steer that arrives while the model writes its final answer continues the turn the same way. If the turn
ends without reaching a tool boundary (the model call failed), the steer moves to the front of the inbox
and starts the next turn.

## 4. Stored where the agent read it
The service does not store a queued message when it arrives. The loop calls `sink.delivered(id)` right
before it puts the message in front of the model; only then does the service store the user message (a
`message` run event, or a `user` chat row) and take it off the queue. So the thread shows the message
after the tool results it came after, and a reload shows the same order the model saw.

## 5. Stop
`chat_stop` / `run_stop` empty the queue on both sides (`interrupt()` clears `inbox` and `steering`). The
composer (`apps/desktop/src/Composer.tsx`) remembers the queued texts when Stop is pressed and puts them back
into the box once the stop is acknowledged.
