# How do helper agents show up in the conversation list?

cockpit's own agent can split work with its `task` tool: it names a few helpers, gives each a prompt, and
up to four run at the same time (`packages/harness/src/subagents.ts`). While they work, the conversation
list shows them indented under their chat or run, each with a status mark: a pulsing dot while it works,
then done or failed. Finished helpers fade and disappear after about 90 seconds.

## 1. No new events needed
The engine already reports everything the list needs, with events every run has
(`packages/protocol/src/runs.ts`):

```json
{ "kind": "tool_call", "callId": "c1", "name": "task",
  "input": { "tasks": [{ "name": "find config", "prompt": "…" }, { "name": "find config", "prompt": "…" }] } }
{ "kind": "tool_call", "callId": "find-config:x", "name": "read", "input": {}, "agent": "find-config" }
{ "kind": "tool_result", "callId": "c1", "ok": true, "output": "## find-config\n…\n\n## find-config-2\nThe helper failed: …" }
```

- The `task` call **starts** one helper per task.
- Events with `agent: <name>` belong to that helper (its own tool calls, approvals, compactions).
- The call's `tool_result` **ends** them all.

## 2. Following them
`HelperTracker` (`apps/service/src/helpers.ts`) reads these events for one run or chat:

1. On the `task` call it works out each helper's name the way the tool does: trimmed, spaces made
   dashes, and a second "find-config" becomes "find-config-2". Each helper is `working` with its
   `startedAt`.
2. On the matching `tool_result` each helper gets its `endedAt` and becomes `done`, or `failed` when the
   result was not ok or the helper's own section starts with the tool's failure words ("The helper failed:",
   "The helper stopped without an answer"). The tool returns ok even then, because the agent should still
   read the other helpers' answers.
3. One timer drops finished helpers 90 seconds (`HELPER_LINGER_MS`) after they ended and tells the service
   the list changed.

A turn that ends while helpers still work marks them failed; a stopped turn or a released engine clears
the list at once. `RunManager` uses a tracker only for runs of cockpit's own engine; Claude Code and omp
have their own sub-agents, which cockpit does not see, so their runs always list none. `ChatManager` uses
one for every chat, since chats always run cockpit's agent.

## 3. On the wire and on screen
`RunSummary.helpers` and `ChatSummary.helpers` (`HelperView` in `packages/protocol/src/conveniences.ts`)
carry the list in every `state`. The rail (`HelperList` in `apps/desktop/src/Conversations.tsx`) draws
them under the conversation's row. The fade is a 90-second CSS animation; because a window can open the
list in the middle of it, each item starts the animation with a negative delay equal to how long ago the
helper ended, so every window shows the same stage of the fade.
