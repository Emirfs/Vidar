# How does a chat work?

A **chat** is a conversation with a model, without a project and without tools: you ask, it answers,
and you can come back to it days later. A **run** is an agent working in a project; a chat only talks.
This note follows one chat through the code.

## 1. You press Enter
The Chats page (`apps/desktop/src/ChatsPage.tsx`) sends the first message with the model you picked:

```json
{ "type": "chat_create", "id": "r3", "model": "anthropic/claude-sonnet-4-5", "text": "Explain WAL mode" }
```

The `ack` carries the new chat's id (`createdId`), and the page opens it. Later messages in the same
chat are `chat_send`; they can carry another `model` or `accountId`, which the chat keeps from then on.

## 2. The service stores, then asks
`ChatManager` (`apps/service/src/chats.ts`) saves your message in the `chat_messages` table and calls
`chatTurn` (`packages/harness/src/chat.ts`) with **the whole conversation so far**. A model remembers
nothing between calls: every answer is computed from the full history sent with the question. That is
why a long chat costs more per message than a short one.

`chatTurn` goes through `packages/llm`, so a chat uses the same accounts, rotation and limit handling
as the `cockpit` engine.

## 3. The answer streams
While the model writes, every piece of text goes out as a `chat_delta` frame. Windows add the pieces
to a **draft** and show it with a blinking cursor. Deltas are not stored: when the answer is complete
the service saves it and sends it once more as a `chat_message`, which replaces the draft. A window
that opens the chat halfway through gets the draft so far in `chat_history`.

## 4. What is stored
| Column | For |
| --- | --- |
| `text` | What you see in the chat |
| `role` | `user`, `assistant`, plus `error` and `note` lines that are never sent to the model |
| `payload` | The provider's full answer (including hidden thinking and its signatures), sent back unchanged with the next question |

An answer you stopped has no `payload`; it is sent back as plain text, so the model sees what it had
already said.

## 5. Statuses
A chat is `working` while an answer is being written and `idle` otherwise. It never ends: there is no
*done*. You can rename it, delete it, or continue it with another model at any time.
