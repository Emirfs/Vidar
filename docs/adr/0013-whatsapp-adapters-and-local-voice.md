# WhatsApp through two adapters behind one gateway; voice on this machine

F6 adds WhatsApp next to Telegram, and voice notes in both directions. Five choices shape it and are hard to
undo once people rely on a linked phone, a business number or stored voice settings.

## 1. One gateway, many platforms

What a gateway says and hears (approvals and questions with choices, finished runs and chats, inbox items,
`/status`, `/runs`, `/stop`, `/ask`, `/new`, plain text and voice notes to a chat of the gateway's own) moved
out of the Telegram channel into `Gateway` (`apps/service/src/gateway.ts`). A platform only offers the
owner's conversation as a `Messenger` (`packages/gateways/src/messenger.ts`): send text, edit it where the
platform can, send a voice note. Telegram's bot and the WhatsApp links each produce one. The service hands
every event to every gateway; each switch (what to be told about, voice replies) is per gateway.

Platforms differ in two ways the `Messenger` states instead of hiding:

- **Buttons.** Telegram shows choices as buttons. WhatsApp's own interactive buttons exist only in the Cloud
  API and allow three, so cockpit numbers the choices in the text on WhatsApp ("Reply 1 = Allow, 2 = Deny.")
  and a bare number answers the quoted prompt, else the latest one.
- **Edits.** Telegram edits a growing answer in place. WhatsApp cannot edit through the Cloud API, so the
  answer is sent once, whole, when the turn ends.

## 2. Both WhatsApp adapters, the user's choice

- **Baileys** (WhatsApp Web's protocol, MIT library) links cockpit to the user's own account as a linked
  device, by a QR code shown in the app; the session's keys live in `<data>/whatsapp/session`. It needs no
  business account and no public address, but it is not allowed by WhatsApp and can get the number banned;
  the app says so before linking. Without a paired number the owner is the account itself: cockpit reads and
  writes the "Message yourself" chat and ignores every other chat (and the user's own messages to other
  people). Those messages do not ring the phone, so another number can be paired with the same one-time code
  as Telegram. cockpit announces an up-to-date WhatsApp Web version and stays "offline" so the phone keeps its
  notifications. Baileys is imported only when this adapter starts.
- **Cloud API** (Meta's official API) sends from a business number with an access token. Incoming messages
  arrive only as webhook calls, and the service listens on `127.0.0.1` without authentication (CONTEXT
  caveat). The webhook is therefore a path on the service (`/webhooks/whatsapp` by default, configurable)
  whose every call is checked: the handshake needs the verify token, and every delivery must carry Meta's
  `X-Hub-Signature-256`, an HMAC-SHA256 of the raw body with the app secret; anything else is refused and
  nothing else is served on that path. Reaching it from the internet needs a tunnel until remote access (F7)
  exists; sending works without it. The owner is the number that sent the pairing code.

The access token, app secret and verify token are one JSON entry in the OS credential store
(`gateway:whatsapp`); the database keeps only the adapter, the phone number id, the webhook path, the owner
and the switches.

## 3. Speech to text: whisper.cpp, downloaded on first use

Speech to text runs on this machine, free and offline: whisper.cpp's `whisper-cli` with a multilingual
model (tiny, base, small or medium; base by default). It is taken from PATH if installed, else a pinned
release (`b5907`) is downloaded into `<data>/voice`, with the model from Hugging Face; the settings page shows
the download's progress. Pinning keeps a whisper.cpp update from changing behaviour by itself. A JavaScript
port (transformers.js on ONNX) was not chosen: it needs a native runtime under Bun on Windows and is slower
on CPU than whisper.cpp.

Every input (Telegram's and WhatsApp's OGG/Opus, the app's WebM recording) is converted by ffmpeg to 16 kHz
mono WAV first. Transcriptions run one at a time. The transcript is echoed back briefly ("Heard: …") and then
handled exactly like a typed message, so a spoken "1" answers an approval.

## 4. Text to speech: Windows' own voices, sent as OGG/Opus

Voices come from System.Speech through Windows PowerShell (`powershell.exe`, which has it; `pwsh` does not
by default). The text travels in a UTF-8 JSON file, never on the command line. ffmpeg encodes the WAV as
OGG/Opus, the format both platforms play as a voice note. Answers to messages from a gateway also come as a
voice note when that gateway's switch is on; the app reads any answer aloud on request. Markdown is reduced to
words first. Off Windows, reading aloud is unavailable.

## 5. ffmpeg: from PATH, else a static build

ffmpeg is taken from PATH; without it a static LGPL build (BtbN's) is downloaded into `<data>/voice` the first
time a voice note is needed. Reading aloud in the app does not download it and plays WAV instead.

## Consequences

- No new tables: WhatsApp's and voice's settings are JSON rows in `gateways` (`whatsapp`, `voice`). Protocol
  v12: `gateway_*` requests serve both gateways, `telegram_pair`/`unpair`/`test`/`notify` are gone.
- The first voice note waits for downloads (about 160 MB for base and whisper.cpp; ffmpeg adds about 180 MB
  where it is missing).
- The Telegram client speaks three more Bot API calls than ADR 0011 lists: `getFile` and the file download
  for incoming voice notes, `sendVoice` for voice replies.
- A Baileys link can be refused or banned by WhatsApp at any time; the Cloud API path is the fallback.
- The Cloud API lets a business write freely only within 24 hours of the user's last message; notifications
  after that fail until the user writes again (templates are not used).
