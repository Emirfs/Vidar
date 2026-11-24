# Why do some tool calls run at the same time?

Because reading three files one after another wastes time when nothing depends on the order. When the
model asks for several tool calls in one message, cockpit's loop runs the **reads** among them at once and
everything else one by one.

## The rule
`runTurn` in `packages/harness/src/engine.ts` walks the model message's calls in order. A run of
consecutive calls that are all "concurrent" goes out together with `Promise.all`; any other call runs alone.
A call is concurrent when:

- its tool's tier is `read` (it changes nothing, so it never needs an approval in any mode);
- the advisor raised no blocker on it;
- it is not one of the reads that still go one at a time (`SEQUENTIAL_READS`): `ask` (asks the user),
  `todo`, `notes` and `rewind` (change the session's state), `task` (starts helpers, which already run in
  parallel) and `memory` (a retain or forget turns into a write when prepared).

So `read a`, `grep b`, `edit c`, `read d` runs `read a` and `grep b` together, then `edit c`, then
`read d`.

## Order stays the model's
Each call still emits its `tool_call` when it starts and its `tool_result` when it ends, so the timeline
shows them finishing in whatever order they finish. What the model gets back is ordered: the results are
added to the conversation in the order the model asked for them, after the whole group is done.

## The plan step
Every `tool_call` event also carries `step`: the text of the plan item (`todo`) that was `in_progress` when
the call started, so a view can group calls under the step they belong to.
