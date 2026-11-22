# How does WhatsApp connect?

cockpit can reach you on WhatsApp in one of two ways. You pick one on the Gateways page; both are optional.

## 1. Two doors into WhatsApp
WhatsApp has no free bot accounts like Telegram. There are two ways in:

- **Your own number, by QR code (Baileys).** WhatsApp Web works by linking a browser to your phone: the
  phone scans a QR code and from then on the browser holds keys that let it send and receive as you. The
  Baileys library speaks that same protocol, so cockpit can link itself the same way, as one of your
  "Linked devices". WhatsApp does not allow this and can ban numbers that do it; a secondary number is the
  safe choice.
- **Meta's Cloud API (official).** A business phone number in a Meta developer app. cockpit sends with an
  access token, and Meta delivers incoming messages by calling a web address of yours (a webhook).

Both sit behind one interface, `WhatsAppLink` (`packages/gateways/src/whatsapp/link.ts`): start, stop, send
text, send a voice note, and two events, "my state changed" and "a message arrived".

## 2. Linking with a QR code
When you press **Link with a QR code**, `BaileysLink` (`packages/gateways/src/whatsapp/baileys.ts`) opens a
WebSocket to WhatsApp's servers. WhatsApp answers with QR data; the service draws it as an SVG
(`WhatsAppChannel` in `apps/service/src/whatsapp.ts`) and the page shows it. A new code comes about every 20
seconds; after six unscanned codes cockpit stops asking.

You scan it in WhatsApp › Settings › Linked devices. WhatsApp then asks for a fresh connection (code 515),
cockpit reconnects with its new keys, and the state becomes **Connected**. The keys are saved in
`<data>/whatsapp/session`, so after a restart cockpit reconnects without a scan. If you remove cockpit from
Linked devices, WhatsApp says "logged out" (401); cockpit deletes the keys and asks you to link again.

Two details matter: cockpit announces the current WhatsApp Web version (WhatsApp refuses old ones), and it
stays "offline", because a linked device that is online stops your phone from ringing.

## 3. Who is the owner?
A linked account sees all your chats, so cockpit must pick the one that counts:

- By default, the owner is **you, in your "Message yourself" chat**. Messages you write there reach
  cockpit; everything else (other people's chats, groups, your messages to others) is ignored. Messages
  cockpit sends there come back as yours, so it remembers their ids and skips them.
- Messages to yourself do not ring the phone. For notifications that ring, **pair another number**: the
  Gateways page shows a one-time code, and the first chat that sends `/start <code>` becomes the owner, as
  with Telegram. A typical setup links cockpit to a second number and pairs your main one.

## 4. The Cloud API and its webhook
With the Cloud API, cockpit first asks Meta for the business number (`CloudLink.phoneNumber` in
`packages/gateways/src/whatsapp/cloud.ts`); only if Meta accepts the token is it stored, together with the
app secret and the verify token, in the system's credential store (`gateway:whatsapp`).

Incoming messages come as HTTP calls to a path on the service, `/webhooks/whatsapp` by default
(`server.ts` sends it to `WhatsAppChannel.handleWebhook`):

- **GET** is Meta's handshake: it carries your verify token and a challenge. Only with the right token
  does cockpit send the challenge back.
- **POST** is a delivery. Meta signs the raw body with your app secret (HMAC-SHA256) in the
  `X-Hub-Signature-256` header. cockpit computes the same signature and compares; a delivery without the
  right signature is refused (401), so nobody can fake your messages.

The service's own address is 127.0.0.1, and Meta needs a public HTTPS address. Turn on remote access and
start its Cloudflare quick tunnel (see "How does remote access stay safe?"): the webhook path is one of the two
things the remote listener serves without a device token, because Meta's signature proves the sender.
Sending works without it; only hearing you needs the tunnel. The owner is the number that sent the pairing
code. Meta lets a business write freely only within 24 hours of your last message.

## 5. Same conversation as Telegram
Once connected, the link hands its messages to `Gateway` (`apps/service/src/gateway.ts`), the same code
Telegram uses: notifications, `/status`, `/runs`, `/stop`, plain text and voice notes to cockpit's agent.
Two things differ, because WhatsApp has no inline buttons and the Cloud API cannot edit messages:

- Approvals and questions come numbered: "Reply 1 = Allow, 2 = Deny." Reply with the number (quote the
  message to answer an older one).
- Answers arrive whole when the agent is done, not growing in place.

## Try it
Gateways › WhatsApp › Your own number › **Link with a QR code**, scan it, then write `/status` to yourself.
With the Cloud API, start a tunnel, paste the details, enter the tunnel address plus the path and the
verify token in Meta's webhook settings, and pair your number.
