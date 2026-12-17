# Remote access through a second listener, for paired devices with their own tokens

Until F7 the service listened on `127.0.0.1:7420` only and had no authentication: whoever can open a
connection there controls agents that edit files and run commands on this computer. The phone app (the
PWA), calls, and Meta's webhook all need the service to be reachable from elsewhere. That is the single most
dangerous change cockpit makes, so these choices are recorded together.

## 1. A second listener, off by default; the loopback one stays

Remote access is a separate `Bun.serve` (`apps/service/src/remote.ts`) on an address and port the user picks
on the Remote access page: 127.0.0.1 (the default, for tunnels), one interface (for example the Tailscale
address), or 0.0.0.0. It is off until the user turns it on. The desktop app keeps talking to the unchanged
loopback listener without a token, so nothing about the desktop changes and no token has to be handed to
it. Both listeners share the same WebSocket handlers; a remote connection carries its device's id.

Making the existing listener authenticated was rejected: the desktop app would need a stored secret and
its CSP and autostart logic would change for no gain, since loopback is only reachable from this computer.

## 2. Every remote request needs a device token, with two exceptions

The remote listener answers only requests that carry a paired device's token, as an `Authorization: Bearer`
header (programs) or the `cockpit_device` cookie (browsers): the web app's files, its manifest, the
WebSocket upgrade (`/ws`) and `/api/device`. Without one, a page request is redirected to the pairing page and
anything else gets 401. Two paths answer without a token:

- **`/pair`**, the pairing endpoint: the page, and the POST that trades the one-time code for a token. At most
  5 attempts a minute are accepted, counted for everyone together (behind a tunnel every request comes from
  127.0.0.1, so a per-address limit would be no limit), and the code closes after 10 wrong tries.
- **The WhatsApp webhook path**: Meta cannot hold a device token; every delivery is checked against Meta's
  HMAC signature and the handshake against the verify token (ADR 0013), so it needs none.

The cookie is HttpOnly (scripts cannot read it), SameSite=Strict (another site cannot make the browser send
it, which also closes cross-site WebSocket hijacking) and Secure when the page came over HTTPS.

## 3. Device tokens: one per device, stored as a hash, revocable

Pairing works like the gateways' (ADR 0011): the app opens a one-time code (12 random characters, 10
minutes) and shows it with a QR code of `https://…/pair#code=…`; the code travels in the fragment, so it
never reaches a server log. The device that sends it gets a token of 32 random bytes (`cpd_…`, base64url),
shown once. The service stores only its SHA-256 (`devices`, schema v11): a high-entropy token needs no slow
hash, and a copy of the database cannot sign anyone in. Each device has a name, when it was paired and when
it was last seen (written at most once a minute). Revoking deletes the row, so the token fails at once, and
the device's open connections are closed (code 4003).

A device can do what the app can, except manage remote access: `remote_set`, `remote_pair`, `remote_revoke`
and `remote_tunnel` are refused on remote connections, so a stolen token cannot mint more tokens or protect
itself from revocation; remote clients never receive the open pairing code.

## 4. HTTPS through Tailscale or a Cloudflare quick tunnel, never installed by cockpit

Browsers allow the microphone only on HTTPS pages (and `localhost`), and Meta's webhook needs public HTTPS.
cockpit does not manage certificates. It offers two ways, both with the listener on 127.0.0.1:

- **Tailscale** (recommended): `tailscale serve --bg http://127.0.0.1:7421` publishes the listener inside
  the user's tailnet as `https://<machine>.<tailnet>.ts.net`, reachable only by the user's own devices.
  cockpit detects Tailscale and shows the command and the MagicDNS name; it does not run `serve` itself,
  because that changes Tailscale's configuration.
- **Cloudflare quick tunnel**: `cloudflared tunnel --url http://127.0.0.1:7421` gives a random public
  `trycloudflare.com` address while it runs, without an account. cockpit starts and stops it from the app
  and reads the address from its output. The address is public, which is why only pairing and the signed
  webhook answer without a token.

Neither program is ever downloaded or installed by cockpit; the page says how to get them.

## 5. The loopback listener refuses other websites

A WebSocket is not bound by the same-origin policy: any website open in the user's browser could open
`ws://127.0.0.1:7420`. The loopback listener now refuses an upgrade whose `Origin` is not the desktop app
(`tauri://localhost`, `http(s)://tauri.localhost`) or the dev server (`http://localhost:1420`,
`http://127.0.0.1:1420`). Programs send no `Origin` and are let in as before.

## Consequences

- Protocol v13: `remote_set`, `remote_pair`, `remote_revoke`, `remote_tunnel`, and `state.remote`; the
  calls (`call_*`, `call_event`) arrived in the same version.
- The PWA is served by the remote listener from `apps/desktop/dist`; it has to be built
  (`bun run --cwd apps/desktop build`). Without the build the listener serves only the WebSocket.
  Amended: the service builds it at start whenever `apps/desktop` or `packages` changed since the last
  build (`apps/service/src/web-app.ts`), since an update (ADR 0044) moves the code but not the ignored
  `dist`, and a phone would otherwise keep an app of an older protocol.
- The manifest is fetched with the device cookie (`crossorigin="use-credentials"`). Browsers that fetch it
  without credentials get 401: they still run the app, but may not offer to install it from the manifest
  (iOS uses the `apple-touch-icon` and meta tags instead).
- A quick tunnel's address changes every time it starts; devices paired through it must open the new one
  (their token stays valid; the cookie is per address, so pairing again is the simplest way).
- Binding to a LAN address or 0.0.0.0 exposes the pairing page to that network over plain HTTP; the token
  then travels unencrypted. The Remote access page says so and recommends the tunnels.
