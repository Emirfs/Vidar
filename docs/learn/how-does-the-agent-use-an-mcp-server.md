# How does the agent use an MCP server?

An MCP server is a program (or a web address) that offers tools in a standard way: the Model Context
Protocol. Vidar's agent can use the tools of any server the owner allows (ADR 0051).

## 1. Adding one

Settings › Agent › Behaviour › MCP servers. A server is either a program on this computer (`stdio`: a
command and its arguments, e.g. `npx -y @modelcontextprotocol/server-filesystem C:\notes`) or an address
(`streamable HTTP`). Environment variables and headers usually hold tokens, so their values go straight to
Windows Credential Manager (`McpServers.set` in `apps/service/src/mcp-servers.ts`); the database and the
list keep their names only.

Saving starts the server once, lists its tools and keeps the list (`mcp_catalog` in `ui_state`). The panel
shows "N tools" or why it failed.

## 2. A project's `.mcp.json`

Many repositories carry a `.mcp.json` for Claude Code. When a conversation opens such a folder, Vidar reads
the file but starts nothing: the server appears in the panel as *Waiting for you*. **Allow** stores your
answer with a hash of the server's definition. If the file changes later (another command, another
argument), the answer no longer fits: the server stops and waits again. That way a repository you clone
cannot run a program on your computer just because you opened it.

## 3. What the agent sees

Each server is one **mounted tool group**, `mcp_<server>`. Its tools are not in the model's tool list; the
agent calls `load_tools` with the group's name to read their descriptions, then `call_tool` with
`mcp_<server>_<tool>` (`packages/harness/src/mcp.ts`). The tool list therefore stays the same for the whole
conversation, and the prompt cache holds (see *Why does saving tokens start with the prompt cache?*).

A conversation takes the servers' tools as they were when it started. A server added later reaches the
next conversation.

## 4. Approval

Every call of an MCP tool goes through the same path as `shell` or `edit` (`runTool` in `engine.ts`): its
arguments are checked against the server's schema, plan mode refuses it, and it waits for your approval
unless your mode lets commands run. Per server you choose:

- **Every tool asks, like a command** (the default);
- **Tools the server marks read-only run unasked**: the server's `readOnlyHint`, trusted because you said so;
- **Every tool runs unasked.**

A server saying a tool is read-only is never enough on its own.

## 5. When a server fails

`apps/service/src/mcp-client.ts` talks to the server. If it exits, drops the connection or does not answer
within 5 minutes, that one call fails with the reason (for example `The server stopped (exit code 1)`), the
agent reads it like any failed tool and goes on. The next call starts the server again. Stop and a message
you send while it works end the call at once and tell the server to cancel. After 10 minutes without calls
the server is stopped.

Long results are shortened and kept word for word like any other tool's (`budgetedOutput` in `archive.ts`).
