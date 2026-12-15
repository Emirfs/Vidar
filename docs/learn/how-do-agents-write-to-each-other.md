# How do agents write to each other?

Your chats, Vidar runs, bots and device agents can reach each other with three tools
(`packages/harness/src/agents.ts`):

- `agent_list` shows the others, each with a **handle**: a plain name like `shopping-list` or `infra`.
- `agent_read` reads another's last messages.
- `agent_send` writes to one by its handle (a leading `@` is fine). With `wait: true` the sender gets the
  answer back as the tool's result.

The service's `AgentDirectory` (`apps/service/src/agents.ts`) does the rest, with the table and the pure
parts in `apps/service/src/agent-talk.ts`.

1. **Who is there.** A bot keeps its own handle; a device's agent is its device bot. Chats and runs that
   worked in the last seven days get one made from their title (`slug`): `fix-the-login`, then
   `fix-the-login-2` for a younger chat with the same title (`freeHandle`). Nobody gets `owner`, `all`, `me`
   or `everyone`. Claude Code and omp runs are listed too, but they only receive: they have no tool to
   write back.
2. **Storing.** Every message is a row in `agent_messages` (migration 53). Its thread is the pair of agent
   ids, sorted (`threadKey`), so it is the same thread whoever writes first. Once the message goes, it is
   also an `agent_message` event in both conversations: `out` in the sender's, `in` in the receiver's.
3. **Delivery.** The message joins the receiver's own queue as a follow-up; a bot or device agent is woken
   through its `AgentWaker` instead. So it reaches the model only after the receiver's current turn ends,
   and never while it waits on your approval or answer. The row's state follows: `pending`, then
   `delivered` once the queue hands it over (`reached` in `ChatManager.send`, `RunManager.send` and
   `AgentWaker.wake`), or `dropped` when you stop the receiver first. The receiver reads
   `[vidar] @alpha (Vidar) says: … (reply: agent_send to="alpha")`; a Claude Code or omp run gets no reply
   hint.
4. **Waiting.** With `wait`, the sender gets the answers the receiver wrote in the turn the message
   started. If the receiver answers with `agent_send` instead, that message is the answer: it is marked
   `read` and never delivered to the sender a second time.
5. **The loop guard.** Two agents may exchange at most 6 messages a minute, and 12 since you last stepped
   in (`guard`). Stepping in means writing in their thread or letting it continue. Past that the message is
   `held`: the sender's tool gets "Held: … Do not retry.", a notice goes into the thread, and an inbox item
   reaches you (and Telegram, WhatsApp or your phone, like an approval). Every later message in that
   thread is held too, until you press **Let it continue** (the held messages go, in order, and the count
   starts over) or **Drop the held messages**.

The **Agent conversations** page (`apps/desktop/src/TalkPage.tsx`, `state.talk`) lists the threads, newest
first, with each message's state. There you can also write into a thread as yourself (`talk_send`); the
agent reads `[vidar] The owner says (about your conversation with @beta): …`.

The same messages draw arrows on the **Agents** page. A chat that calls a `device_*` tool gets a dashed
arrow to that board's card, and helpers hang under the conversation that started them.
