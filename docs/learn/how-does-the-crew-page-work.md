# How does the Crew page work?

The Crew page ("Ekip") shows the owner's bots as one team. Everything on it comes from the workspace state
the app already has: `state.bots`, `state.talk.threads` and the bots' chats (`state.chats`). There is no
request of its own.

`apps/desktop/src/crewMap.ts` turns that state into a model:

- **Nodes.** You (`ME`) and the leads sit on the top row (a lead stays there while off). The bots you or a
  lead wrote with today, and those nobody wrote with, come next. Bots only other bots hand work to, and the
  box bots, sit on the bottom row, ordered under the bots they talk with; a box bot has its box as a dashed
  chip under it.
- **Lines.** Each talk thread becomes a line between two nodes (`nodeOfSide`: your chats and runs count as
  you, a `device:` side as its device bot). A line is `past` (count of today's messages, arrow from who wrote
  last), `live` (a message on its way, or one in the last minute while a side works), `held` (Vidar's loop
  guard holds the thread) or `ask` (the bot's chat has a question or approval for you).
- **Goals.** Each bot's goal lands in a column: To do while its bot is off or paused, Doing while it works,
  review or is stuck, Finished when done. `goalMoves` says which drags the goal states allow; a drop sends
  `bot_set` (turn on, pause, give again) or `goal_review` (approve).

`CrewPage.tsx` draws the map as positioned faces with an SVG of curves under them, and the goals board.
`CrewPanel.tsx` is the side: the conversation (every message, filtered to a pair when a line is clicked, with
what waits for you pinned above the composer: `AskBody` from Home for questions and approvals, Let through
and Stop for held threads, which send `talk_resume` and `talk_drop`) and the chosen bot. Both are views of
the right panel (`publishPanelViews`: `crew/talk` and `crew/bot`); on a phone the page switches between
Map, Talk and Goals. The page and the panel share the chosen bot, the filter and the hovered line through
`crewState.ts`.

The bot panel's ⚙ sets the model, the account, the bot's working hours (`hours`: the service's `AgentWaker`
asks `restUntil` before a goal step or check and waits until `botRestsUntil` says the hours begin) and
whether box commands and mail changes ask first (`askFirst`: the harness wraps the device and mail tools with
`askingFirst`, which marks every non-read call `alwaysAsk`). The rest of a bot's setup folds out under More
(`BotMore` in `BotSetup.tsx`).

Old links to the bots, the agent map and the agents' conversations still open: `PaneView` turns `bots`,
`agents` and `talk` into `crew` with the same bot or thread.
