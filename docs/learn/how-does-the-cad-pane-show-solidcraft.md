# How does the CAD pane show SolidCraft?

SolidCraft is an open-source CAD program written in Rust. Besides its desktop app it ships a web build: the
whole program compiled to WebAssembly, drawn with WebGPU in a browser tab. Vidar's CAD pane shows that
web build.

**Getting it.** The build is 158 MB, so it is not in the repository. The first time a design is opened,
the pane offers to download it. The service fetches the zip of the pinned release from GitHub
(`SolidCraft` in `apps/service/src/solidcraft.ts`), and checks it twice before using it: the zip must have
the SHA-256 written in the code, which is the one the release publishes, and every file the build lists in
its `build.json` must match its own SHA-256. Only then is it unpacked into `solidcraft/web-0.52.0` in the
computer's shared download cache (`cacheDir` in `paths.ts`: `~/.cache/vidar`, or `VIDAR_CACHE_DIR`) and
marked as verified. The cache is shared by every service on the computer, whatever its data folder, so the
editor is downloaded once per computer, not once per data folder or test service. `state.cad` tells every window how far the download is.

**Serving it.** The loopback listener answers `/cad/app/0.52.0/…` with the build's files. Their security
policy lets the editor load only from the service itself (`connect-src 'self'`), so it cannot send anything
elsewhere, and its offline service worker is not served.

**Reaching inside it.** Opened as `index.html?embed=editor`, the build shows the editor without its own
app bar, and puts a small API on its window: `window.solidcraft.request(method, params)`,
`execute(command, params)`, `commands()`. A page can only use that API when it is on the same origin as the
editor. The Vidar app is not (it is `tauri://localhost` or `localhost:1420`), so the service serves one
more page, `/cad/host` (`cad-host.ts`). It frames the editor and passes messages between it and the app:

1. The pane (`CadPanel.tsx`) frames `/cad/host`. Its `CadBridge` (`cadBridge.ts`) posts
   `{vidarCad: 1, id, op: "request", method, params}` to the frame.
2. The host page checks that the message came from its parent and from one of the app's own origins, calls
   `window.solidcraft`, and posts back `{id, ok, result}` or `{id, ok: false, error}`.
3. The host also announces `ready` once the editor's API exists, which takes a few seconds while the
   WebAssembly compiles.

**The design in it.** Once ready, the pane asks the service for the design's latest revision
(`design_read`) and puts its JSON into the editor with `document.import`. Every 0.7 s it asks
`document.revision`; when that changes and then stays still for 1.2 s, it takes the design out with
`document.export` and saves it as the next revision (`design_save` with the revision it started from).
If the design moved on elsewhere in between, nothing is written and the pane offers to load the newer one.
Quick hand edits by the same person fold into one revision, so the History list reads in steps.
