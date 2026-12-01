# How does the preview pane reach inside a page?

The preview pane shows the interface you are working on (a dev server such as `localhost:5173`, or any
address) beside a chat or run. You use the page there as in a browser, press Pick, click an element, write
what should change, and the note stays pinned to that element. Send to the agent turns the pins into one
message in the conversation. The header's window button opens and hides the pane (`PreviewButton` in
`apps/desktop/src/PreviewPane.tsx`).

The hard part is that the page belongs to another origin. A frame from `localhost:5173` inside cockpit is
off limits to cockpit's own scripts: the browser will not let the app read its elements, draw on it or
listen to its clicks. Many dev servers also send `X-Frame-Options` or a content security policy that stops
the page being framed at all.

So the page does not come straight from the dev server. The app asks the service with `preview_open`, and
the service starts a **preview proxy** for that origin (`UiPreviews` in `apps/service/src/ui-preview.ts`):
a small server on `127.0.0.1` and a free port, one per previewed origin. The pane loads the same path from
the proxy. The proxy forwards every request to the dev server and hands back the answer, with a few
changes:

- HTML pages get `<script src="/__cockpit/bridge.js">` at the top of `<head>`, so the **bridge** runs
  inside the page before the page's own scripts.
- The dev server's `X-Frame-Options` and content security policy are dropped; `frame-ancestors` names
  cockpit's own origins instead, so only cockpit can frame the page.
- Redirects to the dev server point back at the proxy, and cookies lose `Domain` and `Secure`, because the
  proxy speaks plain HTTP on loopback.
- WebSocket upgrades are passed through with their sub-protocol, so hot reload keeps working: save a file
  and the page in the pane updates.

A path prefix on the service's own port would have been simpler, but dev servers ask for absolute paths
like `/@vite/client`, which a prefix breaks. A port of its own per origin keeps every path as it was.

The bridge (`apps/service/src/ui-bridge.ts`) is same-origin with the page, so it can do what the app
cannot. It talks to the pane only with `postMessage`, and it listens only to cockpit's own origins and only
to the window that framed it. It:

- tells the pane where the page is on every load and every in-page navigation (`pushState`, back,
  `#hash`), so the address bar follows the page;
- in Pick, outlines the element under the mouse, swallows the click, and sends back what identifies the
  element: a selector (an id or `data-testid` when there is a stable one), its tag, text, box, a few
  styles, and in development builds of React, Vue or Svelte the component and its file;
- draws the pins in a shadow root the page's styles cannot touch, finding each element again by its
  selector as the page scrolls and changes;
- runs Back, Forward, Reload and "go to this page" for the pane.

Pins are kept by the service, numbered per conversation (`apps/service/src/ui-pins.ts`). Send to the agent
writes each open pin's note with its element's selector, text, component and box (`fixMessage`), so the
agent can find the code behind it in the conversation's folder; when it has changed it, the agent resolves
the pin with `ui_pins` and a line saying what it did, and the pane shows the pin as done.

## Can I show the change instead of describing it?

