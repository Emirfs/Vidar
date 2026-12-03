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

- **How far it is** (ADR 0037): how long its turn has run, its plan step, about how long is left, or why it
  waits (a free turn, a retry after an error). See "Why do my bots wait their turn?".
- **Status:** the agent's word from the Agents canvas (`listening`, `thinking`, `working`…). While it is
  busy, the dot breathes and the card opens by itself.
- **Latest steps:** `latestSteps` lists the last eight steps of its thread:
  - tool calls, with ✓ or ✗ once their result is in;
  - its thoughts and answers;
  - the messages it sent (→) and got (←).
  Some lines would repeat what the ← line already says, so they are left out: the `[Message from …]` text
  that delivered a message, and the wake that came with it.
- **Live text:** while the model writes, the `agent_stream` text shows at the top.
- Folded, a card keeps one line: the live text, or its last step.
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
