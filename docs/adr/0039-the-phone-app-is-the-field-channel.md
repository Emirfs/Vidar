# The phone app is the field channel: remote access, Web Push, Hermes retired

The ESP field boxes sit at sites far from the office and reach Vidar over two public MQTT brokers
(ADR 0017), so where a board is does not matter. What mattered was the owner: they move between home, the
office and the sites, and reached the boards through Telegram, partly through Vidar's bot (one topic per
device) and partly through the old Hermes bot, whose topics, cron jobs and agent sessions still ran beside
Vidar. The owner asked to use Vidar's own interface instead of Telegram.

The facts that decided it:

- Vidar's service runs on the office PC, which stays on (sleep is off on mains power).
- The owner looks from an Android phone. Nobody else needs access for now.
- The phone app (PWA) already reaches the service through the remote listener (ADR 0014), with every
  page the desktop has. What it lacked against Telegram is the one thing a chat app does best: telling the
  phone while the app is closed. Notifications came only from an open page (`notify.ts`).

## Decision

### 1. The phone app over remote access is how the owner reaches the boards

The owner opens Vidar's PWA through the remote listener, paired like any device. Tailscale is the
recommended path (a fixed address, reachable only by the owner's own devices); the Cloudflare quick tunnel
stays the alternative. The office PC is on the company's network, so which one runs there is the company's
call: nothing is installed before the company agrees, and Vidar still installs neither (ADR 0014).

The boards keep talking to Vidar over MQTT. No firmware changes.

### 2. Web Push tells the phone while the app is closed

The service sends standard Web Push (RFC 8030) to the browser's push service: Google's for Chrome on
Android. Nothing is added to the board path and no Vidar server exists outside the office PC.

- **Keys.** The service makes one VAPID key pair (ECDSA P-256, RFC 8292) the first time it is needed and
  keeps the private key in the credential store (`push:vapid`). Clients get the public key in the state.
- **Subscriptions belong to a paired device.** Only a connection on the remote listener with a device token
  may subscribe, and the subscription is stored with that device (`push_subscriptions`, schema v49,
  removed with the device when it is revoked). The desktop app keeps its own notifications.
- **Only to push services.** A subscription's endpoint must be HTTPS on a known push service host (Google,
  Mozilla, Apple, Microsoft), so a paired device cannot make the service post to an address of its
  choosing.
- **The push service cannot read it.** Every message is encrypted for the browser (RFC 8291, `aes128gcm`)
  with Bun's own WebCrypto; no dependency is added. A push that the service says is gone (404, 410)
  removes the subscription.
- **What goes.** The same two outlets Telegram has: the owner's inbox items as they arrive (approvals,
  questions, goals waiting for review or stuck, task and schedule results, reports, incidents, budgets),
  held back by quiet hours like Telegram's, and device news (online, offline, faults, firmware, USB). Each
  subscription chooses topics: **waiting** (approvals, questions, goals), **devices** (device news,
  incidents) and **results** (everything else). All three are on by default.
- **A tap opens the place.** The notification carries the view (the chat, the run, the device, the inbox);
  the service worker focuses an open app and tells it, or opens the app at `/#open=<view>`.
- While a phone has a push subscription its page does not raise its own notifications, so nothing comes
  twice.

### 3. Hermes is retired

The boards answer to one host. Hermes' gateway, its Telegram topics and its cron jobs stop; the work its
crons did (the MHI soak and the passive protocol analysis) becomes goals of the boards' own bots in Vidar
(ADR 0032, ADR 0038). A script in the repo stops Hermes on the office PC, because Claude's shell cannot
reach the real AppData. The firmware repo's host tools stay: they are how firmware is built and tested.

### 4. Telegram stays optional

Vidar's Telegram gateway is untouched and still optional, like every channel. With push on the phone,
device topics are not needed; the owner may leave Telegram unpaired.

## Consequences

- **Google carries the notifications.** Their content is encrypted end to end, but Google sees that the
  office PC sent this phone a message, and when. Delivery depends on Google's push service.
- **The office PC must be on and signed in.** The service starts when the owner signs in. A Windows Update
  restart at night leaves Vidar down until someone signs in; starting the service at boot is a later step.
- **No remote access until the company agrees.** Until a tunnel runs on the office PC, the phone reaches
  Vidar only on the office network, and push works only from an HTTPS address.
- **Protocol 77, schema v49.** The installed desktop app must be rebuilt with the service.
