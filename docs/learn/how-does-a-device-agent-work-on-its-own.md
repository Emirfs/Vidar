# How does a device's agent work on its own?

Every ESP device has its own chat. Turn on "Agent works on its own" in the device's **Agent** tab
(Devices page, or its card on the **Agents** page). The service then writes to that chat by itself. A
wake is a message that starts with what woke the agent:

- **Board event:** `[Board event] usb_host: {"connected":true}`. Heartbeats wake nobody.
- **Goal:** `[Goal] New goal: …`, and after each turn `[Goal] Go on with your goal`. This goes on until the
  agent calls `device_goal` with a summary.
- **Periodic check:** `[Periodic check] …` every N minutes, if you set a period.
- **Message:** `[Message] [Message from …]` when another agent wrote to it with `agent_send`.

`DeviceAgents.#wake` (`apps/service/src/device-agents.ts`) handles every wake the same way:

- **Busy agent:** If the agent is in a turn, the text waits in `#pending`. Anything else that arrives joins
  it, and it all goes as one message once the chat reports `idle` (`chatStatus`).
- **Free agent:** Otherwise it stores a `wake` event in the chat and sends the message with
  `controls: { approvals: "yolo" }`, so the agent can act on the board without asking.
- **Plan window:** Before a goal step or a check, it reads the plan quota of the account the chat spends
  (`quotaOf` in `server.ts`). Past 80 % of the 5-hour window, the step waits for the reset and the device
  shows **Slowed down · until 14:30**. Board events and messages still come through.

Two more waits keep a goal from looping uselessly:

- **Offline board:** Goal steps and periodic checks wait for the board, and the agent shows **Waiting for
  the board to come online**. Its `online` event wakes the agent, and the goal goes on after that turn.
- **Nothing to do yet:** The agent can say so itself with `device_goal` `op: "wait"` and a number of
  minutes. The next goal step comes after that wait, or sooner if a board event or a message arrives.

In a device's own chat the device tools mean that device when they name none (`DeviceAccess.home`).

The agent keeps what it learns in two places, both read by every agent and watched live by you:

- **Notebook:** `device_notes`, one Markdown document with its last 50 revisions.
- **Protocol cards:** `protocol_card`, one card per protocol it works out, with frames, layout, checksum
  and how sure it is.

Its system prompt (`DeviceAgents.context`) reminds it of both at every start.

Pause keeps what arrives for later, and Resume sends it. Turning the agent off stops every wake except
messages from other agents.
