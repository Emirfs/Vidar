# How does a device's agent work on its own?

A device's agent is a bot (ADR 0032): when you add an ESP device, Vidar makes it a bot with the role
"device agent", named after the device (`North VRF` → `@north-vrf`), off until you turn it on. It sits on the
Bots page under the field technician (`@tech`), and the device's **Agent** tab on the Devices page shows the
same bot. Its chat is the device's chat, the one the device's Telegram topic talks to.

Turn on "Agent works on its own" in the Agent tab, or the bot on the Bots page. The service then writes to
that chat by itself. A wake is a message that starts with what woke the agent:

- **Board event:** `[Board event] usb_host: {"connected":true}`. Heartbeats wake nobody, and neither does a
  device in maintenance (`BotManager.deviceEvent`, called from `server.ts`).
- **Goal:** `[Goal] New goal: …`, and after each turn `[Goal] Go on with your goal`. This goes on until the
  agent calls `device_goal` or `bot_goal` with a summary.
- **Periodic check:** `[Periodic check] Check the board…` every N minutes, if you set a period.
- **Message:** `[Message] [Message from …]` when another agent wrote to it with `agent_send` (to
  `device:<id>` or its `@handle`).
- **Like any bot:** a card handed to it, `@handle …` from your phone, an incident handed to it.

`AgentWaker` (`apps/service/src/agent-waker.ts`, the same for every bot) handles every wake the same way:

- **Busy agent:** If the agent is in a turn, the text waits. Anything else that arrives joins it, and it all
  goes as one message once the chat reports `idle`.
- **Free agent:** Otherwise it stores a `wake` event in the chat and sends the message with
  `controls: { approvals: "yolo" }`, so the agent can act on the board without asking, firmware included.
- **Plan window:** Before a goal step or a check, it reads the plan quota of the account the chat spends
  (`quotaOf` in `server.ts`). Past 80 % of the 5-hour window, the step waits for the reset and the device
  shows **Slowed down · until 14:30**. Board events and messages still come through.

Two more waits keep a goal from looping uselessly:

- **Offline board:** Goal steps and periodic checks wait for the board, and the agent shows **Waiting for
  the board to come online**. Its `online` event wakes the agent, and the goal goes on after that turn.
- **Nothing to do yet:** The agent can say so itself with `device_goal` `op: "wait"` and a number of
  minutes. The next goal step comes after that wait, or sooner if a board event or a message arrives.

A goal does not end when the agent says so: it needs proof of each criterion and your word, and a goal
that keeps failing or makes no progress stops and asks you. "How does a goal end?" explains it.

In the device's chat the device tools mean that device when they name none (`DeviceAccess.home`, set from
the bot's `deviceId` in `server.ts`).

The agent keeps what it learns in two places, both read by every agent and watched live by you (the device's
Agent tab, or the bot's Notebook and Protocols tabs):

- **Notebook:** `device_notes`, one Markdown document with its last 50 revisions.
- **Protocol cards:** `protocol_card`, one card per protocol it works out, with frames, layout, checksum
  and how sure it is.

Its system prompt has its job as a bot (`BotManager.context`), the device (`chatContext`) and both of these
(`DeviceAgents.context`).

Because it is a bot, it also learns from you (`/feedback @north-vrf …`), saves recipes, and reports to its
lead. `@tech` hands it deep work on its device, or an incident about it. It goes only when you remove the
device.

Pause keeps what arrives for later, and Resume sends it. Turning the agent off stops every wake except
messages from other agents and your phone.
