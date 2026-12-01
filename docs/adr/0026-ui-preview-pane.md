# UI preview pane

The owner wants to design user interfaces inside cockpit: the interface being worked on opens in a pane
beside the conversation, the owner picks the places that should change and asks for them there, uses the
interface fully from inside the pane, and watches the agent while it works on it. "Any interface I work on"
means anything served as a web page: a project's dev server, any address, the agent's HTML artifacts and
cockpit's own UI. Native windows are not covered.

This follows the CAD pane (ADR 0023): the pane is the live session, pins carry the requests, and the agent
works without a window when none is open.

## 1. The page is served through a preview proxy that adds a bridge

- **One loopback port per previewed origin.** `preview_open { url }` starts (or reuses) a proxy for the
  address's origin on `127.0.0.1:<free port>` and answers with the same path on the proxy
  (`apps/service/src/ui-preview.ts`). Everything is forwarded as it is: requests, redirects (their
  `Location` pointed back at the proxy), and WebSocket upgrades with their sub-protocol, so a dev server's
  hot reload keeps working. A path prefix on the service's own port was not taken: dev servers use
  absolute paths (`/@vite/client`, `/_next/…`) that a prefix breaks.
- **The bridge.** HTML responses get `<script src="/__cockpit/bridge.js">` at the top of `<head>`; the
  bridge runs inside the page, same-origin with it, and talks to the pane with `postMessage`. It hears only
  the app's own origins and answers only the window that framed it. It picks elements, draws pins, and (from
  phase 2) runs the agent's steps with a visible cursor.
- **Framing.** The upstream `Content-Security-Policy` and `X-Frame-Options` are dropped (they would stop the
  frame and the bridge) and replaced by `frame-ancestors` naming the app's origins. `Set-Cookie` loses
  `Domain` and `Secure`, since the proxy speaks plain HTTP on loopback. The desktop CSP allows frames from
  `http://127.0.0.1:*`.
- **Loopback only, the owner's.** The proxy listens on loopback, so a paired phone cannot reach it yet; the
  request is the computer owner's, since a preview reads anything the service's computer can reach.
- **Known limit.** The page's origin becomes the proxy's. Calls the page makes to other origins with
  absolute addresses (an API on another port) go there directly and may meet that server's CORS rules.

## 2. Pins, then Send to the agent

The owner turns on Pick, clicks an element and writes what should change. The pin stays on the page,
follows the element (found again by its selector) and can be edited or removed. Send to the agent sends
every open pin to the conversation as one message: the page address and, per pin, its number, the note,
the element's selector, tag, text, size, styles and (in development builds) component and file.

Pins are the service's (`ui_pins`, migration 37, `apps/service/src/ui-pins.ts`), numbered per conversation
and deleted with it: `open` until sent, `sent` until the agent resolves them with `ui_pins resolve` and a
line saying what it did. Every change goes to the owner's windows as a `ui_pins` frame.

## 3. The pane is the live session the agent uses

As a design's CAD pane is (ADR 0023), the pane that shows a conversation's preview is where its agent works.
The pane attaches the conversation (`ui_attach`); the agent's `ui_*` tools (`packages/harness/src/ui.ts`)
send `ui_call`s through `UiRelay` (`apps/service/src/ui-relay.ts`) to the window that attached last and
wait for its `ui_result`. A `preview` RunEvent opens the pane beside the conversation by itself, and the
tool waits 15 s for it to attach. The window the user turns to (focus, visibility) attaches again, so with
the same conversation in two windows the agent works where it is watched.

The pane moves between pages itself (open, navigate, back, forward, reload) and answers with where the page
ended up. Everything else runs in the bridge: an outline of the page with refs for the elements one can
use, click, hover, type (also choosing an option), keys, scrolling, reading text, the console, and waiting
for text or an element. Each step that touches an element first moves the agent's cursor there, with the
step's label beside it, and the pane shows the step at its foot. Clicks, typing and keys are the `write`
tier; looking and moving between pages are `read`. A step that waits on a page that loads anew is sent
again when it only reads, and ends with a note otherwise.

