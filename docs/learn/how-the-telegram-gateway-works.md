# How does the Telegram gateway work?

The Telegram gateway lets you answer approvals, read results and talk to cockpit's agent from your phone.
It is optional: without a bot token none of it runs.

## 1. A bot of your own
Telegram bots are accounts that programs control. You make one by writing `/newbot` to **@BotFather** in
Telegram; it gives you a **token** such as `123456789:AA…`. Whoever has the token controls the bot.

In **Gateways** you paste the token. The service asks Telegram who the bot is (`getMe`); if Telegram
accepts, the token goes into the system's credential store (Windows Credential Manager) under the name
`gateway:telegram`, never into the database (`TelegramChannel.setToken` in `apps/service/src/telegram.ts`).

## 2. Asking Telegram for news (long polling)
Your computer is not reachable from the internet, so Telegram cannot call it. Instead cockpit calls
Telegram: `getUpdates` with "wait up to 25 seconds". Telegram answers as soon as a message arrives, or
empty after 25 seconds, and cockpit asks again at once (`TelegramBot` in
`packages/gateways/src/telegram/bot.ts`). Every update has a number; cockpit asks for "everything after
the last one I handled" and stores that number, so after a restart it continues where it stopped.

When Telegram cannot be reached, cockpit waits 1 s, 2 s, 4 s … up to a minute between tries and shows the
error. A refused token stops the bot until you paste a new one.

## 3. Pairing: only your chat counts
Anyone can find a bot and write to it, so the bot ignores everyone until you pair. **Pair a chat** shows a
code; you send `/start <code>` to the bot (the "Open in Telegram" button does it for you). The first private
chat that sends the right code becomes the only one the bot listens to. Messages and button presses from
any other chat are dropped without a reply (ADR 0011).

## 4. What cockpit tells you
The service passes every run event and chat message to every gateway as well as to the windows
(`apps/service/src/server.ts`). What to say is decided by `Gateway` (`apps/service/src/gateway.ts`), the
same for Telegram and WhatsApp; `TelegramChannel` (`apps/service/src/telegram.ts`) only runs the bot and
gives `Gateway` Telegram's side of the conversation, buttons and edits included. `Gateway` turns some
events into messages:

- **Approvals and questions** come with buttons (Allow / Deny, or the question's options), from every run
  and chat, forwarded or not: they hold work up and you can answer them from the phone. A press arrives
  as a `callback_query`; the gateway calls the same `answer`/`reply` as the app's buttons, so the run goes
  on exactly as if you had clicked in the window. When it is answered anywhere, the message loses its
  buttons and says how it was answered.
- **A run finished its turn or failed** and a **chat answered**, for conversations that are *forwarded*
  (below). The chat you write to from Telegram answers you in place instead.
- **Every new inbox item**: a **task's result** (ready for review or failed, with the files it changed and
  its cost), a **schedule's result**, a **daily budget** passed 80% or 100%. The inbox decides what is news
  (`apps/service/src/inbox.ts`); the gateway only says it. A run that belongs to a task or a schedule is
  reported by that item, not twice.

Each kind can be switched off in Gateways.

### Which conversations are forwarded
Not every chat or run is worth a message on the phone. Each one has a **forward** flag, stored in its row
(`forward` in `runs` and `chats`) and shown in the app as the paper plane button in its pane header
("Send to Telegram/WhatsApp"), in its right-click menu in the conversation list and in Ctrl+K. A new chat
or run takes the default from **Gateways › Conversations › Forward new conversations by default** (on until
you turn it off; one setting for Telegram and WhatsApp, the `forwarding` row of `gateways`). The service
passes the default to `RunManager` and `ChatManager` when they create a row; changing the default later
leaves existing conversations alone.

`Gateway` checks the flag only for "finished" and "answered" messages (`#runStatus` and `chatStatus` in
`apps/service/src/gateway.ts`, through `runs.forwards` and `chats.forwards`). Two exceptions keep the phone
useful: the gateway's own chat (where your plain messages go) is always forwarded, and chats created from
the gateway start forwarded whatever the default.

cockpit sends plain text, never Markdown, so nothing a model writes can break a message. Text longer than
Telegram's 4096-character limit is split at a paragraph, line or word break.

## 5. What you can tell cockpit
- `/status`: the service's uptime, live runs and chats, today's spend, the next schedule.
- `/runs`: live runs and busy chats with short ids; `/stop <id>` stops one.
- Any other message (or `/ask <text>`) goes to cockpit's agent in a chat of its own, with every tool and
  the same approvals. The answer streams back into one message, edited at most every 1.5 seconds (Telegram
  allows about one edit per second). `/new` starts a fresh chat with the next message.
- A **voice note** is turned into text on this computer and handled like a typed message; with the voice
  switch on, answers come back as voice notes too (see "How do voice notes become text and back?").

## Try it
Open **Gateways** (sidebar or Ctrl+K), paste the token, press **Pair a chat**, and send the code from your
phone. **Send test message** checks the path. Then start a run that needs an approval and answer it from
the phone.
