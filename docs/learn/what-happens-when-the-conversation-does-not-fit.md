# What happens when the conversation does not fit?

A model reads its whole conversation on every call, and its **context window** caps how much that can be.
Vidar's agent keeps under that cap in three steps, all in `packages/harness/src/engine.ts`.

## 1. One budget for every tool result
A tool result enters the conversation in one place, `executeToolCall`. There `budgetedOutput`
(`archive.ts`) holds every result to `TOOL_OUTPUT_CHARS`: 16,000 characters, about 4,000 tokens. A longer
result is stored whole in the session's archive, and the model gets its first 12,000 and last 4,000
characters with one line between them:

```text
… [48210 characters left out here: the whole result is archived word for word as ctx:3fa9c1d2e0#0; context_get brings it back.] …
```

The rule is the same for every tool, so a batch of parallel reads cannot fill the window in one step
(each tool still has its own, larger cap: `read` 60k, `grep` 40k, `shell` 30k with its spill file).
`context_get` itself is exempt, since it is how the rest comes back, and so are `load_tools` and `skill`,
whose results are instructions. Images are left as they are. The timeline's tool row is cut to 4,096
characters as before; the budget is about what the model reads.

## 2. Compacting before the call, not after
Before every model call the loop works out what the call would carry (`pendingTokens`): the prompt
tokens the provider counted for the latest call, plus a rough estimate (four characters a token) of the
answer and the tool results added since. Past 75% of the window it compacts first: large old results go
to the archive, and when that is not enough the older part becomes a summary (see "How does the agent plan
and remember?"). If compacting frees nothing, it is not tried again before every call of that turn.

## 3. When the provider says it is too long
The estimate can be wrong, so the provider may still refuse the call. `isContextOverflow`
(`packages/llm/src/failures.ts`) recognises the providers' wordings: Anthropic's "prompt is too long",
OpenAI's "maximum context length" and `context_length_exceeded`, and the like; a rate limit on tokens per
minute is not an overflow. Then the loop:

1. compacts in `overflow` mode: old results to the archive first, else a summary written from a plain
   transcript (asking on the cached conversation would be refused too);
2. makes the same call once more.

A second refusal, or a compaction that freed nothing, ends the turn with one error, "The conversation does
not fit the model's context window, even after compacting it: …". The run stays ready: compact it or start
a new conversation, then send the message again.
