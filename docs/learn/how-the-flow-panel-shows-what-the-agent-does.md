# How does the Flow panel show what the agent is doing?

A long agent turn is a stream of tool cards in the thread. The Flow panel (`apps/desktop/src/WorkflowPanel.tsx`)
folds the same stream into a picture of the work: the plan's steps, the calls made during each step, the
turn's helpers, and one line saying what the agent does right now. It needs nothing new from the service:
it reads the events the thread already has.

## 1. Where the events come from
- A run's thread is its `StoredRunEvent`s (`seq`, `at`, `event`).
- A chat's thread is `ChatMessage`s; rows with `role: "event"` carry the same `RunEvent`. The chat's
  user messages are turned into `{ kind: "message", role: "user" }` events so both look alike.

`buildFlow` walks that list once. The last user message starts the **current turn**: calls and helper
batches before it are older work and stay out of the panel.

## 2. Which step a call belongs to
When the agent starts a tool call, Vidar's engine puts the text of the plan item that is in progress into
the call:

```json
{ "kind": "todo", "items": [{ "text": "Read the config", "status": "in_progress" }, …] }
{ "kind": "tool_call", "callId": "c1", "name": "read", "input": { "path": "config.json" }, "step": "Read the config" }
```

The panel puts each call under the step with that text. A call without `step` goes under
"Before the plan" when it came before the turn's first plan, otherwise under "Other" (Claude Code and omp
have no step). A step the agent has since dropped from its plan keeps its calls in a group of its own.

## 3. Status and time
- A call is **running** until its `tool_result` arrives (then done or failed). The Vidar engine asks
  for approval with the call's id, so an `approval` with that id and no `approval_resolved` means
  **waiting for approval**. A call with no result once the turn is over shows "No result".
- A step's time runs from the plan that set it `in_progress` to the plan that set it `done`, both read
  from the events' `at`. The current step and running calls tick every second (`useNow`).
- The header line: "Waiting for you" while an approval or question is open, "Running `<tool>`" while a
  call has no result, "Thinking" in between, and the run's resting state after the turn. Model, tokens
  and cost come from the run's or chat's summary.

## 4. Helpers
The turn's `helper_batch` events are drawn with the same `HelperGraph` as in the thread, advanced by
`helper_state` and the helpers' `usage`. Helpers the summary lists that no batch declared are shown as a
plain list with their time.

## 5. Opening it and finding a call
The panel is a view of the right panel, opened on demand: the Flow button on the plan line above the
message box opens it (`openConversationView` in `conversationViews.ts`). A conversation offers it while
its agent keeps a plan (`ConversationPanel.tsx`). Clicking a call scrolls the thread to its card (each
card's `<li>` has `data-seq`) and outlines it for a moment.
