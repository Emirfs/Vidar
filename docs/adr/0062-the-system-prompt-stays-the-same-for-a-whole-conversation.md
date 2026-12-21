# 0062. The system prompt stays the same for a whole conversation

> Amended by ADR 0063: a helper's system prompt holds no date, folder or name either; they come in its first
> message, so sibling helpers share one cached prefix.

Status: accepted (2026-12-21)

## Context

The provider's prompt cache matches a prefix: tools, then the system prompt, then the messages. One changed
byte in the system prompt writes every message after it again, at 1.25× the input price (2× for the
one-hour entry a Claude subscription uses).

The main agent's system prompt was rebuilt at every turn (`applyTools` in `engine.ts`), and several of its
lines changed during a conversation:

- `chat_topic`'s line ("This chat has no topic yet…", with the folder's topics) went away once the topic was
  set, usually on turn 2, and its list changed whenever another chat got a topic;
- the approval rules swapped when the user turned YOLO or plan mode on or off;
- `Today's date` came from the session's start, so it changed after a service restart on a new day;
- a profile's instructions came and went with the profile;
- `cd` reloaded the working directory, its rules and its skills into the prompt.

Next to it, the first message of a new conversation forced `tool_choice: todo` on its first call and dropped
it on the next. On Anthropic a different `tool_choice` invalidates the cached messages.

The owner's ledger (`usage`, 2026-12-14..21) shows the cost. Claude chats read 98.5 % of their input from the
cache, but 1.78 % of calls rewrite more than 20k tokens of cache (omp: 0.58 %). 260 calls with no cache read
at all make 32 % of all cache writes (omp: 49 calls, 4 %).

omp keeps its system prompt byte-stable and sends the date and working directory as a reminder on the first
user turn, journaling where each reminder went so a resumed session sends the same bytes
(`packages/coding-agent/src/session/date-cwd-reminder.ts`). Following ADR 0010, the idea is taken and the
code is our own.

## Decision

### 1. Nothing in the main agent's system prompt changes during a conversation

`chatPrompt` and `systemPrompt` (`packages/harness/src/prompt.ts`) hold only what stays: who the agent is, the
operating system and shell, the rules for tools and the loop, a rule that names the context reminder, the
feature rules for its tools, and the rules and skills of the folder the conversation started in
(`ToldContext.root`). The declared groups' rules and a device or bot chat's `context` follow as before.
Consultations and helpers are single tasks with prompts of their own; they keep the date and folder in their
prompts.

### 2. What changes goes out as a context reminder, appended, never rewritten

A **context reminder** is a `<system-reminder>` block in front of a user message (`contextReminder`). It
carries only what changed since the conversation last heard it (`surroundings` in `engine.ts`):

- the working directory, and after a `cd` the rules and skills of the new folder, which replace the system
  prompt's while the agent works there (or a line saying the system prompt's apply again once it is back);
- today's date, from the session's clock (`AgentStart.now`, so tests can move it);
- the approval mode: always-ask, YOLO or plan mode, with its rules;
- the agent profile's instructions, or a line saying no profile applies any more;
- the chat's missing topic (`topicReminder`), on every message of the user's own while it has none.

The first user message of a conversation tells all of it. A steer tells what changed meanwhile, so a mode
switch mid-turn reaches the model at once. A compaction's summary carries the whole reminder again, since the
messages it replaces carried the earlier ones (`compactedMessages` `lossless.reminder`); a cleared
conversation starts over and hears everything with its next message. A summary quotes the user's words
without the reminders (`withoutReminders`).

### 3. `cd`, profiles and rule files: what still rewrites

- `cd` no longer touches the system prompt (above).
- A profile's instructions no longer touch it either. A profile's `tools` list still narrows the tool list,
  and with it the feature rules that follow the tools: those rewrite the prefix when such a profile starts or
  ends. Hiding tools from the model is the point of that setting, so the rewrite stays. A profile's `model`
  has a cache of its own anyway.
- Rule files are read when the session starts. Edited on disk, they reach the prompt at the next start (a
  service restart), which rewrites the cache once.
- A device or bot chat's `context` is built when its session starts; a change reaches the prompt the same way.
- A new model, account or thinking level has its own cache or changes the request, as before. Compaction,
  pruning, rewind and clear rewrite messages by design.

### 4. The first plan is asked for in the message, never forced

The two ways to keep `tool_choice` stable were to keep it forced for the whole first message or to drop it.
Forced for every call of the message, the model must call `todo` on every call and can never end its turn,
so that is not an option. The loop sends no `toolChoice`: `FIRST_PLAN` in the message ("You MUST call todo
first…") asks for the plan. That is what already happened with thinking on (Anthropic and DeepSeek refuse a
forced tool then) and on models that refuse it outright (Claude Opus 5.5). The retry without a forced tool
(`callUnforced`) goes with it.

### 5. Restored conversations send the same bytes

The reminder is part of the user message, so a chat's stored message (its payload) and a run's stored
`message` change replay it as sent. What the conversation has been told is journaled as a
`{kind:"reminded", told}` context change whenever it changes; `toldFrom` reads the latest one back. A restored
session builds the system prompt from `told.root` (while that folder exists) and tells only what changed
since: after a restart on the same day nothing is added; on a new day only the date.

## Consequences

- Within a conversation the system prompt and tools stay the same bytes from call to call (proven in
  `engine.test.ts`, "the cached prefix"), so turn 2's topic, a YOLO switch, a new day and a restart no longer
  rewrite the cache.
- The first message of a conversation grows by its reminder (about 600 characters), once. A chat that never
  gets a topic repeats the topic line with each message.
- Conversations stored before this change get their first reminder at their next turn, and one cache rewrite,
  since the system prompt's text changed.
- A chat's stored rows include a hidden `context` row per change of what it was told; seqs count it.