Yes: after a pick, "Try a change here" lists the element's text, colours, font size and weight, spaces,
corner radius and size, filled with what it has now. Whatever you type there is applied to the element in
the page at once (the bridge sets an inline style), so you see the result before you pin it; Cancel puts it
back. The pin keeps the exact values you tried, and the message to the agent asks for them ("padding 8px
14px → 10px 22px"). In the desktop app the pin also keeps a picture of the element as it was, and when the
agent marks it done the service pictures it again, so the list shows before and after side by side.

## How does the agent use the same page?

cockpit's agent has `ui_*` tools (`packages/harness/src/ui.ts`). `ui_open` first emits a `preview` event,
which opens the pane beside the conversation, and the pane tells the service it holds this conversation's
preview (`ui_attach`). From then on every tool call travels as a `ui_call` from the service to that window
(`UiRelay` in `apps/service/src/ui-relay.ts`), and the window answers with `ui_result`.

The pane does page changes itself (open an address, go back, reload) and waits until the bridge in the new
page says where it is. Everything else it hands to the bridge with `postMessage`:

- `ui_snapshot` walks the page and writes an outline: headings, text, and each element you can use as a
  line like `[e6] button "Save"`, `[e4] textbox "Name" value="Ada"`. The refs (`e6`) point at those
  elements until the next outline.
- `ui_click`, `ui_type`, `ui_press` and `ui_scroll` find the element (by ref, selector or visible text),
  scroll it into view, move the agent's cursor there with the step's label, and then fire the same events a
  person's mouse or keyboard would. Typing sets the value through the input's own setter and fires `input`
  events letter by letter, so frameworks such as React see it and you see it typed.
- After each action the tool reads the outline again, with any console errors the page logged since the
  last step, so the model sees what its click did.

If the page loads anew in the middle (a link, a form), a step that only reads is sent again to the new
page; a click or a key is not repeated, since it may already have happened. With the same conversation
open in two windows, the window you turn to takes the calls, so the agent works where you are watching.

## And when no window is open?

Then there is no pane to send the calls to. The service starts a headless Edge (or Chrome) of its own and
drives it over the DevTools protocol, the same protocol browser automation tools use
(`apps/service/src/ui-headless.ts`). Each conversation gets a tab, and the tab loads the page through the
same preview proxy, so the same bridge runs in it. Nobody frames that page, so the service sets
`window.__cockpitHeadless` before every document; the bridge then stays on, skips its cursor's glide, and
offers `window.__cockpitUiStep`, which the service calls with `Runtime.evaluate`. When you open the
conversation later, its pane takes over and the headless tab closes.

## How does the agent see the page?

`ui_screenshot` sends the model a picture. In the desktop app the pane asks the shell for a picture of its
own window (`capture_view` in `apps/desktop/src-tauri/src/lib.rs`, WebView2's `CapturePreview`) and cuts
out the frame (`captureBox` in `desktop.ts`), so the model sees exactly what you see, typed text and open
menus included. In a browser the app cannot picture itself, so the service loads the same address at the
same size in a headless tab and pictures that, and tells the model it is a copy. A headless page is
pictured in its own tab.

## Where does the page come from?

- **A dev server cockpit starts.** With nothing open, the pane lists the conversation folder's
  `package.json` scripts. Starting one runs it with the folder's package manager
  (`apps/service/src/dev-servers.ts`), reads the address it prints, and the pane opens it by itself. The
  bar above the page shows the server, its output, and Stop. The agent does the same with `ui_dev_server`.
- **An artifact.** The Pin button on an HTML or SVG artifact shows it in the pane. Artifacts never go
  through the proxy: the service serves the page as always, sandboxed, and only adds the bridge to it. A
  sandboxed page has no origin of its own ("null"), so the pane recognises its messages by the frame they
  come from. Pins on it belong to the artifact, and when the agent makes its next version, the pane shows
  the new one.
- **cockpit itself.** Its dev web app (`localhost:1420`) opens like any dev server. The service lets that one
  proxy connect to its WebSocket, because what it serves is the app itself.

## And on the phone?

The phone cannot reach the proxy, which listens on the computer only. So on a phone the pane is a live view
(`LivePane`): the page runs in the service's headless browser and the phone gets a picture of it every two
seconds. A tap becomes a click at that point, the text bar types into the focused field, and in Pin mode a
tap asks the bridge which element is there and pins a note to it. It is the same tab the agent works in when
no computer window holds the page, so you can watch the agent from the phone too.

## What this costs

The page runs on the proxy's origin, not its own. Calls it makes to another origin with an
absolute address (an API on a second port) go there directly and may meet that server's CORS rules. The
proxy listens on loopback only, so the pane works in the app on this computer for now, and only the
computer's owner may open it, since it reaches whatever the computer can.
