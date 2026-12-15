# How does Home know what an agent is doing?

Home (`Home.tsx`, `HomeCards`) draws a card for every conversation whose agent waits for you, works, or
answered lately. A card needs more than the conversation's status: what the agent runs now, how far its plan
is, its last few tool calls and the start of its last answer. Home does not open every conversation to read
its messages; the service puts all of that in the conversation's summary, which every client already gets in
the workspace state.

## The service side

`TurnTracker` (`apps/service/src/turn-tracker.ts`) follows one conversation's turn from the events the
conversation stores anyway. `ChatManager` (`chats.ts`) and `RunManager` (`runs.ts`) each own one and feed it:

- a **status** event: a busy status (starting, working, waiting) starts a turn if none runs; a status at rest
  ends it. A run whose engine is released ends its turn too.
- a **`todo`** event sets the plan: steps done, all steps, the one in progress.
- a **`tool_call`** of the agent itself (a helper's carries an `agent` name and is skipped) sets `doing`
  ("shell · Flash the box", the tool and its plan step) and adds a step: the tool's name, its input in one
  line (`toolInputLine` in the protocol) and its start. Only the last three are kept (`TURN_STEPS`).
- a **`tool_result`** finds its step by call id and sets `ok` and `ms`, how long the call took.
- an **answer** with text becomes the last answer: its start in one plain line, markdown marks dropped, at
  most 140 characters (`answerLine`).

The summary carries both: `ChatSummary.turn` / `RunSummary.turn` (a `LiveTurn`, gone at rest) and
`lastAnswer`. A change publishes the state again, like any other summary change. Turns live in memory, so a
turn that ran when the service stopped is over; a last answer from before the start is read back once from
the stored messages (the chat's last 40, a run's events) and kept.

## The client side

`HomeCards` sorts the conversations you may see into the lanes: a conversation with an approval or a
question waits (whatever it does), one whose agent is busy works, one at rest that answered in the last 12
hours is done. On a working card:

- the time in the head runs from `turn.startedAt`;
- the steps show ✓ and their time, the running one pulses with its time so far;
- the thinking and the answer being written come from `useStream("chat:<id>")`, the `agent_stream` text the
  service sends to every client that may see the chat. Only what streamed after the last tool call ended
  counts as now; older text is the previous model call's;
- the plan is a thin bar, "Plan 3/5" on the board.

A board card also has a line to its agent: it sends `chat_send` (or `run_send`), as the conversation's own
composer would.

`UsageBars` gives every subscription login with a weekly window (`quota.windows`, 10 080 minutes) a row on
a solid sheet: its use, where the mean pace since the reset takes it (`forecastWindow`), a bar whose filled
part is split by the folders the week's calls worked in (the ledger's rows of this login; calls read from
Claude Code's or omp's logs name no login, so they count only when the login is its provider's only one),
the hatched part the pace adds by the reset, a tick where an even pace would be, the reset time, and the
5-hour and model windows. A window past its reset shows "started over". The foot says when the readings were
taken and ↻ asks for new ones (`quota_refresh`).
