# How does Vidar talk to model providers?

Every answer from a model is one HTTP request from `packages/llm` to the provider. Vidar writes those
requests itself; no other agent's library sits in between (ADR 0009). This note follows one call from
`llm.call()` to the wire and back, and then explains the sign-ins.

## One conversation shape, four wire protocols
Inside Vidar a conversation is always the same: a system prompt, messages (`user`, `assistant`,
`toolResult`) and tools (`packages/llm/src/messages.ts`). Providers speak one of four dialects, each in
its own file under `packages/llm/src/wire/`:

| Protocol | File | Path | Used by |
| --- | --- | --- | --- |
| Anthropic Messages | `anthropic.ts` | `POST /v1/messages` | Anthropic, OpenRouter and Copilot for Claude models |
| Chat Completions | `openai-completions.ts` | `POST /chat/completions` | OpenRouter, DeepSeek, Moonshot, Kimi, Copilot (Gemini, Kimi), local servers |
| Responses | `openai-responses.ts` | `POST /responses` | OpenAI (API key and ChatGPT sign-in), Copilot for GPT models |
| Gemini | `google.ts` | `POST /models/{id}:streamGenerateContent?alt=sse` | Google |

Each file does two things: it turns Vidar's conversation into the provider's JSON (`anthropicBody`,
`completionsBody`, …), and it turns the provider's stream back into Vidar's events. The model catalog
(`catalog-data.ts`) says which protocol serves which model; `providers.ts` adds the address and the
headers (which key header, which extra headers Copilot wants).

A model that came out after the catalog was written is found by `discover.ts`: every 6 hours the service
asks each provider with an account for its model list, and OpenRouter's public list
(`openrouter.ai/api/v1/models`) for that model's limits, prices, reasoning and tool use. A model is offered
only when OpenRouter knows its prices and it calls tools and answers in text, so an image or speech model, or
one whose bill Vidar could not count, never reaches the model picker. The catalog's own row always wins.

## Streaming with server-sent events
Nobody wants to wait a minute for a whole answer, so every request asks for a stream. The provider
keeps the HTTP response open and writes small text records as the model produces them:

```text
event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hel"}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"lo"}}

```

That format is called **server-sent events** (SSE): `field: value` lines, and a blank line ends one event.
`wire/sse.ts` reads them from the response body. The tricky part is that network chunks do not respect
lines, so a line can arrive in two pieces; the reader keeps the unfinished part until the rest comes.

Each client feeds what it reads into an `Assembler` (`wire/assembler.ts`). It builds the final
`AssistantMessage` block by block (text, reasoning, tool calls) and emits Vidar's own events:
`text_delta`, `toolcall_end`, and finally `done` or `error`. Tool arguments stream as pieces of JSON
(`{"pa` … `th":"a.txt"}`); they are parsed only when the block closes.

## What comes back besides text
- **Reasoning.** Models that think before answering send that thinking too. Anthropic signs it, OpenAI
  encrypts it, Gemini attaches `thoughtSignature`s. Vidar keeps those opaque strings on the blocks and
  sends them back unchanged on the next call to the same model, which lets the model continue its own
  reasoning. A different model gets the conversation without them.
- **Usage.** The last events report tokens: input, output, and cache reads and writes. Prices come from
  the catalog (`costOf` in `catalog.ts`). Anthropic can keep a cached prompt for an hour; those writes
  cost twice the input price.
- **Prompt caching.** Vidar marks the system prompt and the newest user turn as cacheable for
  Anthropic, and sends the run's id as `prompt_cache_key` to OpenAI, so the next call of the same run
  pays a fraction for the part it already sent.

## When things go wrong
An HTTP error becomes an error message that keeps the status, the provider's own text and any wait the
server asked for, e.g. `429 Too Many Requests {"error":…} [the server asked to wait 30s]`. `failures.ts`
reads that text: 429 and "usage limit" mean the account is limited until the wait is over, 529 and
"overloaded" mean a short pause, 401 means the login is broken. Rotation (`llm.ts`) then moves on to the
next account. Short-lived failures (a 503, a dropped connection) are retried twice before anything has
streamed. Aborting a run aborts the HTTP request, and the answer ends as `aborted`.

## Sign-ins (OAuth)
An API key is pasted once. A subscription sign-in instead lets the provider hand Vidar tokens after
you log in on the provider's own page. Two kinds of flow exist (`packages/llm/src/logins/`):

- **Authorization code with PKCE** (Claude, ChatGPT, OpenRouter). Vidar makes a random secret, the
  *verifier*, and sends only its SHA-256 hash, the *challenge*, in the sign-in link. After you approve,
  the browser is redirected to a small page Vidar runs on `127.0.0.1` with a one-time *code*. Vidar
  then trades code plus verifier for tokens. Someone who intercepts the code cannot use it without the
  verifier. When the browser runs on another device, you paste the code or the final address instead.
- **Device code** (GitHub Copilot, Kimi). Vidar asks the provider for a short code and shows it with
  a link; you type it on the provider's page, and Vidar asks every few seconds whether you have.

Either way the result is an *access token* (short-lived, sent with each call) and a *refresh token*
(used to get a new access token). `credentials.ts` refreshes an expired token right before a call, one
account at a time so two calls never refresh twice. Copilot adds a step: its GitHub token is traded
for a Copilot token that lasts about 30 minutes and also names the API host the account must use.

Tokens live in the operating system's credential store (`secrets.ts`), never in the database. A refresh
that fails marks the account **Needs login**, and calls move to the next account.

## Try it
`packages/llm/src/wire/wire.test.ts` serves recorded streams from a local `Bun.serve` and checks what
each client sent and built. Reading one test next to its client is the quickest way to see a protocol.
