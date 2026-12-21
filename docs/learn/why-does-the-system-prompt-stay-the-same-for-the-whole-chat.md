# Why does the system prompt stay the same for the whole chat?

Every model call sends the tools, the system prompt and every message again. The provider keeps a copy of
that beginning (the prompt cache) and reads it back cheaply, but only up to the first byte that differs.
Change one word in the system prompt and every message after it is written again at full price or more
("Why does saving tokens start with the prompt cache?"). So Vidar's agent never changes its system prompt
during a conversation (ADR 0062). This note shows where the changing parts went.

## 1. What used to change it
The prompt once carried the working directory, today's date, the approval mode's rules, an agent profile's
instructions and, while a chat had no topic, a line asking for one. Naming the topic on turn 1 took that
line out on turn 2; turning on YOLO swapped the rules; a restart on a new day changed the date. Each of
these rewrote the whole conversation in the cache.

## 2. Where those parts go now
`chatPrompt` and `systemPrompt` in `packages/harness/src/prompt.ts` keep only what stays: who the agent is,
the computer and its shell, the rules, and the rules and skills of the folder the conversation started in.
Everything that can change goes in a **context reminder**, a `<system-reminder>` block in front of your
message:

```
<system-reminder>
Working directory: C:\work\shop
Today's date: 2026-12-21
Approval mode:
- Tools that change files or run commands wait for the user's approval. …
</system-reminder>

Add a login page.
```

`surroundings` in `engine.ts` compares what is true now (folder, date from `AgentStart.now`, mode, profile)
with what the conversation was last told (`told`, a `ToldContext`) and puts only the differences into the
reminder. Your first message hears everything; a later one only what changed, e.g. after midnight just
`Today's date: 2026-12-22`. A reminder is added at the end of the conversation, so everything before it is
still read from the cache.

## 3. Moving to another folder
`cd` used to rebuild the prompt with the new folder's `AGENTS.md` and skills. Now the next reminder says
`Working directory: …` and adds that folder's rules and skills, which hold while the agent works there.
The system prompt keeps the first folder's rules (`prepareRoot`).

## 4. After a restart
The reminder is part of your stored message, so a restored chat sends it again byte for byte. Each time the
loop tells something new it also stores a hidden `{kind:"reminded", told}` row; `toldFrom`
(`conversation.ts`) reads the latest one back. The restored session therefore builds the same system prompt
and only tells what changed while it was away, for example a new date.

## 5. The first plan
A new conversation's first message must start with a plan. The loop used to force the `todo` tool on the
first call only (`tool_choice`), and that change on the next call made Anthropic write the messages again.
Now the instruction in the message (`FIRST_PLAN`) asks for the plan, and every call is sent with the same
settings.

## 6. What still changes it
A profile that narrows the tool list changes the tools; rule files edited on disk reach the prompt at the
next start; a new model or account has a cache of its own. ADR 0062 lists them.
