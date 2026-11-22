# cockpit's agent gets a full toolkit of its own

At the user's request the `cockpit` engine grows to what a mature coding agent offers: anchored edits,
ranged and summarised reads, fast and structural search, project rules, a plan (todo list), context
compaction, subagents, web search and fetch, language-server queries, file checkpoints, and questions to
the user. Existing agents (omp among them) showed which of these matter; cockpit writes its own versions
for its own loop, approvals and protocol. No other agent's code is copied in.

## Consequences

- Every tool is a `HarnessTool` registered in `packages/harness/src/toolset.ts`; anything that changes a
  file calls `ToolContext.beforeWrite` first, so checkpoints can undo it.
- Tools that need the user (questions, approvals) or the loop (todo, subagents, compaction) live with the
  engine and speak through run events in `packages/protocol`.
- The run view shows the plan, questions and checkpoints; every one is also reachable without the keyboard.
