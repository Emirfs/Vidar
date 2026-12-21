# 0057. Prompt-cache controls beyond Anthropic

Status: accepted (2026-12-18)

## Context

ADR 0028 made the prompt cache the first saving: a stable prefix, Anthropic's `cache_control` breakpoints,
and keep-warm (`warm.ts`), which re-sends the latest request without an answer shortly before the entry
expires. All of it was Anthropic-only. The OpenAI Responses wire sent `prompt_cache_key` and nothing else,
counted cache writes as new input, and a keep-warm refresh on any other provider failed by design. Google and
the Chat Completions providers only read cache hits from usage.

The rule for this change: use what each provider documents, nothing assumed. Where a provider documents no
control or no lifetime, leave it as it is and say so.

What the providers document (official docs, 2026-12-18):

| Provider (Vidar wire) | Controls | Lifetime, renewed by a read? | Cache-read usage | Used here |
|---|---|---|---|---|
| OpenAI GPT-5.6+ (Responses) | `prompt_cache_options {mode, ttl "30m"\|"12h"}`, `prompt_cache_breakpoint` on content blocks (≤4 writes); `instructions` billed uncached from GPT-6.2 | at least 30 min; a read renews to 30 min after it | `input_tokens_details.cached_tokens`, `cache_write_tokens` | yes |
| OpenAI before 5.6 (Responses) | `prompt_cache_retention` `in_memory`\|`24h` (5.5: `24h` only), `prompt_cache_key` for routing | "typically" 5–10 min or ~30 min; not guaranteed | same | key only, as before |
| GitHub Copilot (Responses/Completions) | none documented | — | as read today | unchanged |
| Google Gemini (generateContent) | implicit caching automatic; explicit `cachedContents` (beta, Gemini 3 and 2.5 only, storage billed per hour, not on Gemini 4) | implicit: best effort, no number | `usageMetadata.cachedContentTokenCount` | unchanged |
| DeepSeek (Completions) | automatic, on disk | "hours to days", no number | `prompt_cache_hit_tokens` | unchanged (already read) |
| Moonshot / Kimi (Completions) | `prompt_cache_options {mode "implicit", ttl "5m"\|"1h"}` on platform.kimi.ai | 5 min or 1 h | `prompt_tokens_details.cached_tokens` | not yet: see below |
| OpenRouter | `session_id` / `x-session-id` sticky routing; passes `cache_control` and OpenAI's options through | depends on the upstream | `prompt_tokens_details.cached_tokens` | unchanged (Vidar sends `x-session-id`; its Anthropic models already get `cache_control`) |

Sources: developers.openai.com/api/docs/guides/prompt-caching (read for this ADR); ai.google.dev/gemini-api/docs/caching,
api-docs.deepseek.com/guides/kv_cache, platform.kimi.ai/docs/guide/context-caching,
openrouter.ai/docs/guides/best-practices/prompt-caching (read by a research helper the same day).

## Decision

### 1. OpenAI GPT-5.6 and later, on OpenAI's own API

`openAiCacheControls(provider, modelId)`: provider `openai`, model `gpt-<major>[.<minor>]` at 5.6 or later.
For those requests (`openai-responses.ts`):

- the system prompt is the first `developer` message instead of `instructions`, with
  `prompt_cache_breakpoint: {mode: "explicit"}` on its block. From GPT-6.2 `instructions` are billed at the
  uncached rate on every call; a developer message is part of the cached prefix. The breakpoint gives the
  system prompt and tools a cached prefix of their own, so a conversation rewritten after it (a compaction, a
  clear, a rewind) still reads it. The tokens it covers are also covered by the implicit write, and the docs
  bill each token once at the longest lifetime covering it, so it adds no write;
- `prompt_cache_options: {mode: "implicit", ttl: "30m"}`: the documented default, sent so the lifetime the
  loop counts on is the one asked for;
- `cache_write_tokens` is read as `cacheWrite` (priced from the catalog, 1.25× input for these models) instead
  of being counted as new input, and the usage carries `cacheTtlMs: 30 min` (new optional `Usage` field).

Earlier OpenAI models, Copilot's GPT models and every other provider send what they sent before. So does a
ChatGPT sign-in: tried on a real account, it answers `prompt_cache_options` with 400 "not supported on this
model" for GPT-6.3 Astra, so these controls and keep-warm are for an OpenAI API key only.

`ttl: "12h"` (2.5× writes) is not used: whether it pays depends on how long the owner's chats wait, which is
what keep-warm already decides per chat.

### 2. Keep-warm wherever a lifetime is documented

`warm.ts`'s `ttlOf` takes the lifetime a usage reports (`cacheTtlMs`, renewed by a read as well as a write)
before Anthropic's write fields. `providers.ts` lets a refresh through for Anthropic and for the OpenAI models
above. An OpenAI refresh is the same body, unstreamed, with `max_output_tokens: 16` (the smallest the
Responses API takes: provisional, from its refusal of smaller values, not checked against today's API); the
answer is dropped. A refresh at 90 % of 30 minutes costs a cache read (0.1× input) instead of a 1.25× write;
`refreshesWorthIt` stops after 12 in a row (6 hours), from the prices in the usage.

### 3. Left as they are

- **Google**: implicit caching already applies and is read. Explicit `cachedContents` would move the system
  prompt and tools into a separate, hourly-billed resource that must be created, renewed and deleted, only for
  Gemini 3 and 2.5 (Gemini 4 has none); no documented lifetime for implicit entries, so no keep-warm.
- **Moonshot / Kimi**: `prompt_cache_options` is documented on platform.kimi.ai; Vidar's `moonshotai`
  provider calls `api.moonshot.ai` and `kimi-coding` calls `api.kimi.com/coding`, and neither page says those
  endpoints take it. Sending an unknown field risks a 400 on every call; it waits until it can be tried on a
  real account.
- **DeepSeek, Copilot, local servers**: nothing to control beyond what is read today.

## Consequences

- OpenAI GPT-5.6+ conversations cost what OpenAI bills: writes are no longer counted as new input, and from
  GPT-6.2 the system prompt is no longer billed uncached on every call.
- Keep-warm now works on those models; the chat setting means the same thing on both providers.
- `Usage.cacheTtlMs` is how a wire tells the loop a documented lifetime; a new provider with one sets it.
- Measured gain: `usage.cacheReadTokens` of the refresh (`cacheWarm` usage events) and of the first call
  after a wait, against `cacheWriteTokens` before this change. Not yet measured on a real OpenAI account.
