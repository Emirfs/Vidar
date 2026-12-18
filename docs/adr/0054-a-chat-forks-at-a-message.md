# 0054. A chat forks at a message

Status: accepted (2026-12-18)

## Context

The current phase (roadmap, Current, step 4) names "forking a session" among the ideas Vidar's engine takes
from other agents. The owner wants to try another way from a point in a chat without losing the chat.

| Source | What it does | What Vidar takes | What it leaves |
| ------ | ------------ | ---------------- | -------------- |
| pi | `/fork` picks one of your earlier messages: a new session file with everything before it, the message in the editor; `/tree` moves inside one session's branches | a fork before your message with the text ready to change | a tree inside one conversation (Vidar's chats are flat lists the sidebar and phone already show) |
| Claude Code | rewinding to an earlier message (double Esc) edits it in place, dropping what came after | editing a message and sending it again | losing the later part |
| opencode | sessions fork from a message into a child session | one new session per fork, linked to its parent | — |
| Vidar today | `chat_links` for self handover, chats as rows with stored model payloads, chat actions under answers | a new chat, a link, an action on the message | — |

## Decision

1. `chat_fork { chatId, seq }` (protocol 118, additive) makes a new chat of the caller: at an answer it
   holds the rows up to and including it, at the caller's own message the rows before it, with the
   message's text put in the new chat's box by the client.
2. The rows are copied whole, the model's own payloads included, in one transaction; the fork's agent starts
   from them like a chat after a restart. Same folder, model, account, topic and keep-warm; title "(fork)".
3. Forks have their own table `chat_forks` (migration 67): many per chat and a message's seq, unlike the
   one-to-one handover link. `ChatSummary.forkedFrom` shows the link on the fork.
4. The action sits on the message (desktop on hover, phone always shown), no new page.

## Consequences

- A fork is a full copy of the rows up to its point: a long chat forked often takes room in the database.
  No limit for now (provisional: measure the rows per fork once the owner uses it).
- Checkpoints stay with the chat that made them; the fork cannot undo the first chat's changes.
- Runs do not fork yet; the same request could take a `runId` later.
