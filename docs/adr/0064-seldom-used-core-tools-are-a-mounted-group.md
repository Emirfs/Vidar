# 0064. Seldom used core tools are a mounted group

Status: accepted (2026-12-21)

## Context

Every request carries the schemas of the main agent's tool list. ADR 0028 already keeps the area groups
(devices, Jira, mail, CAD…) mounted behind `load_tools` and `call_tool`, but all of the core tools stayed in
the list, and the catalog grew with each mounted group:

- the owner's chat (the app declared, every other group mounted) sent 29,641 characters of tool schemas on
  every call, about 7.4k tokens;
- `load_tools` listed the name of every mounted tool in its description, and `call_tool.tool` was an `enum` of
  the same names: 3,885 characters together;
- the ten core tools below cost about 8.9k characters.

On Claude most of that is read from the cache, at a tenth of the price; on ChatGPT, where about 7 % of the
input is read from the cache, every character is billed in full on every call.

omp mounts its rarely used tools as commands (`tools.commands`, `tools/tool-commands.ts`): one catalog line
each, help on demand, and a call with bad arguments gets the help back. Following ADR 0010, the idea is taken
and the code is our own.

The owner's calls over the 30 days before 2026-12-21 (chats' and runs' `tool_call` events in `vidar.db`;
8,359 calls in 39 conversations), for the candidates:

| Tool | Calls | Conversations |
|---|---|---|
| memory | 71 | 21 |
| cd | 30 | 13 |
| chat_topic | 17 | 17 |
| artifact | 13 | 8 |
| handover | 3 | 3 |
| rewind | 2 | 2 |
| move | 2 | 1 |
| delete | 1 | 1 |
| lsp | 1 | 1 |
| ast_grep | 0 | 0 |

For comparison, shell was called in 34 conversations, read in 28, todo in 29, notes in 19, task in 10.

## Decision

### 1. A core group, `more`

`ast_grep`, `move`, `delete`, `lsp`, `artifact`, `handover`, `rewind` and `chat_topic` make the main agent's
`more` group (`MORE_TOOLS` in `packages/harness/src/toolset.ts`). It is a tool group like the others: mounted
unless the session names it in `toolGroups` or its history called one of its tools by name (`groupsUsed`), so
the tool list still never changes during a session (ADR 0028) and the system prompt stays the same bytes
(ADR 0062). A session given no `toolGroups` declares it, as it declares every group.

`memory` (half of the conversations) and `cd` (a third, and its rule that the agent moves rather than asks the
user to open a folder) stay in the list, with the other tools most conversations call. `run_code` stays too:
a program reaches mounted tools through `tools.<name>` like declared ones.

The rules of the moved tools (artifact, rewind, handover) leave the system prompt's feature rules and become
the group's (`MORE_RULES` in `prompt.ts`): in the system prompt when the group is declared, in `load_tools`'s
answer when it is mounted.

### 2. A slimmer catalog

- `load_tools` names each group with a one-line summary, not its tools. The `more` group's summary is its
  tools' names, with a hint for `artifact` and `rewind`.
- `call_tool.tool` and `load_tools.group` are plain strings. An unknown name answers with the names there are.
- Bad arguments to a mounted tool (whose schema is in no request) come back with the tool's description and
  schema (`checkedArguments` in `engine.ts`), so the next call is right. `load_tools` says so: a tool whose
  arguments the agent knows runs with `call_tool` at once.

### 3. The loop's own nudges say how to call

The topic reminder and the handover nudge ask for a call of a tool that may now be mounted. They name the call
the agent can make (`callFor` in `tool-groups.ts`): `chat_topic` when declared, otherwise
`call_tool with {"tool": "chat_topic", "arguments": {"topic": "…"}}`, so no group has to be loaded first.

## Consequences

- The owner's chat sends 21,378 characters of tool schemas instead of 29,641 (8,263 fewer, about 2k tokens per
  call; `chat.test.ts` asserts at least 8,000), and its system prompt about 600 characters fewer.
- A conversation that wants a moved tool makes one extra call (`load_tools`), or none when it calls it with
  `call_tool` directly; the 30-day counts put that at a few conversations in ten, against fewer tokens on
  every call of all of them.
- Chats and runs stored before this change called these tools by name: their `more` group is declared when
  they are restored, so their tool list matches their history. Its order differs from before (the group's
  tools follow the core ones), which rewrites their cache once.
- Helpers keep their read and write tool sets as they were; this decision is about the main agent.
