# How does a notification reach the phone while the app is closed?

A web page can only talk to the service while it is open. Close Vidar on the phone and its WebSocket is
gone, so nothing the service says can reach it. Telegram does not have this problem because Android keeps
one connection open for every app, to Google, and wakes the app when a message comes. Web Push lets a web
app use that same connection. This note follows one message, a board going offline, from the office PC to
the phone's screen (ADR 0039).

## 1. The phone subscribes once
On the phone, Settings › Appearance › **Turn on for this phone** (`apps/desktop/src/PushSettings.tsx`) asks
for the notification permission, then calls `pushManager.subscribe` (`apps/desktop/src/push.ts`) with the
service's **VAPID public key**. Chrome asks Google for a mailbox and gets back:

- an **endpoint**, an address on `fcm.googleapis.com` that only this browser reads;
- two keys: `p256dh` (the browser's public key) and `auth` (a 16-byte shared secret).

The page sends all three to the service (`push_subscribe`). The service stores them in
`push_subscriptions`, tied to the paired device that asked, so revoking the phone removes its subscription
too. It refuses an endpoint that is not on a known push service, so a device cannot make the service post
to any address it likes (`isPushEndpoint` in `apps/service/src/push.ts`).

The VAPID key pair was made once by the service; the private half sits in the credential store as
`push:vapid`.

## 2. Something happens
The ESP watchdog in `esp-devices.ts` hears nothing from a board for 150 s and raises `offline`. The
service's device listener (`server.ts`) already wrote a line for Telegram (`deviceEventText`); now it also
calls `push.notify(owner, { topic: "devices", title, body, view: { page: "device", deviceId } })`. New inbox
items (an approval, a goal waiting for review) go the same way under the `waiting` or `results` topic, held
back by quiet hours like Telegram's.

`notify` picks the owner's subscriptions that chose that topic.

## 3. The message is sealed for the phone
Google will carry the message, but it must not read it. `encryptPush` follows RFC 8291:

1. Make a one-time key pair and do ECDH with the phone's `p256dh`: a secret only the service and the phone
   can compute.
2. Mix that secret with `auth` and both public keys through HKDF, then with a random 16-byte salt, to get
   an AES-128 key and a nonce.
3. Encrypt the JSON (`{"title","body","tag","view"}`) with AES-GCM.
4. Send salt, record size, the one-time public key and the ciphertext as the body (`aes128gcm`).

A test encrypts RFC 8291's own example with its fixed keys and salt and gets the RFC's bytes exactly.

## 4. The message is signed for Google
Google only takes messages from the sender the subscription was made for. `vapidHeader` signs a short
token (`aud`: Google's origin, `exp`: 12 hours) with the VAPID private key and sends it with the public key
as `Authorization: vapid t=…, k=…`. Google checks it against the key the browser subscribed with.

Google answers 201. If it says 404 or 410, the phone dropped the subscription (the app was uninstalled, the
permission was taken away), and the service deletes the row.

## 5. The phone wakes its service worker
Android hands the message to Chrome, which decrypts it and starts Vidar's **service worker**
(`apps/desktop/public/sw.js`), even though no Vidar page is open. Its `push` handler shows the notification.
A `tag` like `device:fa-7ae9b284` makes a newer message about the same board replace the older one.

## 6. A tap opens the place
The `notificationclick` handler looks for an open Vidar window. If one exists it focuses it and posts
`{ type: "vidar-open", view }`; `useNotifications` (`notify.ts`) opens that view. If none is open it starts
the app at `/#open=<view>`, and the app opens the view once its layout has arrived.

## 7. Nothing twice
A phone with push still runs the page's own notifications (`notify.ts`) while the app is in the background.
When the service already sends this phone its news (`pushOnHere`), the page stays quiet.

## What it needs
- HTTPS: browsers give service workers and push only to secure pages, so the phone must open Vidar through
  Tailscale or the Cloudflare tunnel (see "How does remote access stay safe?").
- The office PC on: the service sends every message; Google only carries it.
