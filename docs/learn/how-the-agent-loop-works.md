# How does the agent loop work?

The `vidar` engine is Vidar's own agent: a loop that calls a model, runs the tools it asks for,
and calls it again until it has an answer. All of it is in `packages/harness/src/engine.ts`. This
note follows one run through it. (What a tool call is: "What is tool calling?")

## 1. The run starts
The service calls `start(run, sink)` with the project folder, your prompt and a model such as
`anthropic/claude-sonnet-4-5`. Without a model the run fails at once with a message that says so.
Otherwise the engine puts your prompt in its **inbox**, reports `status: working`, and starts
driving.

Before the first call it builds the **system prompt** once (`prompt.ts`): who it is, the operating system
and shell, the rules for tools (read before edit, prefer edit over write, keep changes small), and the
project's own `AGENTS.md` or `CLAUDE.md`, cut to a size limit. It stays the same for the whole
conversation. The project folder, today's date and the approval mode come as a **context reminder** in
front of your first message, and again in front of a later one when they change (ADR 0062).

## 2. One turn is a loop
A **turn** is everything the agent does for one message from you. In code it is `runTurn`:

```text
repeat:
  call the model with: system prompt + every message so far + the tool list
  keep its answer in the conversation, show its text
  no tool calls in it?  → the turn is over
  for each tool call:   run it, add the result to the conversation
```

The model call is `llm.call({ model, accountId, context, signal, sessionId, onSwitch })`. The
`llm` package picks the account; the harness only sees the final assistant message. The
`sessionId` is the run id, so providers can reuse their prompt cache between calls of one run.

There is no cap on the number of calls: the turn goes on until the model answers without tools, an
error ends it, or you stop it.

## 3. Tools that need a yes
`read`, `grep`, `glob`, `ast_grep`, `web_search`, `fetch` and `lsp` just run. `write`, `edit`, `move`,
`delete` and `shell` change your files or run programs, so they ask first:

1. The tool is **prepared**: arguments checked, path checked, and for `edit` the text must be found
   exactly once. A call that cannot work becomes an error for the model right here, so you are
   never asked to approve something doomed.
2. The engine sends `status: waiting`, then an `approval` with one line to judge: the command, or
   the path with a short line count such as `note.txt (-1 +1 lines)`.
3. Your answer arrives through `answer()`. *Allow* runs the tool. *Deny* sends the model an error
   result with your words in it, so it can change course instead of trying the same thing again.

Every path goes through `resolvePath` (`paths.ts`): relative paths start at the working directory, and
any other folder on the computer is reachable by its absolute path. The `cd` tool moves the working
directory; the loop reports the move as a `directory` conversation change, so the chat keeps the new
folder and a resumed run starts in it. Only a consultation is confined to its folder.

## 4. What you see
The loop turns its work into the same run events every engine uses:

| Event | When |
| --- | --- |
| `message` | the model's text, once per answer |
| `tool_call`, `tool_result` | each tool run (the event keeps 4 KiB of output; the model gets more); the result says how long the tool ran (`ms`) |
| `usage` | after every model call, from the answer's token counts; an estimate for subscription accounts; with how long the call took (`ms`) and how long its first piece took (`firstMs`) |
| `model` | the first call, and whenever the model or the account changes, e.g. after a limit switch |
| `error` | a failed model call, a cut-off answer, the 60-call cap |

A failed call does not end the run: the turn stops, the run goes `idle`, and you can reply to try
again.

## 5. Follow-ups and stop
When the model answers without tools, the turn ends and the run is `idle`. `send(text)` puts your
reply in the inbox and starts the next turn with the whole conversation so far. A reply sent while
the agent is still working waits: a follow-up in the inbox until the turn ends, a steer until the
running tool call ends (see "What happens when I send a message while the agent works?").

`stop()` uses one `AbortController` for the whole run. Aborting it cancels the model call in flight,
kills a running shell command together with every process it started (`taskkill /T` on Windows),
and denies any approval still open. The run ends `cancelled` if it was busy, `done` if it was idle,
and `stop()` returns only after all of that has finished.

```mermaid
stateDiagram-v2
  [*] --> starting
  starting --> working: model given
  starting --> failed: no model
  working --> waiting: write, edit or shell
  waiting --> working: you answer
  working --> idle: answer without tools, or an error
  idle --> working: you reply
  idle --> done: stop
  working --> cancelled: stop
  waiting --> cancelled: stop
```

## 6. Chats run the same loop
The loop itself is `startAgent(llm, session, sink)`. A run calls it through `createVidarEngine` with
its first prompt; a chat calls it through `startChat` (`chat.ts`) with no prompt and the conversation
stored so far, so the session starts `idle` and waits for `send`. Only the system prompt differs
(`chatPrompt` in `prompt.ts`). A chat's sink asks for two more things a run does not need:

- `delta`: the text of the answer as it streams, for the chat's live draft.
- `conversation`: every message the loop adds to the agent's conversation (yours, the model's, each tool
  result), the new conversation after a compaction or a rewind, and the agent's notes, so the service can
  store it and rebuild it after a restart ("How does the agent keep notes and rewind?").

A chat's *Stop* is `interrupt()`, not `stop()`: it aborts the turn the same way (model call, tools,
approvals), keeps the text already written as a plain answer, gives the session a fresh
`AbortController` and goes back to `idle`. Tool calls left without a result are answered with "did not
finish" before the next turn (`closeOpenToolCalls` in `conversation.ts`), because providers refuse a
conversation with an unanswered call.

## 7. A turn with an agent profile
Each message can bring **turn controls** (`TurnControls` in `turn.ts`): the approval mode, the thinking
effort and an **agent profile**. A message without them uses the session's own controls (a run's profile
and mode, `AgentStart.controls`), else every change asks. At the start of each turn `startTurn` applies
the profile, for that turn only:

- its instructions go in the context reminder in front of your message, under `## Agent profile: <name>`
  (a later message without the profile says it no longer applies);
- its `model` answers this turn's calls instead of the session's (a `model` event says why);
- its `tools` list narrows the agent's tools, helpers' too, but `ask` always stays.

Two profile settings add a second model to the turn:

- **Advisor.** Before the calls of a model message that change files or run something (tier `write` or
  `exec`), `consultAdvisor` asks the advisor model (`advise()` in `advisor.ts`) about them. Each finding
  becomes an `advice` event. A `blocker` makes its call wait for your approval even in `yolo`, with the
  advisor's words in the approval card. An advisor that cannot answer (wrong model, no account, garbled
  reply) blocks nothing, but the turn shows one error saying the calls ran without review.
- **Prewalk.** The profile's model plans; at the main agent's first file change in the turn (`handOff`,
  called when an `edit`, `write`, `delete` or `move` call is prepared; memory writes and a helper's changes
  do not count) the rest of the turn
  moves to the cheaper `prewalk` model, and a `model` event says it handed off. The next turn starts on
  the planning model again, so the ledger shows both.
