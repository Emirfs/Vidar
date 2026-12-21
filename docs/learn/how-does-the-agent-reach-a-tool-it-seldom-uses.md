# How does the agent reach a tool it seldom uses?

Every model call sends the schema of every tool in the agent's tool list: its name, description and the JSON
Schema of its arguments. A tool the agent calls once a month costs those characters on every call of every
conversation. So Vidar's agent keeps the tools it seldom uses out of the list and reaches them on demand
(ADR 0064).

## 1. The `more` group
`MORE_TOOLS` in `packages/harness/src/toolset.ts` names them: `ast_grep`, `move`, `delete`, `lsp`, `artifact`,
`handover`, `rewind` and `chat_topic`. They were picked from the owner's own calls over 30 days: `memory` and
`cd`, which half and a third of the conversations used, stayed in the list.

In `startAgent` (`engine.ts`) the core tools are built once (`allCore`); the seldom used ones (`seldom`)
become a tool group named `more`, like the device or Jira groups. A group is either *declared* (its tools are
in the list) or *mounted* (callable, but not in the list). A chat names the groups it declares
(`toolGroups`), so `more` is mounted.

## 2. Finding and calling one
The tool list then holds two small tools instead:

- `load_tools` lists the mounted groups, one line each:

  ```
  - more: core tools used less often: ast_grep, move, delete, lsp, artifact (show a page, chart, …), …
  - jira: the user's Jira issues
  ```

  `load_tools {"group": "more"}` answers with the group's rules and each tool's schema.
- `call_tool {"tool": "move", "arguments": {"from": "a.txt", "to": "b.txt"}}` runs a tool. Before anything
  looks at the call, `unwrapCall` turns it into a `move` call with the same id, so approvals, the read-first
  gate, the timeline and the result all see `move`.

The agent may skip `load_tools` when it knows the arguments. A wrong guess costs one step: `checkedArguments`
answers the refused arguments of a mounted tool with its description and schema. An unknown name answers with
the names there are.

## 3. Nudges name the right call
The loop asks for two of these tools itself: the topic reminder of a chat without a topic, and the handover
nudge when the context is getting full. `callFor` (`tool-groups.ts`) writes the call the agent can make:
`chat_topic` when it is in the list, otherwise
`call_tool with {"tool": "chat_topic", "arguments": {"topic": "…"}}`.

## 4. Why the list never changes
Loading a group does not add its tools to the list: the list and the system prompt are the start of every
request, and the provider's prompt cache only reads back up to the first byte that changed
("Why does the system prompt stay the same for the whole chat?"). The group's schemas arrive as a tool result
instead, which sits at the end of the conversation.

## 5. Code mode
A `run_code` program calls `tools.move(...)` directly. Its calls go through `scriptCall`, which finds a tool
whether it is declared or mounted (`toolOf`).

## 6. Older conversations
A conversation stored before this change called `chat_topic` or `move` by name. `groupsUsed` sees that in its
history and declares `more` for it, so its tool list matches what it called.
