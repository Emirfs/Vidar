# What does the Agents canvas show?

The **Agents** page (`apps/desktop/src/AgentCanvas.tsx`) is a map of what your agents are doing right now.

**Cards** are agents:

- Device agents are on the right. They are always shown, each with its state: listening, thinking,
  acting, waiting, paused, slowed or off.
- Chats and runs are on the left. A chat or run appears while it works, once it has messaged or been
  messaged, or when it recently had helpers.
- A conversation's helpers (its `task` tool) hang under it.
- A card that is thinking pulses.

**Arrows** are what passed between them:

- A solid arrow is a message between agents.
- A dashed arrow is a conversation's call to a board (`device_*` tools).
- A thin line joins a helper to its conversation.

For about eight seconds after a message passes, its arrow lights up and a dot runs along it. **Recent
activity** under the canvas lists the last twelve.

The service builds all of this in `AgentDirectory.graph()` (`apps/service/src/agents.ts`). It uses the
chat, run and device summaries plus the last 100 edges it saw, and sends the result to the owner in
`state.agentGraph`. The page lays the cards out itself (`layoutGraph`), in two columns, and draws the
arrows in SVG under them. No graph library is used.

Click a card for the **inspector**:

- **Live:** the thinking and text of the model call in progress (`agent_stream`), then the plan.
- **Decision log:** one entry per wake or message, newest first. Each entry holds what started it, each
  thought, each tool call with its result, and what the agent answered.
- For a device, its **Notebook** and **Protocols**, which update as the agent writes them, and its
  controls (on, pause, goal, check period).
- **Open the conversation** goes to the chat or run itself.
