# 0066. The provider summarises the conversation where it can

Status: accepted (2026-12-21)

## Context

A compaction (ADR 0028) wrote its summary in two calls on the conversation's cached prefix: a draft, then a
check of the draft against the conversation (`summarize` in `packages/harness/src/engine.ts`). Each call reads
the whole cached conversation and writes a summary-sized answer. Compaction starts at 75 % of the window
(capped at 690k tokens), so every call is large.

Both providers Vidar reaches with a subscription now summarise a conversation themselves:

- Anthropic's Messages API, on demand (https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand):
  a request with `compaction: {type: "summarize", instructions?}` and the beta `compact-2026-09-04` is answered
  with one `compaction` block (readable `content` and a `signature`, stop reason `compaction`). The block goes
  first in every later request, sent back exactly as it came, with the beta. Turns kept word for word follow
  it (https://platform.claude.com/docs/en/build-with-claude/compaction-keep-recent-turns). The page lists the
  models: Opus and Sonnet 4.6 and later, Haiku 5.5, Fable and Mythos. A Claude subscription is served at the
  same `api.anthropic.com`.
- OpenAI's Responses API (https://developers.openai.com/api/docs/guides/compaction): a
  `{"type": "compaction_trigger"}` item as the last input of `POST /v1/responses` is answered with one
  `compaction` output item (`encrypted_content`, opaque). It goes back as an input item. A ChatGPT sign-in is
  served at the public `api.openai.com/v1/responses` (`providers.ts`), so the same request works for it.
  `/responses/compact` exists too, but the trigger rides the normal stream and its prompt cache, so it is not
  needed.

omp tries these first and falls back to its own summary (ADR 0010: the idea is taken, the code is ours).

The two-call summary also kept its check when the draft already passed the term checks the compaction runs
anyway (`missingTerms`, `unsupportedTerms` in `archive.ts`).

## Decision

1. **A draft that passes the term checks stands.** The check runs only when the draft leaves out a path or id
   the older part named, or names one the conversation never did. Otherwise the summary is one call.
2. **The provider's compaction comes first** where `Llm.remoteCompaction` holds for the conversation's model
   (`Provider.remoteCompaction`; `compacts` in `packages/llm/src/providers.ts`: Anthropic's own API for the
   listed models, OpenAI's Responses API). The request (`Context.compaction`) carries the conversation's system
   prompt, tools and thinking and only the older part (the server summarises everything it is sent), so the
   prompt cache serves it. Anthropic gets Vidar's summary prompt as `instructions`, so both kinds of summary have
   the same sections. Not on a profile's `summarizer` model: only the model that wrote a block reads it back.
3. **The answer is a new content block**, `CompactionContent` (`summary`: readable text, empty for OpenAI's
   encrypted item; `signature`: the block or item as returned, JSON). It goes back unchanged, byte for byte, to
   the provider, protocol and model that wrote it, with the beta on Anthropic; any other model gets its summary
   as text, or nothing when it is encrypted.
4. **What makes Vidar's compaction lossless stays.** The block is the first message, an assistant message of its
   own. The first user message after it carries what `compactedMessages` always added: the archive pointer
   (`ctx:<id>`, `context_get`), the terms the summary left out or made up (all the older part's terms when the
   summary is encrypted), the user's own words, the pinned memory, the context reminder, the path rules, the
   plan and the notes.
5. **The text summary is the fallback.** A route without provider compaction fails a `Context.compaction` call at
   once, before any request (`streamWire`), so a fallback model of another provider never answers the
   conversation instead. A call that fails or brings no block (`max_tokens`, `refusal`, a 400) is not reported,
   and the summary is written as text as before.

## Consequences

- One call per compaction instead of two wherever the provider compacts or the draft passes the checks. The
  provider's call reads the cached older part and writes one summary.
- An OpenAI summary is unreadable: another provider's model, after a model switch, has only the lossless
  additions and the archive. Anthropic's summary moves with the conversation as text.
- `CompactionContent` is a new block in `AssistantMessage`: every wire, the token estimate, the archive's text
  and the advisor read it. Stored conversations keep it in their `compacted` change and replay it unchanged.
- OpenAI's model list for the trigger is not documented; a model that refuses it costs one failed request per
  compaction before the text summary.
- Not taken: Anthropic's threshold compaction and OpenAI's `context_management` (they compact inside an
  answer, outside Vidar's archive and lossless additions), and `/responses/compact` (the trigger does its job
  on the cached stream).
