# How does remote access stay safe?

cockpit's service can edit your files and run commands. On the computer, only programs on that computer can
reach it (it listens on 127.0.0.1). Remote access lets your phone reach it too, without letting anyone else
in. This note follows a request from the phone to the service and shows every check on the way.

## 1. Two doors
The service has two listeners (`apps/service/src/server.ts`):

- **Loopback, 127.0.0.1:7420**: the desktop app. No password, because only this computer can knock. One
  check was added: a browser page from another website cannot open it (the `Origin` header must be the
  desktop app's or the dev server's), because browsers let any site try `ws://127.0.0.1`.
- **Remote, 127.0.0.1:7421 by default, off until you turn it on** (`apps/service/src/remote.ts`): your
  devices. You choose the address on the Remote access page.

## 2. Pairing: a code you can see, a token you never type
On the computer, **Pair a device** opens a one-time code and shows a QR code of
`https://your-address/pair#code=…`. The code is after `#`, so the browser never sends it in the address to
any server or proxy; the pairing page's script reads it and fills the form.

The phone posts the code to `/pair`. `Devices.pair` (`apps/service/src/devices.ts`) compares it in constant
time; if it is the open code, the code is used up and the phone gets a **device token**: `cpd_` and 32 random
bytes. The service sends it back once, in a cookie, and keeps only `sha256(token)` in the `devices` table.
Even someone who copies the database cannot sign in with it.

Guessing is pointless: the code has 12 random characters, lives 10 minutes, closes after 10 wrong tries,
and `/pair` accepts only 5 attempts a minute from everyone together.

## 3. Every request shows its token
From then on the phone's browser sends the cookie with every request. The cookie is:

- **HttpOnly**: page scripts cannot read it, so a bug in the page cannot leak it;
- **SameSite=Strict**: another website cannot make your browser send it, so it cannot open cockpit's
  WebSocket in your name;
- **Secure** when the page came over HTTPS.

Programs can send `Authorization: Bearer cpd_…` instead. The listener hashes what it got and looks it up.
No match: a page request is sent to `/pair`, anything else gets **401**. That covers the app's files, its
manifest, `/api/device` and the WebSocket (`/ws`), which is refused before it opens.

Only two paths answer without a token: `/pair` itself, and the WhatsApp webhook, which proves its sender
differently (Meta signs every delivery with your app secret; see "How does WhatsApp connect?").

## 4. A device is not the computer
A paired device can chat, answer approvals and read the inbox like the app. It cannot change remote access,
pair another device, revoke one or start a tunnel, and it is never shown a pairing code. So a stolen phone
cannot make itself a second token or stop you from revoking it.

## 5. Revoking
The Remote access page lists every device with when it was paired and last seen. **Revoke** deletes its row:
the next request with that token gets 401, and its open connections are closed at once (code 4003). The app
on the phone then goes back to the pairing page.

## 6. HTTPS: Tailscale or a Cloudflare tunnel
Browsers turn the microphone on only for HTTPS pages, and a token sent over plain HTTP on a café's Wi-Fi
could be read. cockpit makes no certificates; it uses one of two tools you install yourself:

- **Tailscale** (recommended): `tailscale serve --bg http://127.0.0.1:7421` gives
  `https://<your-pc>.<tailnet>.ts.net`, which only your own devices in your tailnet can reach.
- **Cloudflare quick tunnel**: the Start button runs `cloudflared tunnel --url http://127.0.0.1:7421` and
  shows its random `https://….trycloudflare.com` address. Anyone could find that address, which is exactly
  why everything except pairing and the signed webhook needs a token.

Both reach the listener on 127.0.0.1, so it never has to listen on your network at all.

## Try it
Remote access › turn it on (127.0.0.1) › start a quick tunnel or run the Tailscale command › Pair a device ›
scan the QR code. Then revoke the phone and reload it: it lands on the pairing page.
