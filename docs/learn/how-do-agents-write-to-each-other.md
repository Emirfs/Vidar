# How do agents write to each other?

Your chats, cockpit runs and device agents can reach each other with three tools
(`packages/harness/src/agents.ts`):

- `agent_list` shows the others, with an id like `chat:…`, `run:…` or `device:fa-…`.
- `agent_read` reads another's last messages.
- `agent_send` writes to one. With `wait: true` the sender gets the answer back as the tool's result.

The service's `AgentDirectory` (`apps/service/src/agents.ts`) carries the message:

1. It stores an `agent_message` event in both conversations: `out` in the sender's, `in` in the
   receiver's. Both threads show it as a card.
2. It delivers the text as a follow-up headed `[Message from <title> (<id>)]`. A chat or run starts a turn
   once its current one ends. A device agent is woken instead (see "How does a device's agent work on its
   own?").
3. With `wait`, it watches the receiver's status. When the turn that started after the message ends, the
   answers written since then are sent back. The reply is stored as `agent_message` too, so the Agents
   canvas draws an arrow both ways.

Sending asks nobody. The receiver works under its own approval mode: a device agent in YOLO, a chat as
it is set. Each message of a chain counts one hop. The ninth hop is refused, so two agents cannot keep
answering each other while your plan runs out.

The same tool calls also draw the **Agents** page. A chat that calls a `device_*` tool gets a dashed arrow
to that board's card, and helpers hang under the conversation that started them.
