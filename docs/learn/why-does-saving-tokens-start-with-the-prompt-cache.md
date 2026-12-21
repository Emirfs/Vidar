# Why does saving tokens start with the prompt cache?

Every model call sends the whole conversation again: tools, system prompt, every message so far. What
keeps that affordable is the provider's **prompt cache**. It remembers the beginning of the last request,
and when the next request starts with the same bytes, that part is read back at a fraction of the price.

## 1. The prices that decide everything
On Anthropic (`packages/llm/src/wire/anthropic.ts` puts the `cache_control` breakpoints):

- reading a cached part costs 0.05–0.1× the normal input price;
- writing a part into the cache costs 1.25× (2× for the one-hour entry);
- the cache matches a **prefix**: tools first, then the system prompt, then the messages. Change one byte
  and everything after it is written again.

So one change near the front of a 100 000-token conversation costs about 125 000 tokens' worth. Removing
3 000 tokens of tool schemas saves about 150–300 tokens' worth per call. The change has to save on
hundreds of calls before it pays back once.

## 2. What that means for Vidar's savings (ADR 0028)
- **Tool groups stay out of the tool list, and the list never changes.** A chat declares its core tools
  and the groups it needs from the start. The rest are *mounted*: `load_tools` returns a group's rules and
  schemas as an ordinary tool result (appended at the end, so nothing before it changes), and `call_tool`
  runs one of its tools (`packages/harness/src/tool-groups.ts`). The loop unwraps a `call_tool` call into
  the real tool's call (`unwrapCall` in `engine.ts`), so approvals and the timeline see the real tool.
  The first design put a loaded group into the tool list and its rules into the system prompt. That saved
  schemas but rewrote the whole cached conversation each time.
- **Notes stay out of the system prompt** for the same reason: the `notes` call carries them.
- **Nothing in the system prompt changes during a conversation** (ADR 0062). The working directory, the
  date, the approval mode, a profile's instructions and a missing chat topic come as a context reminder in
  front of a user message, appended, instead of rewriting the front ("Why does the system prompt stay the
  same for the whole chat?").
- **Archiving old tool results** rewrites the conversation from the first stub on. So it happens only when
  it frees at least ~20k tokens, and the newest ~40k tokens of tool output stay whole
  (`pruneToolResults` in `archive.ts`).
- **Stale results go every call, near the end only.** A read that a newer read of the same file replaced
  becomes a stub before the next call when at most 8k tokens follow it, or anywhere once the cache has
  expired (`when-does-an-old-tool-result-leave-the-conversation.md`).
- **The cache entry must still be there.** A 5-minute entry has usually expired by the time a person
  answers in a chat. A Claude subscription login therefore asks for the one-hour entry, as Claude Code does.
- **Keep-warm** (per chat; the default for new chats is in Settings › Agent › Behaviour). Shortly before the entry expires, the
  agent sends its latest request again with `max_tokens: 0`: no answer is written, the cache is read, and
  its lifetime starts again. `packages/harness/src/warm.ts` decides when (90 % of the lifetime) and when to
  stop: the chosen window ran out, a refresh found nothing cached, or the refreshes would already have cost
  more than writing the conversation once more.
- **A big conversation that waits is compacted before its cache is lost.** From 200k tokens, right before
  the entry expires, the summary is written while it can still be read cheaply, so the next message starts
  small.
- **The summary itself reads the cache.** It is asked as the conversation's next message, with the same
  system prompt and tools, instead of as a transcript on a new prompt that costs the full price. The
  completion review is asked the same way.
- **Helpers share one head.** Every helper with the same access gets the same system prompt and tools; its
  name and task come in its first message, so siblings read what the first one wrote
  ("Why do helpers share one cached prompt?").

## 2b. Other providers (ADR 0057)
Each provider caches in its own way, and Vidar uses only what its documentation promises:

- **OpenAI GPT-5.6 and later, with an API key** (`openai-responses.ts`; a ChatGPT sign-in refuses these
  fields): the system prompt goes in the first developer message
  with a cache breakpoint after it (from GPT-6.2 top-level instructions are billed uncached on every call),
  `prompt_cache_options` asks for the 30-minute entry, and written tokens are counted as cache writes. A read
  renews the entry for 30 minutes, so keep-warm works here too: the refresh is the same request asking for
  the smallest answer (16 tokens). `Usage.cacheTtlMs` tells `warm.ts` the lifetime.
- **Earlier OpenAI models, Google, DeepSeek, Copilot**: their caches work by themselves and Vidar reads the
  hits; none documents a lifetime a refresh could renew, so there is no keep-warm for them.

## 3. Extra calls are the other cost
A call that does not reuse the conversation pays for everything it sends at the full price: a summary
written from a transcript, the advisor, memory distillation. Such a call writes nothing to the cache
(`cacheLifetime: "none"`), so it does not pay the write on top; see
`where-does-a-call-put-its-cache-breakpoints.md`. The distiller (`apps/service/src/distill.ts`)
reads a chat once after it goes quiet. It once had too little room to answer, so it read the same part
again at every quiet spell. Now a cut-off answer moves past that part.

## 4. Checking a change
ADR 0028 keeps a table of what changes the cached prefix and what adds calls. In the provider's usage, a
healthy conversation shows `cacheRead` growing call by call and `cacheWrite` staying small. A
`cacheWrite` the size of the whole conversation means something in front changed. The usage panel and the
runs list count cache reads apart from new tokens (`cacheReadTokens`), so a cheap cache read never looks
like a new token.

## Why token counts leave cache reads out

Every model call reads the whole cached prefix again, so adding cache reads up counts the context once per step: a 40-step turn on a 100k context would read as 4M tokens. Wherever the app shows a run's or chat's tokens (the run list, the flow panel's header, a helper's count, a bot's day on the Usage page) it counts what was sent new, written to the cache and answered (`newTokens` in `apps/desktop/src/ui.tsx`); the run list shows cache reads beside it as "+N from the cache". The cost still prices cache reads, at their lower rate.