## 4. Without a window, and pictures for the model

- **A headless Edge takes the calls no pane can.** When no pane holds a conversation's preview and no
  window opens one within 15 s (or none is open at all), the calls run in a headless Edge or Chrome on the
  service (`HeadlessPreviews`, `apps/service/src/ui-headless.ts`), driven over the DevTools protocol with
  one tab per conversation. Pages load through the same preview proxy, so the same bridge runs in them; a
  script set before every document (`window.__cockpitHeadless`) keeps it on in a page nobody frames, and
  the service calls `window.__cockpitUiStep` with `Runtime.evaluate`. A conversation worked on headless
  goes on there until a pane attaches, which closes its tab. Tabs close after 15 idle minutes and the
  browser with its last tab. Its profile is its own (`<data>/preview-browser/<pid>`), never the user's, and
  a folder per service process, so a browser left behind by a service that ended badly never blocks the
  next. No browser found: the agent is told to ask for a window (or `COCKPIT_BROWSER`).
- **Screenshots show what the user sees.** `ui_screenshot` gives the model a PNG. In the desktop app the
  pane asks the shell for a picture of its own web view (`capture_view` in `lib.rs`, WebView2's
  `CapturePreview`) and crops it to the frame, so typed text, open menus and the agent's cursor are in it.
  Where the shell cannot (the dev web app, other systems), the pane answers `fallback` and the service
  loads the same address at the frame's size in a headless tab of its own, saying so to the model. A
  headless conversation is pictured in its own tab.
- Not taken: rasterising the page inside the frame (html2canvas and the like) misses canvases, cross-origin
  images and much of CSS; streaming the headless page into the pane was not needed while the pane is the
  live session.

## 5. Dev servers, artifacts, cockpit itself and the phone

- **Dev servers.** The service runs a project's `package.json` script in the conversation's folder with the
  folder's package manager (by its lock file), one per folder and script, kept while the service runs
  (`DevServers`, `apps/service/src/dev-servers.ts`). It reads the address the server prints
  (`Local: http://localhost:5173/`), keeps the last 500 output lines, and stops the whole process tree
  (the tree first: killing the shell before `taskkill` walks it leaves the server running alone). The pane
  offers the folder's scripts when nothing is open and opens the page once its server says where it is;
  a bar above the page shows the server with Output, Stop and Start again. The agent's `ui_dev_server`
  lists, starts (waiting up to a minute for the address), reads and stops them; starting one is `exec`.
- **HTML artifacts keep their sandbox.** An artifact's page is never proxied: the service serves it as
  always (`/artifacts/<token>`, its own sandboxing policy) with the bridge inline when asked
  (`?bridge=1`), since that policy allows inline scripts and nothing from `'self'`. The bridge speaks from
  an opaque origin, so the pane knows it by its window and writes to it with `*`; the frame keeps the
  `sandbox` attribute. Pins on it belong to `artifact:<id>`, whatever version shows, and Send to the agent
  asks for the artifact's next version. A new version opens in the pane by itself.
- **cockpit's own UI.** Its dev server (`dev:web`, `localhost:1420`) can be previewed like any other; the
  WebSocket accepts the proxy of an upstream that is one of the app's own origins, since what it serves is
  the app itself. Any other proxy stays refused.
- **The phone sees a live view.** The proxy listens on this computer only, so a window served by the remote
  listener shows the conversation's page as it runs in the headless browser: a JPEG picture every two
  seconds, a tap sent as a click at that point (`Input.dispatchMouseEvent`), text and keys through a bar
  (`Input.insertText`, `dispatchKeyEvent`), and in Pin mode the tapped element described by the bridge
  (`preview_live`, `preview_input`, `preview_describe`). It is the same tab the agent uses while no pane
  holds the page, so the agent's work shows there too. Input is queued, never dropped; the next picture
  waits until nothing else does.

## 6. Beyond the phases: Tweak, and pictures before and after

