# 0061. OpenAI conversations go back as the server wrote them

> Amended by ADR 0063: a session's helpers share one key, `<session>:helpers`; on the conversation's own model
> the completion review is a side turn on the conversation and uses its key.

Status: accepted (2026-12-21)

## Context

The owner's ledger (`usage`, 2026-12-14..21) showed ChatGPT-plan chats (provider `openai`, `gpt-6.3-astra`)
reading 7 % of their input from the prompt cache, against 98.5 % for Claude chats. Calls 3 seconds apart read
nothing while the input grew from 8.8k to 27k tokens. When a call did read, it read an older prefix (for
example 30 848 tokens after calls of 40–47k), every read a multiple of 128, and no call reported a cache
write. That is the pattern of calls landing on machines that do not hold the conversation, not of a prefix
that changes every call.

What the Responses wire did (`packages/llm/src/wire/openai-responses.ts`):

- it kept a reasoning item as `{id, summary, encrypted_content}` and rebuilt message and function call items
  from the blocks: calls went back without `status`, messages without `phase`, and arguments re-serialized
  from the parsed object, not as the model wrote them;
- every call of a chat, the helpers', the completion review's and the advisor's included, used the chat id as
  `prompt_cache_key`, with prompts that share nothing;
- a ChatGPT sign-in sent no header tying its calls together.

What the references do (read, not copied, ADR 0010): Codex (`codex-rs`, OpenAI's client, which the ChatGPT
sign-in guide configures against `api.openai.com/v1` with a `responses` provider) sends a `session-id`
header equal to `prompt_cache_key` on every Responses call; its comment says "ChatGPT derives cache affinity
from the Responses session-id header". It replays messages and calls with their `status`, and replays
server item ids. oh-my-pi replays the same items without ids; it keeps `status` because "GPT-6.2 drops every
reasoning item after a call replayed without it (`prefix_mismatch`)". OpenAI's reasoning guide asks a client
that replays history itself to "preserve each original `phase` value".

## Decision

1. **Each output item is kept whole and goes back unchanged** to the same provider, protocol and model
   (`sameSource`). On `response.output_item.done` the block's signature holds the server's item: the whole
   reasoning item (`thinkingSignature`), a message item less its `content` (`textSignature`), a function call
   less its `arguments` (`thoughtSignature`). The text and the parsed arguments stay on the block; the
   arguments' own bytes are kept too when re-serializing them would not give them back. Ids are kept as the
   server wrote them, as Codex does: with `store: false` and the encrypted reasoning sent back, the API
   accepts them, and Vidar has sent them since its first Responses client. `status` and `phase` go back
   because the server reads them. Answers stored before this change carry a bare id and still go back with
   it.
2. **Items Vidar writes itself carry the `status` the server gives finished ones**: another model's text and
   calls go as new items without ids or reasoning, but with `status: "completed"`.
3. **A ChatGPT sign-in sends `session-id` equal to `prompt_cache_key`** (`providers.ts`). An API key sends
   what it sent before: OpenAI's prompt-caching guide says GPT-5.6 and later route on their own and documents
   no such header.
4. **A call with a prompt of its own gets a key of its own** (`Context.cacheKey`): a helper
   `<session>:helper-<n>`, the completion review `<session>:review`, the advisor `<session>:advisor`. On the
   chat's key they share nothing with the chat, while each key's traffic goes to the same machines; the guide
   puts that at about 15 requests a minute before calls overflow elsewhere, and a burst of parallel helpers
   is past it. A copy of a conversation (a summary written on it) keeps its conversation's key, so it reads
   that cache. `sessionId` itself does not change: the ledger and the budgets find the chat and its owner by
   it.
5. **The endpoint stays `api.openai.com/v1/responses`.** OpenAI's guide for this sign-in
   (`developers.openai.com/siwc/token-sharing-open-source/models-and-inference`) says: "Use the public
   Responses API endpoint above for this ChatGPT plan usage flow; do not point it at ChatGPT's `backend-api`
   endpoints." Codex's `chatgpt.com/backend-api/codex` takes a different login.

## Not done

- **An effort change mid-chat** still changes the request's `reasoning.effort`, which can rewrite the hidden
  instructions in front of the prefix. GPT-6 takes a `configuration_update` input item instead; using it needs
  the effort the conversation started with, which the stateless wire does not have.
- **WebSocket and `previous_response_id`**: they cut upload bytes, not billed input. Left out.

## Consequences

- A plan call is routed with its conversation, and its later reasoning is not dropped for an edited prefix.
  Measure it in the ledger: `cache_read_tokens` close to the previous call's input for calls of one chat.
- `textSignature` and `thoughtSignature` on an OpenAI Responses answer hold JSON now. Only this wire reads
  them, and only for its own answers.
