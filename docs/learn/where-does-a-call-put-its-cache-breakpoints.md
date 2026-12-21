# Where does a call to Claude put its cache breakpoints, and for how long?

Anthropic caches a request's beginning only where the request asks it to: a `cache_control` mark on a
block, called a **breakpoint**. One request may carry four. `anthropicBody` in
`packages/llm/src/wire/anthropic.ts` places them, and the call's `Context.cacheLifetime` says how long the
entries they write should last.

## How long: the cache lifetime
Writing to the cache costs more than plain input: 1.25× for a 5-minute entry, 2× for an hour-long one.
Reading it back costs a tenth. So a write pays off only if something reads it before it expires.

- **`long`** (the default). The main loop of a chat or run. On a Claude subscription the entry lasts an
  hour (`ttl: "1h"`), because the user's next message often comes later than five minutes. Keep-warm
  resends this same request, so it refreshes the same entries.
- **`short`**. Five minutes, for a prompt that is read again soon and then dropped. A helper's loop (the
  `task` tool) sends its next call seconds later, its siblings read the same head, and all of it is thrown
  away when they end. A summary's draft
  and its check run back to back on the conversation's cached prefix (`summarize` in
  `packages/harness/src/engine.ts`). The head they share with the chat is already cached for an hour, and
  those entries are read, not written again.
- **`none`**. No breakpoint at all, so nothing is written. Used by calls whose prompt is sent once: the
  completion review on a model other than the conversation's (`review.ts`), the advisor (`advisor.ts`),
  distillation (`distill.ts`), the retro
  (`retro.ts`), the soul draft (`soul.ts`), memory selection, shadow decisions (`decide.ts`) and the summary
  written from a transcript. On a subscription such a call used to pay 2× for its whole prompt. Now it
  pays 1×.

## Where: two marks at the head, two at the tail
1. **The last tool.** The tools come first in the prefix and rarely change.
2. **The last system block.**
3. **The newest turn's last block.** The next call reads everything up to here.
4. **The second-newest turn's last block.** This is the one that saves big steps.

Anthropic finds an earlier entry only if it lies about 20 blocks or fewer before a breakpoint. Suppose the
model calls 24 tools at once. The step then adds its answer (thinking plus 24 `tool_use` blocks) and 24
`tool_result` blocks. The newest mark sits 49 blocks past the previous call's newest mark, too far to see
it. The second mark sits at the end of the answer turn, which starts right after that earlier mark. When
the answer turn itself is longer than 16 blocks, the mark moves back to its 16th block (`BREAKPOINT_REACH`),
so it always lands within reach. The next call does the same with the marks this one wrote.

Thinking blocks never get a mark: Anthropic refuses `cache_control` on them. `markBefore` steps back to the
block before.

## What it is not
omp also places a checkpoint every 15 user turns. Vidar's head already takes two of the four marks, so a
checkpoint would take the second-newest mark's place, and the second-newest mark is the one that keeps big
steps cached.
