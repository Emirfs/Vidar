# Telegram by long polling, paired to one chat

The Telegram gateway has to reach a service that listens on `127.0.0.1` only and has no authentication
(CONTEXT caveat). Telegram offers two ways to receive a bot's messages: a **webhook** (Telegram calls a
public HTTPS address) or **long polling** (`getUpdates`, which the bot calls and Telegram holds open until
a message arrives). A webhook would need a public address, a certificate and a tunnel into this machine,
and would open the service to the internet. Long polling needs only outgoing HTTPS.

A Telegram bot is public: anyone who finds its @username can write to it. cockpit's bot can start agents
that edit files and run commands, so it must obey exactly one person.

cockpit therefore:

- **Long-polls.** The service calls `getUpdates` with a 25-second timeout in a loop, backs off from 1 s to
  60 s while Telegram cannot be reached, stops for good when Telegram refuses the token (401/404), and
  stores the next update id (`offset`) in the database after each batch, so a restart neither loses nor
  repeats messages. No webhook is ever set.
- **Pairs with one private chat.** The settings page shows a one-time code (10 minutes, 12 random
  characters, closed after 10 wrong tries). The first *private* chat that sends `/start <code>` becomes the
  owner; its chat id is stored. From then on every message and button press from any other chat is dropped
  without an answer, so a stranger cannot even tell the bot is alive. Pairing again (a new code) replaces
  the owner; unpairing forgets it.
- **Keeps the token out of the database.** The bot token lives in the OS credential store next to the
  account secrets (`gateway:telegram` under service `cockpit`); the token is part of every Bot API URL, so
  every error message from the client has it removed before it is logged or shown.
- **Speaks the Bot API itself** over `fetch` (`packages/gateways`), without a bot framework: cockpit uses
  seven methods.

## Consequences

- No inbound network access, tunnel or certificate is needed; the gateway works behind any NAT.
- One token can be polled by one program at a time. A second cockpit (or a webhook someone set) makes
  Telegram answer 409, which the settings page shows as an error.
- Messages arrive within about a second, not instantly; fine for approvals and commands.
- Buttons carry a short random token, not run or chat ids (Telegram limits button data to 64 bytes); the
  service maps it back while it runs. Buttons sent before a restart answer "no longer waiting", which is
  true: live runs end with the service.
- The paired chat's id is personal data; it stays in the local database, never in the repository.
