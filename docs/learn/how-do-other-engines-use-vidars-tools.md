# How do other engines use Vidar's tools?

Vidar's own agent can read a board, write to another agent, recall a memory card and comment on a Jira
issue. Claude Code and omp could not: those tools lived inside Vidar's own loop. Now the service offers
them over the Model Context Protocol, so any engine that speaks MCP can call them (ADR 0067).

## Two directions of MCP

- Vidar as a **client**: Vidar's agent uses someone else's MCP server (see "How does the agent use an MCP
  server?").
- Vidar as a **server**: someone else's agent uses Vidar's tools. This note is about that.

## The address says who is calling

The service answers on its own computer only, next to the app's connection:

| Address | Who that is | What it gets |
|---|---|---|
| `http://127.0.0.1:7420/mcp` | an agent outside Vidar | the boards, the memory, Jira; it lists and reads the other agents |
| `http://127.0.0.1:7420/mcp/as/<handle>` | that bot | the same, plus its device as the tools' home, its cards, lessons, recipes and goal, and `agent_send` in its own name |
| `http://127.0.0.1:7420/mcp/as/run:<id>` | that run | the same as outside, plus `agent_send` as that run |

An agent outside Vidar cannot write to the others: they would have nobody to answer. A bot or a run has a
conversation in Vidar, so an answer has somewhere to land.

In Claude Code: `claude mcp add --transport http vidar http://127.0.0.1:7420/mcp`. Other clients take the
same address as a "streamable HTTP" server.

## One implementation of each tool

`servedTools` in `packages/harness/src/served.ts` builds the tools from the same pieces the engine's tool
groups use (`deviceTools`, `agentTools`, `memoryTool`, `jiraTools`, `botTools`). The service gives it the
same access objects a chat gets (`mcpEndpoint` in `apps/service/src/server.ts`). So `device_status` does the
same thing whichever engine calls it, and the rules Vidar's own agent reads in its system prompt reach the
other engine as the server's instructions at the handshake.

## Who approves

In Vidar's loop a change waits for you by the conversation's approval mode. Over MCP the calling engine
asks you before it calls a tool, so a call that arrives runs. Two things still hold:

- a call the tool itself refuses is refused;
- a call that waits for you in every mode (a bot told to ask first, Jira set to ask) is refused with the
  reason, because the server has no way to show you an approval card.

## What goes over the wire

`McpEndpoint` in `apps/service/src/mcp-server.ts` speaks the protocol and nothing else. Each request is one
JSON message in an HTTP POST: `initialize`, `tools/list`, `tools/call`, `ping`. The server remembers nothing
between requests.

A tool call can take minutes: a board that answers late, or `agent_send` waiting for another agent's
answer. An HTTP client gives up when no response headers arrive for too long. So a tool call is answered as
an event stream: the headers go out at once, a comment line follows every 15 seconds, and the result is the
last event. A client that does not ask for a stream gets plain JSON.

## Who may connect

A program on this computer. A web page may not: a request that carries an `Origin` the app does not have is
refused, the same rule as for the app's own connection. The remote listener (phones, tunnels) does not
serve MCP at all.

## Try it

With the service running, list the tools with any MCP client pointed at `http://127.0.0.1:7420/mcp`, then
call `memory` with `{"action": "recall", "query": "…"}`: the cards are the ones your Vidar chats use.