- **Tweak.** A picked element's draft pin offers its text (when it holds only text), colours, font size and
  weight, inner and outer space, corner radius, gap, width and height, filled with its own computed values.
  Each change is applied to the element in the page as it is typed (inline style, the bridge's `tweak` and
  `untweak`), so the owner sees it before pinning; Cancel puts the element back. The pin keeps the exact
  values as `tweaks` (`from` → `to`), and the message to the agent names them as wanted values.
- **Before and after.** In the desktop app the pane pictures the element right after a pick (the window's
  own capture, cropped, a small JPEG), and the pin keeps it as `before`. When the agent resolves a pin, the
  service pictures the same element wherever the page is open (the pane, or the headless tab), once the dev
  server has had a moment to reload, and keeps it as `after` when the page is the pin's. The pin list shows
  both. Never in the way: a pin is resolved whether or not a picture comes.

## 7. Beyond the phases: widths, and recorded flows

- **Widths.** Besides the pane's own width, a tablet's and a phone's, the pane offers a desktop's (1280 px).
  A page wider than the pane is laid out at its width and drawn scaled down to fit (a CSS transform on the
  frame, its room shrunk with negative margins), so a desktop layout is seen whole in a narrow pane; element
  pictures account for the scale.
- **The agent tries widths** with `ui_responsive`: for each width (375, 768 and 1280 px unless it names
  others) the pane takes that width for a while (`viewport` call; the headless browser emulates it, a
  phone's width as a phone with its meta viewport), the bridge measures the page (`layout`: whether it
  scrolls sideways and the outermost elements that cause it, text its box cuts, controls under 24 px), and
  a picture is taken; then the width goes back, even after a failure. The measures come as text, so the
  model does not have to find a 4 px overflow in a picture.
- **Recorded flows.** A flow is the way from a page to a state of it (a dialog open, a form filled), kept
  per conversation in the service (table `ui_flows`, unique by name). The owner records one with Record in
  the pane's Flows list: while it is on, the bridge reports each trusted click, each field's final text
  (`change`, or Enter in a text field) and Escape as a step, with the element's selector and its visible
  name; script events (the agent's, a flow's) are not trusted and are never recorded, and password fields
  are left out. The agent saves its own steps since its last `ui_open` with `ui_flows save` (the bridge
  answers every action with the element's selector, so refs become stable selectors).
- **Playing a flow** is the service's (`runFlow` in `ui-flows.ts`), for the owner (`ui_flow_run`) and the
  agent (`ui_flows run`) alike, through the same calls as the agent's steps, so it plays in the pane with
  the cursor (labelled as a flow) or in the headless tab: the start loaded anew, then each step, waiting up
  to 5 s for its element; a step whose selector no longer matches is tried again by its visible text or
  field label, so a flow outlives a renamed class. A failing step ends the play with its number and why.

## 8. Phases

1. Proxy and bridge, the pane beside the conversation (address bar, back, forward, reload, desktop/tablet/
   phone widths, open in the browser), Pick, pins and Fix.
2. The agent's `ui_*` tools (open, snapshot, click, type, key, scroll, navigate, read the console, pins),
   the pane opened by an event the way a design opens, the agent's cursor in the page; pins kept by the
   service.
3. Working without a window: a headless Edge over the DevTools protocol takes the calls when no pane holds
   the preview, as `solidcraft-cli` does for designs; screenshots for the model (the pane's own picture in
   the desktop app, Edge's elsewhere).
4. Starting a project's dev server from cockpit, the same pins on HTML artifacts and on cockpit's own UI,
   and the pane on the phone through the remote listener.

## Alternatives not taken

- **A Tauri child webview** with an initialization script: no origin change, but desktop only, native code
  per platform, and nothing for the phone or the dev web app.
- **Only a headless browser, streamed into the pane:** exact screenshots, but every click and key of the
  owner's would travel through the service and lag; kept for work without a window (phase 3).
- **A browser extension:** the app cannot rely on one being installed, and it would not live in the pane.
