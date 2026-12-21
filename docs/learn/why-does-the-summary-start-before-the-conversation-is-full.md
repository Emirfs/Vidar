# Why does the summary start before the conversation is full?

When a conversation nears the model's context window (75 % of it, `compactThreshold` in `compaction.ts`),
Vidar's agent replaces the older part with a summary. Writing that summary takes one or two model calls on
the whole conversation: the provider's own compaction, or a draft and, when its terms fail the checks, a
check of the draft against the conversation it can still read (`summarize` in
`packages/harness/src/engine.ts`). Before this change the turn waited for them, right in the middle of the
work.

Now the summary starts earlier and is written beside the work.

## What happens

1. Before each model call `runTurn` counts the tokens the next call carries (`pendingTokens`). Past
   `PREPARE_AT` (80 %) of the threshold, and only for the session's own agent, `prepareSummary` starts the
   same `summarize` the threshold would run, on the conversation as it is at that moment, and does not wait
   for it. The work goes on.
2. The summary's calls are `quiet`: a failure is not shown as an error, because nothing is lost yet.
3. At the threshold `compact` does what it always did first: when archiving large old tool results frees
   enough, that is all. Otherwise it asks `preparedSummary` for the background summary and uses it if it
   still fits the conversation; if it is still being written, it waits for it (it started earlier than a
   new one would).
4. If there is none, it failed, came back empty, or the conversation changed under it (another compaction,
   a rewind, a clear), the summary is written there and then, as before.

"Still fits" (`stillFits`) means the conversation still begins with the very same message objects the
summary was written from, up to and including the first one it keeps word for word. Messages added after
the summary started are simply kept word for word after it.

## Nothing is lost that was kept before

The prepared summary only replaces the summary's calls. Everything that makes a compaction lossless is done at
the threshold, on the conversation as it is then, exactly as before: the summarised part goes to the
archive word for word (`ctx:<id>`), the paths and ids the summary missed are listed (`missingTerms`), names
it made up are flagged (`unsupportedTerms`), the user's own words are quoted, and the plan, the notes and
the pinned memory block come back whole.

## The cost

The summary is written once either way. Because it starts earlier, the conversation it summarises is a
little shorter, so the part kept word for word afterwards is a little longer. Its calls read the same
cached prefix as the agent's own calls, so the provider's prompt cache serves them.

## The 80 %

`PREPARE_AT` is a guess for now. The lead it leaves (a fifth of the threshold) must cover the tokens the
agent adds while the summary's calls run. Step timing (`usage.ms` on the summary calls, the prompt tokens
of the agent's calls in between) measures both. The eval set shows whether the change costs any passes: a
small window makes its short tasks compact, once with and once without the background summary:

```sh
bun run eval -- --a anthropic/claude-haiku-4-5 \
  --a-session '{"contextWindow":40000}' \
  --b-session '{"contextWindow":40000,"prepareSummary":false}'
```
