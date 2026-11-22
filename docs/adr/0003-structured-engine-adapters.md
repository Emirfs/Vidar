# Engines connect through structured protocols, not terminals

Tools like herdr and Tern run each agent in a terminal pane and guess its state from the screen.
cockpit instead connects to each engine through its machine interface: the Claude Agent SDK for Claude
Code, RPC mode (JSONL over stdin/stdout) for omp, and direct calls for the own harness. Every adapter
emits the same run events. The UI renders runs as messages, tool calls and approval cards, and run
state is known exactly instead of being guessed. The terminal look was rejected outright for the
default view.

## Consequences

- Interactive-only features of an engine's own TUI (slash commands, its menus) do not come for free. They are rebuilt in cockpit when needed.
- A raw drawer still shows process output for debugging and for plain commands. It is opt-in.
- An engine without a machine interface cannot be added until it has one, or until someone writes a log-reading adapter for it.
