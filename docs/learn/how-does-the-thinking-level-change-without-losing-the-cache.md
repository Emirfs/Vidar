# How does the thinking level change without losing the cache?

Every model call sends the whole conversation again, and the provider reads back the part it has seen before
from its prompt cache, up to the first byte that differs ("Why does saving tokens start with the prompt
cache?"). The thinking level sits in the request's head: `output_config.effort` for Claude,
`reasoning.effort` for OpenAI. Changing it from High to Low used to change that head, so the provider wrote
the whole conversation again. Now the head keeps the conversation's first level and a change rides on the
message where it was made (ADR 0065).

## 1. Each message gets a level

`recordEffort` in `packages/harness/src/engine.ts` runs when a message of yours arrives. `messageEffort`
(`packages/harness/src/effort.ts`) turns the composer's choice into a level:

- a level you picked (Low, Medium, High) stays as it is;
- **Auto** asks `autoEffort`, a local rule with no model call: "thanks" is low, "Why does the retry loop give
  up?" is medium, a stack trace or a pasted code block is high;
- nothing picked (a Telegram message, a schedule) goes through the same rule, so a short "ok" from Telegram
  thinks at low.

Auto's pick keeps to the levels the model has (`nearestLevel`): Gemini 3 has only low and high, so a medium
pick becomes high there.

If the level differs from the one in force, it is written on your message: `{ role: "user", content: …,
thinking: "low" }`.

## 2. The first level stays on top

`conversationEffort` finds the first level written on a message. Every request of the conversation sends that
one as `Context.thinking`, so the head is the same bytes on every call.

## 3. A later level goes after the earlier messages

`effortControls` in `packages/llm/src/thinking.ts` walks the messages and returns a control wherever a written
level differs from the one in force. A conversation at High, then a message at Low, goes to Claude Opus 5.5
like this:

```json
{
  "thinking": { "type": "adaptive" },
  "output_config": { "effort": "high" },
  "messages": [
    { "role": "user", "content": [{ "type": "text", "text": "Plan the migration." }] },
    { "role": "assistant", "content": [{ "type": "text", "text": "A plan in three steps." }] },
    { "role": "system", "content": [], "output_config": { "effort": "low" } },
    { "role": "user", "content": [{ "type": "text", "text": "Go on." }] }
  ]
}
```

Everything before the `system` turn is what the previous call sent, so it is read from the cache. GPT-6 gets
`{ "type": "configuration_update", "reasoning": { "effort": "low" } }` in the same place. The wire tests in
`packages/llm/src/wire/wire.test.ts` ("a change of level keeps the request's head") check both.

## 4. Models that take no such control

`takesEffortChanges` lists the models that take one: Claude Opus 5 and later, Sonnet 5.5 and later, Haiku 5.5,
Fable and Mythos 5.1 and later on Anthropic's own API, and GPT-6. On any other model the written levels are
left out of the request, and the first level stays until the conversation is compacted or cleared. The
service log says so with a `[thinking]` line. A summary compaction starts the conversation with a new head
anyway, so `restartEffort` makes the level in force the new first one.

## 5. After a restart

The level is part of your stored message. The chat stores the message as the model got it whenever it carries
a level (`ChatManager.#keep`), so a restored chat sends the same levels in the same places and keeps reading
its cache.
