# How do helper agents show up in the conversation list?

Vidar's own agent can split work with its `task` tool: it names a few helpers, gives each a prompt, and
up to four run at the same time (`packages/harness/src/subagents.ts`). While they work, the conversation
list shows them indented under their chat or run, each with a status mark: a pulsing dot while it works,
then done or failed. A helper waiting for a free place or for a prerequisite is not listed until it starts.
Finished helpers fade and disappear after about 90 seconds.

## 1. No new events needed
The engine already reports everything the list needs, with events every run has
(`packages/protocol/src/runs.ts`):

```json
{ "kind": "tool_call", "callId": "c1", "name": "task",
  "input": { "tasks": [{ "name": "find config", "prompt": "…" }, { "name": "check build", "prompt": "…" }] } }
{ "kind": "helper_batch", "batchId": "b1", "assignments": [{ "name": "find config", "dependsOn": [] }, …] }
{ "kind": "helper_state", "batchId": "b1", "name": "find config", "state": "working" }
{ "kind": "tool_call", "callId": "find config:x", "name": "read", "input": {}, "agent": "find config" }
{ "kind": "helper_state", "batchId": "b1", "name": "find config", "state": "done" }
{ "kind": "tool_result", "callId": "c1", "ok": true, "output": "## find config\n…\n\n## check build\nThe helper failed: …" }
```

- The `task` call **names** its helpers.
- A `helper_state` of `working` **starts** one. The engine sends it only when the helper really starts,
  not while it waits for one of the four places or for a prerequisite.
- Its `done`, `failed` or `blocked` state **ends** it.
- Events with `agent: <name>` belong to that helper (its own tool calls, approvals, compactions).
- The call's `tool_result` ends any that are still working.

## 2. Following them
`HelperTracker` (`apps/service/src/helpers.ts`) reads these events for one run or chat:

1. On the `task` call it notes each helper's name the way the list shows it: trimmed, spaces made dashes
   ("find-config"). Nothing is listed yet.
2. On a helper's `helper_state` of `working` that helper is listed as `working` with its `startedAt`. On
   `done` it becomes `done`; on `failed` or `blocked` it becomes `failed`, with its `endedAt`.
3. On the matching `tool_result`, a helper still `working` gets its `endedAt` and becomes `done`, or
   `failed` when the result was not ok or the helper's own section starts with the tool's failure words
   ("The helper failed:", "The helper stopped without an answer").
4. One timer drops finished helpers 90 seconds (`HELPER_LINGER_MS`) after they ended and tells the service
   the list changed.

An error that starts with a working helper's name (`check build: …`) is that helper's, not the turn's.

A turn that ends while helpers still work marks them failed; a stopped turn or a released engine clears
the list at once. `RunManager` uses a tracker only for runs of Vidar's own engine; Claude Code and omp
have their own sub-agents, which Vidar does not see, so their runs always list none. `ChatManager` uses
one for every chat, since chats always run Vidar's agent.

## 3. On the wire and on screen
`RunSummary.helpers` and `ChatSummary.helpers` (`HelperView` in `packages/protocol/src/conveniences.ts`)
carry the list in every `state`. The rail (`HelperList` in `apps/desktop/src/Conversations.tsx`) draws
them under the conversation's row. The fade is a 90-second CSS animation; because a window can open the
list in the middle of it, each item starts the animation with a negative delay equal to how long ago the
helper ended, so every window shows the same stage of the fade.
