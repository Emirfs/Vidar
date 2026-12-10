# How do I follow the agents my chat works with?

When your chat writes to another agent (`agent_send`, see "How do agents write to each other?"), that agent works
in its own thread. You do not have to open each one: the **Agents panel** opens on the right of the chat and
follows them all live. Ask a chat to "test the bot team" and you watch `@lead` hand the work to `@tech` and
`@infra`, each step as it happens.

## Where it gets its list

The panel needs nothing new from the service. Every message between agents is already stored in both threads
as an `agent_message` event (`peer` says who the other side is). The panel (`ChatAgents` in
`apps/desktop/src/AgentFollow.tsx`) reads them like this:

1. It reads the `agent_message` events of your chat: these are the agents your chat talks to.
2. It opens each of their threads, the same way the Agents page's inspector does. A bot or device agent
   talks in its own chat (`chatId`). Then it reads the `agent_message` events in those threads too. This
   goes three steps deep, 16 agents at most.
3. `followTree` (`apps/desktop/src/followTree.ts`, pure, with tests) turns this into a tree. Related agents
   sit under one heading:
   - A bot goes under its lead when the lead is in the panel.
   - Otherwise an agent goes under the agent that wrote to it first.
   - Otherwise it goes at the top.
   - A choice that would make a loop (two agents writing to each other) falls back to the next choice.

## What a card shows

A card reads like a small conversation between your chat and that agent.

- **Heading:** the agent's name, what it is (chat, run, device, bot) and its status. A chat that is still
  named after its first message gets that message's first sentence or clause (`shortTitle`); the full name
  shows on hover. While the agent works, the working wave stands beside its status; when it waits for you
  (an approval, a question) the status turns amber. A busy card opens by itself, and so does a card that is
  the only one.
- **How far it is** (ADR 0037): how long its turn has run, its plan step, about how long is left, or why it
  waits (a free turn, a retry after an error). See "Why do my bots wait their turn?".
- **Messages:** `exchangeWith` lists the `agent_message` events between the conversation above the card and
  this agent, oldest first. For a top card that is your chat; for an agent under a heading it is that
  heading's agent. Each message says who wrote to whom ("This conversation → Tech") and when, with its full
  text (a long one folds to five lines until "Show all"). An answer is tagged as one. A message sent with
  `wait` says whether its answer is still awaited, or that none came: the `agent_send` call ended (failed
  or stopped) without an answer.
- **How it worked on it:** under each message your side sent, `workOn` lists the steps the agent took on
  it. They run from the message's arrival in the agent's thread to its answer, or to the next message or
  word from the owner. Each step says what it did in plain words ("Ran a command", "Read a file", "Asked for
  your approval"), with the tool's own name beside it and its main argument below. A ✓ or ✗ shows once the
  result is in. Answers are left out once the reply carries them. The latest message's steps are open.
- **Live text:** while the agent writes or thinks, the `agent_stream` text shows under the message it is on,
  with the working wave.
- An agent with no messages to this conversation (a team member that only its lead wrote to, say) shows its
  latest steps instead (`latestSteps`). Lines that only repeat a message are left out: the
  `[Message from …]` text that delivered it, and the wake that came with it.
- Folded, a card keeps one or two lines: the live text, else the last message ("Tech: …"), else its last
  step.
- The split button opens that agent's conversation in a pane beside yours.

## Why it lives in the chat's own pane

It works like the design pane (`ChatDrawing`). The panel is part of the conversation, not a separate pane, so
it is there again whenever you open the chat.

- **Divider:** resizes it.
- **Enlarge:** leaves the thread a narrow column.
- **Hide:** folds the panel away. The "N agents" button on the thread brings it back.
- **All agents:** opens the Agents page.

Each conversation remembers this in the browser (`vidar.agents-beside.<conversation>`). A new message to
another agent opens the panel again, even after you hid it.
