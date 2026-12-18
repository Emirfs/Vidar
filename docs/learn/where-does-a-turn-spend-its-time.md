# Where does a turn spend its time?

A turn is a chain of steps: the model is asked, it answers, its tool calls run, the model is asked again.
When a turn feels slow, the slow part is one of three things: waiting for the model to start, the model
writing, or a tool running. Step timing says which.

## What is measured

Vidar's own engine (`packages/harness/src/engine.ts`) puts the times on events it already emits, so they
are stored with the conversation like everything else:

| Event | Field | Meaning |
| --- | --- | --- |
| `usage` | `ms` | from sending the model call to its whole answer |
| `usage` | `firstMs` | from sending the call to the first piece the provider streamed (thinking, text or a tool call) |
| `tool_result` | `ms` | how long the tool itself ran |

`callModel` notes the time before `llm.call`, again when `forwardDeltas` sees the first streamed piece, and
again when the answer is complete. `runTool` times only `prepared.run()`: the wait for an approval is the
owner's time, not the tool's, so it is left out. A call that never ran (refused, denied, skipped by a steer)
has no `ms`.

Claude Code and omp runs do not report these times; their events simply lack the fields.

## Reading it

`timingOf(events)` (`packages/harness/src/timing.ts`) adds a conversation's events up: model calls, first
pieces and tool calls, each with the number of calls, the total, the median, the 90th percentile and the
slowest, then the same per tool and per model. `describeTiming` writes that as a few lines:

```
Model calls: 14 calls, 96.2 s in all, median 5.1 s, p90 14.8 s, slowest 21.0 s
First piece of an answer: 14 calls, 19.6 s in all, median 1.2 s, p90 2.4 s, slowest 3.9 s
Tool calls: 22 calls, 41.0 s in all, median 0.1 s, p90 6.2 s, slowest 31.4 s
  shell: 5 calls, 39.8 s in all, …
```

(The numbers above are an example of the shape, not a measurement.)

A keep-warm refresh is a `usage` event too, but it answers nothing, so it is left out of the sums.

## Why it is on the events and not in a table of its own

The timeline is already the record of what a turn did, and the Flow panel, the eval runner and a person
reading a stored conversation all start from it. A second store would have to be kept in step with it.
