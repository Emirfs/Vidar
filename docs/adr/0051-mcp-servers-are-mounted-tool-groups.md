# 0051. MCP servers are mounted tool groups

Status: accepted (2026-12-18)

## Context

The current phase (`docs/roadmap.md`, step 4) has Vidar's own engine take other agents' useful ideas in its
own way; an MCP client is named there. Vidar already speaks MCP to one program, SolidCraft
(`cad-headless.ts`), but its agent cannot use any other MCP server.

What the others do (December 2026, from their docs):

| | Transports | How the model sees the tools | Approval | Project file |
|---|---|---|---|---|
| pi (built in) | stdio, streamable HTTP | `mcp__<server>__<tool>`, by default only from code mode | none of its own | `.pi/mcp.json` after project trust |
| pi-mcp-adapter | stdio, HTTP (+SSE fallback) | one proxy tool `mcp` (search, describe, call); cached metadata | `approveTools` | asks per server, approval tied to the whole definition |
| opencode | stdio, streamable HTTP | `<server>_<tool>`, by default from its `execute` code mode | allowed by default | read with the project's config |
| Hermes | stdio, HTTP, SSE | every tool in the list as `mcp_<server>_<tool>` | per server `trust`: `full` (default) or `untrusted` | none |
| omp | stdio, HTTP, SSE | in the list as `mcp__<server>_<tool>`, a namespace past 12 tools | `write` tier, yolo by default | reads `.mcp.json`, `.claude/.mcp.json`, `opencode.json`… by itself |

Vidar's constraints: the tool list and system prompt never change during a session (ADR 0028), approvals
come from tiers the loop enforces (ADR 0041), secrets live in the OS credential store (ADR 0009), and nothing
outside the owner's word should start a program on his computer.

## Decision

### 1. One mounted group per server

Each server the owner allows is a tool group `mcp_<server>` behind `load_tools` / `call_tool`
(`packages/harness/src/mcp.ts`), never declared, whatever the session's `toolGroups`. Its tools are named
`mcp_<server>_<tool>`, cut to providers' 64 characters with a hash when longer. The group's rules say the
results are the server's data, not the owner's instructions, and carry the server's handshake instructions
(2,000 characters at most).

A session takes the servers' tool lists as they were when it started (`McpAccess.servers(cwd)`, read from the
kept catalog), so adding, removing or changing a server never rewrites a running conversation's cached
prompt; it reaches the next one. Sessions never wait for a server to start.

### 2. Approval is the owner's per server

Every MCP tool is `exec` unless the owner said otherwise for its server: `hints` lets the tools the server
annotates `readOnlyHint` run as reads, `read` the whole server. A server's own annotation alone never lowers a
tier (pi-mcp-adapter and Hermes trust by default; Vidar does not). Every call goes through `runTool`: schema
check, plan mode, approval, the result's budget and archive.

### 3. A project's file proposes, the owner decides

A conversation's folder and its parents up to the repository root are searched for `.mcp.json` (Claude
Code's format: `mcpServers`, `command`/`args`/`env` or `type`/`url`/`headers`, `${VAR}` expanded). What is
found is listed in Settings › Agent as waiting; nothing starts. The owner's approval is stored with a hash of
the definition (as pi-mcp-adapter ties it), and the file is read again at each start and each call: an edited
definition waits again, and a running server stops. omp starts such servers by itself; Vidar never does.

### 4. Vidar's own client, no dependency

`apps/service/src/mcp-client.ts` speaks JSON-RPC over stdio and streamable HTTP (POST answered with JSON or an
SSE stream, `MCP-Session-Id`, `MCP-Protocol-Version`, a new session after a 404). It covers the handshake,
paged `tools/list`, `tools/call` with a deadline and `notifications/cancelled`, `ping`, and
`tools/list_changed`; it declares no client capabilities and declines sampling, elicitation and roots. Not
covered: the old HTTP+SSE transport, resuming a broken SSE stream (`Last-Event-ID`), and OAuth (a token goes in
a header). The official SDK would add a dependency and its schema library for this much.

### 5. Secrets and the process

An owner's server keeps its environment variables (stdio) and headers (HTTP) in the OS credential store under
`mcp:<id>:env:<NAME>` / `mcp:<id>:header:<Name>`; `ui_state` keeps their names only, and views show names
only. A stdio server inherits the service's environment without names that hold secrets by convention
(`…_KEY`, `…TOKEN…`, `…SECRET…`, `PASSWORD`…); Hermes's short allow-list breaks `npx` on Windows.

### 6. Failures are tool results

A server that cannot start, exits, ends its session or does not answer in time fails that call with a
message; the turn goes on, and the next call starts the server again. Tool calls are never retried (they may
not be idempotent). The server stops after 10 minutes unused.

Provisional numbers, to set from measurement: the handshake and tool list 30 s (`MCP_CONNECT_TIMEOUT_MS`, from
the `mcp: … started in N ms` lines of service.log), a call 5 minutes (`MCP_CALL_TIMEOUT_MS`, from
`tool_result.ms` of `mcp_*` tools once step timing is in), idle 10 minutes (`MCP_IDLE_MS`, from how often a
stopped server starts again within the hour).

### 7. Who

The owner's chats (not bots') and runs get the servers. `mcp_server_set`, `_approve` and `_delete` are the
owner's, from the computer's own app only; `mcp_server_check` is the owner's. Agents never send any of them
through the app's requests (`vidar-control.ts`). Protocol 118.

## Consequences

- An MCP server is one more mounted group: no change to the cached prompt, one `load_tools` per conversation.
- A new server or tool reaches the next conversation, not the running one.
- OAuth servers need a token pasted as a header until OAuth is added.
- The "Vidar memory MCP server" of the same phase (Vidar as a server) is separate work.
