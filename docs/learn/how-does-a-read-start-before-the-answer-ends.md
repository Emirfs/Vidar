# How does a read start before the answer ends?

A model's answer arrives in pieces: some text, then one tool call after another, then the end of the answer
(`done`). Writing three calls takes the model a few seconds. Vidar used to wait for `done` before it ran any
of them. Now the first reads start while the model is still writing the rest.

## Where the pieces come from

Each provider's stream goes through one assembler (`packages/llm/src/wire/assembler.ts`). When a call's
block closes, it parses the call's arguments and emits `toolcall_end`. That event comes before `done`.

On Anthropic, a tool's input is normally held back by the server until each parameter is whole. Every
Anthropic model on Anthropic's own endpoint takes `eager_input_streaming: true` on a tool, which sends the
input as the model writes it (`anthropicBody` in `wire/anthropic.ts`). The catalog marks those models with the
flag `e` (`ModelSpec.eagerToolInput`). Relays such as OpenRouter are not known to accept the field, so their
rows go without it. The field is the same on every call, so the cached tool prefix keeps its bytes.

## What the loop does with it

`callModel` in `packages/harness/src/engine.ts` reads the stream to show progress (`forwardDeltas`). It now
also hands each `toolcall_end` to `startEarly` in `runTurn`, which starts the call when:

- every tool call before it in the answer was started too: only the reads an answer **begins** with start
  early, because a read after a change must see what the change did;
- it is a read that may run beside others (`concurrent`: tier `read`, not `ask`, `todo`, `cd`, `task` and the
  other `SEQUENTIAL_READS`), and not `run_code`, whose program may change anything;
- its arguments were valid JSON (an answer the output limit cut off ends in a broken call);
- the user has not steered, and no `stream` rule (ADR 0054) watches the answer: a rule that stops the answer
  would throw it away, with its reads already run.

A started call runs through `executeToolCall` like any other, so every check still applies: plan mode, the
owner's rules before and after the call, approvals, the read-first gate.

When the answer is whole, the loop cuts the calls into runs exactly as before (see
[Which tool calls run side by side?](which-tool-calls-run-side-by-side.md)). For a call that already started,
it takes the started result (`early`) instead of running it again, and puts results back in the model's order.

## The cases that need care

- **A read that turns into a change.** Some read-tier tools decide their tier when prepared: a CAD tool's
  `new` action is a write. `runTool` makes such a call wait for the whole answer (`streamed`), so a change
  never starts before the answer ends. If the answer is dropped, it gets "Not run" instead.
- **A dropped answer.** If the call fails, is stopped, or a helper runs out of output, the loop waits for the
  calls it started before it goes on, so no tool runs past its turn.
- **A steer.** Calls not yet started are skipped as before; a call that already started keeps its real result.
- **The timeline.** The answer's text before its first call goes out as a message right before that call, so
  the thread still reads "text, then calls". Only the text after it goes out when the answer ends.

## Checking it

`engine.test.ts` ("calls started from the stream") streams an answer of two reads, a write and a read, and
logs every `toolcall_end`, `done` and `tool_call`. The two reads start before `done`; the write and the read
after it start after `done`, in that order; the results reach the model in the order it asked.
`wire.test.ts` checks that the field is sent for a flagged model and not for a relay.
