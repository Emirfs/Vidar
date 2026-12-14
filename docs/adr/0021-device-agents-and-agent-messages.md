# Device agents, messages between agents, and the Agents canvas

Until now an ESP device's chat only worked when someone wrote to it. Board events reached it as notes that
waited for the next user message, and an agent could not reach another agent. The owner asked for these:

- Each device's AI should work on its own: listen, decide, act, and keep going on a goal.
- AIs and devices should talk to each other.
- Every piece of work should be visible as it happens, as diagrams, live thinking and plans.
- What a device's AI works out should be kept as notes that update live. An example is the protocol of the
  air conditioner it decodes.

## 1. A device agent is the device's chat, woken by the service

No new kind of session is needed. The device's existing chat (`startDeviceChat`) is its agent.
`DeviceAgents` (`apps/service/src/device-agents.ts`) keeps each device's settings in `device_agents`
(migration 25): on/off, paused, a goal with its state and summary, and a period for checks. It wakes the
chat with a message in four cases:

- **Board event:** any event except `heartbeat`. Event names the firmware invents also pass through.
- **Goal:** each time a turn ends with the goal still active, the next step follows after 2 s. This goes
  on until the agent calls `device_goal` with a summary.
- **Periodic check:** every N minutes.
- **Message:** another agent wrote to it (`agent_send`). This reaches the agent even when it is off,
  because asking it is using it. A paused agent gets it once unpaused.

The rules for a wake:

- **Waiting:** While the board is offline, goal steps and checks wait for its `online` event. The agent can
  also hold its next goal step itself (`device_goal` wait, in minutes). A goal on a silent board therefore
  does not loop.
- **Gathering:** Triggers that arrive while the agent works are gathered and sent as one message when its
  turn ends, so turns never pile up.
- **The `wake` event:** Every wake is stored in the chat as a `wake` event, which opens an entry of the
  decision log.
- **Approval mode:** The turns run in YOLO, as the owner decided for boards (no approval floor on device
  or firmware tools).
- **Notes:** A device whose agent is on no longer gets the event as a note as well.

## 2. Slowing down instead of a budget

A device agent that never stops spends the owner's subscription. The owner chose to slow down rather than
set a budget:

- The trigger is the 5-hour window of the account the chat spends: its pinned account, else its
  provider's freshest snapshot. When that window passes 80 %, goal steps and checks wait until it resets.
- Board events and messages still wake the agent.
- The device shows `slowed` with the time it resumes.

## 3. Notebook and protocol cards

Each device has two things the owner's agents read and write through the device tools:

- **Notebook:** one living Markdown document (`device_notes`, the last 50 revisions kept in
  `device_notes`).
- **Protocol cards:** one card per protocol worked out (`protocol_card`, stored in `protocol_cards`). A
  card holds the medium, brand, model, frequency, encoding, frame layout, checksum, captured frames,
  confidence and notes.

The device summary carries their revisions, so the app reads them again when they change and the owner
watches them update. A device agent's system prompt names them and their state.

## 4. Agents write to agents

`AgentDirectory` (`apps/service/src/agents.ts`) lists the owner's chats, runs and device agents. The
harness tools are `agent_list`, `agent_send` and `agent_read` (`packages/harness/src/agents.ts`), given to
the owner's chats and cockpit runs.

How a message travels:

- **Delivery:** It is delivered as a follow-up headed `[Message from <title> (<id>)]`. A device agent is
  woken instead.
- **Waiting:** With `wait`, the sender's call resolves with the receiver's answer when its turn ends.
- **Storage:** Each message, and each answer, is stored in both conversations as an `agent_message` event.
- **Approval:** Sending needs no approval. The receiver works under its own approval mode, as the owner
  decided.

Chats also keep the device tools, so simple reads stay direct. The prompt asks them to hand long or
state-changing work on a board to that board's own agent.

A chain carried a hop count and stopped after 8, so two agents could not answer each other until the plan
ran out. This was the one limit, and it was there for cost, not for safety.

**Amended (protocol 87):** the hop chain is gone. Agents write to each other by handle, every message is a
row with a delivery state in a thread per pair, it reaches the receiver only after its turn ends, and a loop
guard holds a pair that writes more than 6 messages a minute or 12 since the owner last stepped in, until
the owner lets it continue or drops what it held. Receivers read `[vidar] @<sender> (<engine>) says: …`.
See `docs/learn/how-do-agents-write-to-each-other.md`.

## 5. Seeing it

- **Thinking:** The model's thinking now streams live (`AgentSink.thinking` → `agent_stream`). It is stored
  as a `thinking` event once each call ends. Runs stream their text live for the first time too.
- **The Agents page:** a canvas drawn in SVG under glass cards, with no graph library.
  - Cards: conversations on the left with their helpers under them, device agents on the right.
  - Arrows: messages, a conversation's calls to a board, and helpers.
  - Motion: a message that just passed runs along its arrow, and an agent that thinks pulses.
  - The service sends the graph in `state.agentGraph`, built from summaries and the last 100 edges.
- **Inspector:** Clicking a card opens the live thinking, the decision log (what woke it, what it thought,
  each call with its result, what it answered), the plan, and for a device its notebook and cards.
- **The Devices page:** The same panel is the device's "Agent" tab, with on/off, pause, the goal and the
  check period.

## Consequences

- Protocol v38 and schema v25.
- A device agent left on costs model calls whenever its board talks. The owner turns it on per device, and
  sees it on the canvas and in the decision log.
- Thinking text from providers that hide it (or send a summary) shows what they send, nothing more.
- An agent that sends with `wait` to a conversation that is itself waiting on the sender waits until the
  user stops one of them; the canvas shows both waiting.
