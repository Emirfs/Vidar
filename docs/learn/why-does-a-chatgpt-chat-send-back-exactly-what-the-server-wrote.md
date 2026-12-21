# Why does a ChatGPT chat send back exactly what the server wrote?

Because OpenAI only gives the cheap cache price to a request that starts the way an earlier one did, on a
machine that still holds it. Vidar keeps `store: false`, so OpenAI remembers nothing between calls: every
call sends the whole conversation again, and Vidar has to send it back the same way each time (ADR 0061).

## 1. Each answer is kept as the server's own items
An answer arrives as *output items*: a reasoning item (encrypted thinking), a message, a function call. When
an item is finished, `response.output_item.done` carries all of it. `streamResponses` in
`packages/llm/src/wire/openai-responses.ts` keeps that item on the block it belongs to:

- the reasoning item, whole, in `thinkingSignature`;
- the message item without its text in `textSignature` (the text stays in the block);
- the function call without its arguments in `thoughtSignature`, unless the model wrote them in a way that
  re-encoding the parsed arguments would not reproduce (`callSignature`); then the original text is kept too.

On the next call `convertMessages` puts each item back from its signature (`outputItem`): the same id, the
same `status` ("completed"), the same `phase` (for example "commentary" for a note before a tool call), the
same argument bytes. A call sent back without its `status` looks like an edited conversation to GPT-6.2 and
later, and the server then drops every later reasoning item. That is a different prompt, so it cannot match
what was cached.

Only an answer from the same provider, protocol and model goes back this way (`sameSource`). After a model
switch its text and calls go as new items without ids or reasoning, still with `status: "completed"`.

## 2. Calls of one conversation share a key, others get their own
OpenAI keeps a cache entry on one machine. `prompt_cache_key` (and, for a ChatGPT sign-in, the `session-id`
header with the same value, set in `packages/llm/src/providers.ts`) tells it which calls belong together, so
they land where their conversation is.

A chat's key is its id. Calls whose prompt has nothing in common with the chat get a key of their own
through `Context.cacheKey`: the chat's helpers share `<chat>:helpers` (`runHelper` in
`packages/harness/src/engine.ts`; their prompts match each other, ADR 0063) and the advisor uses
`<chat>:advisor` (`advisor.ts`). On the chat's key they would only crowd its machine. A summary and the
completion review are written on the conversation itself, so they keep the conversation's key and read
that cache. A review on another model gets the brief alone, under `<chat>:review`.

## 3. Checking it
`packages/llm/src/wire/wire.test.ts` ("each call's input is the last call's input plus what came since")
runs three calls of a tool-using conversation with reasoning and checks that each call's `input` starts with
the previous call's bytes and that nothing else in the body changed. In the usage ledger, a healthy ChatGPT
chat shows `cache_read_tokens` close to the previous call's input.
