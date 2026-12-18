# What happens when the agent writes a program?

Sometimes a task takes many tool calls whose results the agent only needs to count, filter or compare: read
twenty files and find which ones mention a setting. Each result would land in the conversation and cost
tokens on every later call. With **code mode** the agent instead writes a small JavaScript program and runs it
with the `run_code` tool (ADR 0052):

```js
let found = [];
for (const path of ["a.ts", "b.ts", "c.ts"]) {
  const text = await tools.read({ path });
  if (text.includes("keepWarm")) found.push(path);
}
print(found.join(", "));
```

Only what the program prints (and returns) comes back to the agent. The three files stay out of the
conversation.

## 1. The program can only use tools

`packages/harness/src/code-mode.ts` starts a Worker thread (`code-worker.ts`). Inside it the program runs in a
`node:vm` context built from an empty object: plain JavaScript, but no `Bun`, no `process`, no `require` or
`import`, no `fetch`, no timers. The only way it can touch anything is `tools.<name>(args)`.

## 2. Each tool call is a normal call

`tools.read(...)` sends a message to the agent's loop. The loop runs it exactly as if the model had asked
for it (`scriptCall` → `performCall` → `runTool` in `engine.ts`): arguments checked, the read-first gate, plan
mode, the advisor, and your approval if the tool needs it. The timeline shows each call under the program's id
(`r1.1`, `r1.2`…). If you deny a write, the program gets an error it can catch, and the file stays as it was.

Calls run one at a time, in the order the program makes them.

## 3. Limits

- 50 tool calls per program;
- 60 seconds of the program's own time (waiting for a tool or for your approval does not count);
- a program that prints more than a million characters is stopped.

Your message or Stop ends the program at once: the thread is terminated, and what it printed so far comes
back with a line saying why.

The printed output then goes through the same shortening as any tool result: what the agent does not read
now is kept word for word and can be brought back (`context_get`).
