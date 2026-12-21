# How does the provider summarise a conversation?

When a conversation nears the model's context window, Vidar's agent replaces its older part with a summary
(`compact` in `packages/harness/src/engine.ts`). Anthropic and OpenAI can write that summary themselves, in one
call, and Vidar asks them first (ADR 0066).

## Asking

`summarize` checks `llm.remoteCompaction(model)`. It is true only where the provider's own API offers it
(`compacts` in `packages/llm/src/providers.ts`): Anthropic for the models its documentation lists, OpenAI's
Responses API. Then it sends one request with `Context.compaction`:

- the conversation's system prompt, tools and thinking, so the provider reads the cached prefix;
- only the older part, up to the cut: everything sent is summarised, and the newest part stays word for word.

The wire turns `Context.compaction` into the provider's request:

- Anthropic (`anthropicBody`): `compaction: {type: "summarize", instructions}` with Vidar's summary prompt, and
  `compact-2026-09-04` added to `anthropic-beta` (`betaHeaders`). No tool is forced.
- OpenAI (`responsesBody`): `{"type": "compaction_trigger"}` as the last input item.

A route that does not offer it (OpenRouter, Copilot, Google, a local server) fails the call at once in
`streamWire`, without a request.

## The answer

The provider answers with one block and no reply. The wire keeps it as `CompactionContent`:

- `summary`: Anthropic's readable summary; empty for OpenAI's encrypted item;
- `signature`: the block or item exactly as it came, as JSON.

## Putting it in place

`compactedMessages` (`packages/harness/src/compaction.ts`) puts the provider's message first, on its own. The
first user message after it says the summary is above and adds what keeps a compaction lossless: the archive
pointer for `context_get`, the terms the summary missed or made up, the user's own words, the pinned memory,
the context reminder, the path rules, the plan and the notes. The kept messages follow.

## Every later call

`convertMessage` (Anthropic) and `convertMessages` (OpenAI) send the block back by parsing `signature`, so the
bytes are the provider's own. Anthropic also needs the beta on every request that carries it. That happens only
for the provider, protocol and model that wrote it (`sameSource`). Another model gets the readable summary as
text, or nothing for an encrypted one.

## When it does not work

No block (the call failed, was cut off, was refused, or the route does not offer it) means the summary is
written as text, as before: a draft as the conversation's next message. A second call checks the draft only when
the draft fails the term checks (`missingTerms`, `unsupportedTerms`).
