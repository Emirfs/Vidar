# How do I steer a device's bot from its pane?

Everything sits in the device pane: what the bot is doing, its goal and plan, its chat, and what the board
last said. You do not need the separate chat pane to follow or correct it.

## 1. The bot's line

`AgentNow` in `apps/desktop/src/DevicePane.tsx` is one line above the tabs, beside the device's face:

- **State.** `AgentStateBadge` reads `device.agent.state`: listening, thinking, acting, waiting for you,
  paused, slowed or offline.
- **What it does now.** `useActivity` picks one thing, newest first: the text the bot is writing or its
  thinking (live, from the store's `streams`), the tool call it waits on, else the last tool it ran (red
  when it failed) or the last thing it said, with how long ago. While the Chat tab is open the chat shows
  what it said, so the line passes over that and shows the last tool instead (`said={false}`); the card in
  the wall and the other tabs keep it. While it happens a sheen of the device's colour runs under it. A click opens the **Steps** tab. With nothing done yet and a wait set by
  `bot_goal` (`op: "wait"`), it says when the next goal step is due.
- **Plan meter.** One small cell per step of its `todo` plan, filled when done, breathing on the step in
  progress, and how many are done. Its tooltip names the current step; a click opens the plan.
- **Stop** shows while the bot's chat is busy and sends `chat_stop`: the turn ends, its queue is emptied.
  The goal stays; the next wake goes on.
- **Pause / Resume** sends `device_agent_set` with `paused`. A bot that is off shows **Turn on** instead.
- **▾** opens the goal and the plan under the line.

**Goal.** With a goal set, one line under the bot's line, cut with an ellipsis. Opened (▾), **Change** or
**Set a goal** gives a field; Enter sends `device_agent_set` with the new `goal`, which wakes the bot on
it. **Clear** sends `goal: null`. Opened, the `Plan` card from `RunView.tsx` shows the steps, with **Edit**.

The opened part is one column no wider than the pane: a long step name ends in an ellipsis instead of
pushing the buttons out. Under 580 px what the bot does takes its own line under the buttons.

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
`showPlan={false}` because the bot's line already shows the plan, and `agents={false}`: the Agents panel
that sits beside a chat's thread would cover a narrow pane's chat, and the bot's steps are in Steps. Your message goes to the bot like any chat
message (`chat_send`). While the bot works, Enter steers its running turn and Alt+Enter queues a
follow-up. The thread's tool calls and wake cards fold to one line, as everywhere.

The **Steps** tab is the decision log (`DecisionLog` in `DeviceAgentPanel.tsx`): one entry per wake. A
tool call is one line that ends in an ellipsis at the pane's edge. Opened, its input and its result are
indented JSON (`readableJson`) that wraps. The device pane's columns are `minmax(0, 1fr)`, so no line,
however long, makes the pane wider.

## 4. What the board and the bot last said

The **Status** tab (`DeviceStatus`):

- **The agent's latest word:** the last answer in its chat.
- **Board:** the board's numbers as tiles with their sparklines, then `DeviceOverview` from `DeviceDetail.tsx`. It shows the ESP facts and the STM32's own
  `STM STATUS` fields from `device.info.status`, which **Read status** (`device_refresh`) fills. When the
  STM32 did not answer, it shows `stmError` (for example `stm_timeout`). The pane's header also shows an
  **STM32 silent** chip, and the tab is marked with a dot.
- **Firmware update:** the update running now, or the last one.
- **Recent events:** the board's last twenty events, heartbeats left out. Each one opens to its data.

The **Memory** tab shows the bot's notes: `MEMORY.md`, the notebook (`device_notes_read`) and today's
journal.

## 5. The model you pick sticks

A device bot keeps a model and an account of its own, and every wake goes out with them. The pick
reaches the bot as soon as you make it, before you send anything: in a bot's chat the composer's model
and account chips send `bot_set` (`onModelPick` in `apps/desktop/src/Composer.tsx`). `BotManager.set`
(`apps/service/src/bots.ts`) then moves the chat too (`ChatManager.setModel`), so the chip and the next
turn agree. Sending also hands the model over: `chat_send` calls `BotManager.followChatModel`.

Without this a wake (a board event, a goal step) went out with the bot's older model. When the same turn
also moved to another account after a limit, the model change looked like part of the account switch,
but an account switch never changes the model.

## 6. The bot knows which board it is

A wake that starts from the device's home opens with `DeviceAgents.identity`
(`apps/service/src/device-agents.ts`): its name and aliases, its board kind, its site, the system it
drives, when it was installed, its USB port and the owner's notes from its identity card (Devices ›
Details, `box_profile_set`). Then come its memory, journal and recent events. Fill in the identity card
and the bot reads it on every such wake.
