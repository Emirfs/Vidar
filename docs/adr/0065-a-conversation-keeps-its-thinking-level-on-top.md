# 0065. A conversation keeps its thinking level on top; changes ride on their messages

Status: accepted (2026-12-21)

## Context

The thinking level came with each message (`ChatControls.thinking`) and went straight into the request's
head: `output_config.effort` on Claude, `reasoning.effort` on OpenAI. A change mid-conversation rewrote that
head. On Claude a change of thinking parameters invalidates the cached messages; on OpenAI the request
changes before every item. Either way the whole conversation was written to the prompt cache again, at 1.25×
the input price (2× for a Claude subscription's hour-long entry).

The composer's "Auto" sent no level and said "The model's default". For adaptive Claude models (Opus 4.6 and
later, `thinkingFields`) no `thinking` field means no thinking at all, not the model's default. Gateways,
calls and schedules, which send no controls, had no thinking on Claude for the same reason.

omp keeps the top-level effort fixed for a conversation and sends changes as per-message controls
(`planAnthropicEffortControls`, `applyCodexStableEffort`), and its auto level is picked by a judge model.
Following ADR 0010, the ideas are taken and the code is our own.

## Decision

### 1. The first level is the conversation's

The loop records the level a user message is worked at on the message (`UserMessage.thinking`) where it
differs from the level in force (`recordEffort` in `engine.ts`). The first recorded level is the
conversation's (`conversationEffort`): every request of the conversation sends it as `Context.thinking`, the
summary's draft and check included, so the request's head never changes with the level.

### 2. A later level rides on its message, where the model takes it

`effortControls` (`packages/llm/src/thinking.ts`) walks the messages and returns a control wherever a
recorded level differs from the one in force. The controls depend only on the messages, so each request
repeats the previous one's bytes and adds after them:

- Anthropic (`takesEffortChanges`: Claude Opus 5 and later, Sonnet 5.5 and later, Haiku 5.5, Fable and Mythos
  5.1 and later, on Anthropic's own API): an empty `system` turn with `output_config: { effort }` before the
  message, with the `mid-conversation-output-config-2026-07-01` beta (`per-turn-control-2026-07-01`, Claude
  Code's name for it, on a subscription) on every request of such a model;
- OpenAI GPT-6 (not `-pro`): a `configuration_update` input item before the message. With an API key only: a
  ChatGPT sign-in answers the item with 400 `subscription_sharing_unsupported_capability`, so there the
  conversation keeps its level, as on models without per-message changes.

Elsewhere the wire leaves the recorded levels out and the conversation's level stays until a summary
compaction or a clear. The service log says so (`[thinking] …, but high stays until the conversation is
compacted or cleared`). Rewriting the head for a level change would cost more than the level saves.

### 3. A new head starts from the level in force

A summary compaction sends a new head anyway: `restartEffort` records the level in force on the new first user
message and drops the earlier changes. A clear starts with no level; a rewind keeps the levels of the
messages it keeps.

### 4. Restored conversations send the same bytes

The level is part of the stored user message. A chat stores the message's payload when it carries a level,
even when its text is the user's own (`ChatManager.#keep`), so `toModelMessages` replays it.

### 5. Auto picks a level for each message, by a local rule

`ThinkingChoice` (protocol 123) adds `auto` to the levels a request's `ChatControls.thinking` takes. Only
requests carry it: `ThinkingEffort`, which model lists and profiles use, keeps the levels, so older clients
parse every message the service sends. `autoEffort` (`packages/harness/src/effort.ts`) picks without a model
call: high for code, an error or stack trace, a message over 1,500 characters or a reasoning request over 200;
medium for a question, reasoning words (English and Turkish), an attachment or a message over 200 characters;
low otherwise. The pick keeps to the model's levels (`nearestLevel`: the level, else the next one up, else
the highest). A judge call would cost a request on every message to save thinking on some; the rule is free,
and wrong picks cost little because a change no longer rewrites the cache.

The composer's and the new-run dialog's "Auto" sends `auto` for a model with levels. A run on a second PC gets
no `auto`, since the worker may not know it: there it is a message with no choice (§6).

### 6. A message with no choice is picked for like Auto

Gateways, calls and schedules send no thinking choice. They get the same rule, within the model's levels
(`messageEffort`), so a short message thinks at low instead of paying a fixed level, and on adaptive Claude
they think at all, which they did not before. A listed model without levels gets none.

## Consequences

- A level change mid-conversation costs nothing in the cache on the models listed in §2, and on others it
  waits for the next compaction or clear instead of rewriting the conversation.
- With Auto, a short reply thinks at low: fewer thinking (output) tokens on trivial messages.
- Messages without controls now think on Claude, at the rule's level, which costs output tokens they did not
  spend before; short ones at low.
- Conversations stored before this change get their first recorded level at their next message; if that
  differs from what they sent before, that request writes the cache once.
- A model switch to one without the conversation's level sends no thinking until a compaction or a clear, as
  `thinkingFields` drops a level the destination does not take.
