# What happens when I fork a chat?

Forking takes a chat up to one of its messages into a new chat, so you can try another way from there while
the first chat stays as it is. It is an action on a message, not a page: under your message it reads
**Edit in a new chat**, under an answer **Fork from here** (on hover; always shown on a phone).

## 1. Where the fork starts
`ChatManager.fork` (`apps/service/src/chats.ts`), asked by `chat_fork { chatId, seq }` (protocol 118):

- at **an answer**: the new chat holds every stored row up to and including that answer, and goes on from
  it with your next message;
- at **your message**: the new chat holds every row before it, and the app puts that message's text in the
  new chat's box (`composeIn`, `Composer.tsx`), so you change it and send it again. This is the "edit a
  message and resend" of other agents, without losing the original thread.

Any other row (a tool call, a note) is refused: a fork starts at a message.

## 2. What is copied
The rows are copied whole, in one transaction (`forkChat`, `db.ts`): the visible messages and events, and
the model's own messages (`payload`, the rows clients never see). The new chat's agent starts from them as a
chat whose service restarted would: the same conversation, plan, notes and archived context (`ctx:` ids
point into the shared archive). It works in the same folder with the same model, account, topic and
keep-warm; it is yours even when you forked someone else's chat you may open; its title ends in "(fork)".

Not copied: the tokens and cost (the fork starts at zero), the queue, and checkpoints' undo (the files the
first chat changed belong to that chat's Undo).

## 3. How the two are linked
`chat_forks` (migration 67) holds the fork, the chat it came from and the message's seq; the link goes
with either chat when one is deleted. `ChatSummary.forkedFrom { chatId, seq }` puts a line on top of the
fork ("Forked from another chat …", with Open it). A chat can be forked any number of times, from any
message, even while it works: rows after the point are not taken.

## 4. Why not the handover link
A self handover (`chat_links`, ADR 0028) is one chat going on in exactly one other when its context is
full; its table has one row per chat that handed over. Forks are many per chat and start at a message, so
they have their own table.
