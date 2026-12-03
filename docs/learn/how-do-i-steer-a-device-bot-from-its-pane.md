# How do I steer a device's bot from its pane?

Everything sits in the device pane: what the bot is doing, its goal and plan, its chat, and what the board
last said. You do not need the separate chat pane to follow or correct it.

## 1. The bot's bar

`AgentBar` in `apps/desktop/src/DevicePane.tsx` sits above every tab of the pane's side:

- **State.** `AgentStateBadge` reads `device.agent.state`: listening, thinking, acting, waiting for you,
  paused, slowed or offline. When the bot called `bot_goal` with `op: "wait"`, `agent.waitUntil` says when
  its next goal step is due ("next goal step at 00:06").
- **Goal.** One line, cut with an ellipsis. **Change** opens a field with the goal in it; Enter sends
  `device_agent_set` with the new `goal`, which wakes the bot on it. **Clear** sends `goal: null`.
- **Pause / Resume** sends `device_agent_set` with `paused`. A bot that is off shows **Turn on** instead.
- **Stop the turn** shows while the bot's chat is busy and sends `chat_stop`: the turn ends, its queue is
  emptied, and the chat says "Stopped.". The goal stays; the next wake goes on.
- **Plan.** The `Plan` card from `RunView.tsx`, the same one the chat pane pins above its thread, with
  **Edit** (next section).

## 2. Editing the plan

The plan is the bot's `todo` list (`packages/harness/src/todo.ts`). Each change the bot makes goes out
as a `todo` event with the whole list, and the card shows the last one.

**Edit** opens `PlanEditor`. Click a step's mark to move it through not started → in progress → done; edit
its text; move it up or down; remove it; add one at the bottom (Enter adds it). Nothing reaches the bot
until **Save plan**, which sends the whole list:

1. `chat_plan_set { chatId, items }` (`packages/protocol/src/index.ts`, protocol 73).
2. `ChatManager.setPlan` (`apps/service/src/chats.ts`) starts the chat's agent if it is at rest and calls
   `setPlan` on it.
3. `setPlan` in `packages/harness/src/engine.ts` replaces the `todo` list, which emits a `todo` event, so
   every window shows the new plan at once. It also tells the model: "The user changed your plan in the
   app. Work from it now", followed by the list. While a turn works, this goes in like a steer, after the
   tool call that is running. At rest it is a notice put in front of the next message, whether that is
   yours or the bot's next wake.
4. The bot's `todo` tool now works on your list: `mark: [{ item: 2, status: "done" }]` marks your step 2.

A device bot clears its conversation before each wake, so each wake costs the same
(`DeviceAgents.prepareWake`). That clear passes `keepPlan`: the conversation goes, but the plan stays,
and the wake brings it back to the model in a notice.

## 3. The chat in the pane

The **Chat** tab is `ChatPane` from `Conversations.tsx`, the same thread and composer as a chat pane, with
`showPlan={false}` because the bar already shows the plan. Your message goes to the bot like any chat
message (`chat_send`). While the bot works, Enter steers its running turn and Alt+Enter queues a
follow-up. The thread's tool calls and wake cards fold to one line, as everywhere.

The **Steps** tab is the decision log (`DecisionLog` in `DeviceAgentPanel.tsx`): one entry per wake. A
tool call is one line that ends in an ellipsis at the pane's edge. Opened, its input and its result are
indented JSON (`readableJson`) that wraps. The device pane's columns are `minmax(0, 1fr)`, so no line,
however long, makes the pane wider.

## 4. What the board and the bot last said

The **Status** tab (`DeviceStatus`):

- **The agent's latest word:** the last answer in its chat.
- **Board:** `DeviceOverview` from `DeviceDetail.tsx`. It shows the ESP facts and the STM32's own
  `STM STATUS` fields from `device.info.status`, which **Read status** (`device_refresh`) fills. When the
  STM32 did not answer, it shows `stmError` (for example `stm_timeout`). The pane's header also shows an
  **STM32 silent** chip, and the tab is marked with a dot.
- **Firmware update:** the update running now, or the last one.
- **Recent events:** the board's last twenty events, heartbeats left out. Each one opens to its data.

The **Memory** tab shows the bot's notes: `MEMORY.md`, the notebook (`device_notes_read`) and today's
journal.
