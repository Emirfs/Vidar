# 0058. Code mode runs in a context that has only the tools

Status: accepted (2026-12-18)

## Context

Step 4 of the current phase has Vidar's engine take omp's `eval` in its own way. A task that takes many tool
calls (read twenty files, count, compare) puts every result into the conversation, where each costs tokens on
every later call. Writing a small program that makes those calls and prints only the answer keeps the
intermediate results out.

How the others do it (December 2026, from their docs and source):

| | Runtime | Calls from the program | Limits | What returns |
|---|---|---|---|---|
| Hermes `execute_code` | Python subprocess kept per session; RPC over a Unix socket | a fixed list of tools (no MCP), through the normal handler and approvals | 50 calls, 300 s, 50 KB stdout | stdout; a user message kills it |
| opencode `execute` | its own interpreter of a JavaScript-like language, no fs/process/timers | every tool and MCP tool, through the registry with their permissions | none by default | return value and logs |
| omp `eval` | Bun worker or Python kernel with full Bun/Node | every session tool through its ordinary approval | 30 s active time, 50 KiB window | stdout, logs, pictures |
| Anthropic programmatic tool calling | Python in Anthropic's container | the client's tools, each a normal `tool_use` back to the client | ~4 min per pending call | final stdout only |

The owner's conditions: every call a program makes goes through the loop's one path (checks, read-first, plan
mode, approvals); calls, time and output are bounded; steer and Stop end the program; the timeline still shows
each call.

## Decision

### 1. One tool, `run_code`, JavaScript, on the main agent

The program is the body of an async function. `await tools.<name>(args)` calls any tool of the main agent,
declared or mounted (an MCP server's too, ADR 0051), and resolves to its text; a failed or denied call
throws. `print` / `console.log` write the output. Only the printed output and the returned value come back;
the tool result then goes through `budgetedOutput` like any other (the rest archived word for word).

JavaScript, not Python: the service runs on Bun, so there is no interpreter to install or find, and the models
write it as well.

### 2. The runtime: a Worker thread, and inside it a `node:vm` context with nothing in it

`code-worker.ts` runs in a Bun `Worker`. The program runs in `vm.createContext(Object.create(null))`: the
language's built-ins and nothing else; no `Bun`, `process`, `require`, `import()`, `fetch` or timers. The
bridge (`tools`, `print`, `console`) is compiled inside the context, and only strings cross it, so no object of
the thread (whose `constructor.constructor` would reach its globals) is ever in the program's hands. The test
`code-mode.test.ts` checks the usual ways out (`this.constructor.constructor`, `Function("return this")`,
the bridge's functions, `import()`).

Why not the others' runtimes:

- a subprocess or omp's Bun worker with full globals could write files or start processes without asking:
  code mode would go around every approval, which the owner ruled out;
- opencode's own interpreter is the strictest, but a language implementation is far more code than this;
- running the context on the service's own thread could freeze the service: a program that loops without
  awaiting is only stoppable by ending its thread (`Worker.terminate`).

`node:vm` is not presented as a hardened sandbox against an attacker who knows an engine bug; it removes every
ordinary way to act except through tools. The program is the agent's own writing, and each tool call is
still checked and approved.

### 3. Each call is a call of the loop

The worker sends `{call, name, args}`; the engine's `scriptCall` runs it through `performCall` →
`runTool` with the main agent's tools, after the turn profile's advisor, and with `tool_call` / `tool_result`
events whose ids are `<run_code id>.<n>`. Approval cards, plan mode and the read-first gate apply unchanged; a
profile that narrows the tools narrows them for programs too. Calls run one at a time, in the program's order.
`run_code` itself is a `read`: alone it can do nothing.

A program may not call `run_code`, `task`, `ask`, `handover`, `rewind`, `cd` or `call_tool`.

### 4. Limits (provisional)

- 50 tool calls (Hermes's default); more are refused to the program.
- 60 s of the program's own time; time inside tool calls does not count (they wait for approvals and have
  their own limits). A program past it is ended.
- 1,000,000 printed characters, then it is ended. What the model reads is decided by `budgetedOutput`, not by
  dropping text.

Measure: the calls per `run_code` and `tool_result.ms` of `run_code` minus its calls' `ms` (step timing, PR
#137) over the eval set and real sessions; change the numbers from those.

A steer (`ToolContext.steered`) or Stop ends the thread at once; the output printed so far comes back with a
line saying why.

## Consequences

- One more core tool: the tool list changes once, for every session started after the update.
- A program cannot read a file, run a command or reach the network except through tools, so it can never do
  more than the agent could with the same calls one by one.
- Pictures a tool returns are not shown to programs (counted in the text).
- State does not persist between programs; each `run_code` is a fresh context.
