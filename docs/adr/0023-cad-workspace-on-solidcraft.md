# CAD workspace on SolidCraft

The owner wants a CAD workspace in cockpit: a pane beside the conversation where the agent draws a part and
every step can be watched as it happens, comments pinned to exact points of the model that the agent then
fixes, editing by hand, designs kept so the agent can recall a part later without anyone uploading it again,
and everything the CAD program can do.

SolidCraft (tangency-labs/solidcraft) is an open-source parametric CAD in Rust: sketches and constraints,
features on a timeline, parameters, assemblies, sheet metal, STEP/IGES/STL/3MF and more, and every
operation as a command that its UI, scripts, an MCP server and a browser API all share. Its code is MIT OR
Apache-2.0; its name, logo and icon art are under its own brand licence.

## 1. Embedded as SolidCraft's own web build, downloaded and checked

- **Not a dependency, not vendored, not a separate desktop app.** The service downloads the pinned
  release's web build (`solidcraft-web-<version>.zip`, 158 MB) the first time a design is opened, checks
  the archive against the release's published SHA-256 and every file its `build.json` lists, unpacks it
  into `solidcraft/web-<version>` in the computer's shared download cache (`~/.cache/vidar` or
  `VIDAR_CACHE_DIR`, shared by every service on the computer since ADR 0030 §4; it was `<data>/solidcraft`
  before) and serves it on the loopback listener under `/cad/app/<version>/`
  (`apps/service/src/solidcraft.ts`). Nothing of it is in the repository. The version is a constant;
  updating it is a deliberate change with new checksums.
- **`?embed=editor`.** The web build runs as an editing embed: the full editor (ribbon, browser,
  timeline, properties) without its application bar, keeping nothing in browser storage.
- **A host page bridges it.** A page that frames the editor from the same origin reaches its
  `window.solidcraft` API (`request`, `execute`, `commands`). The service's own host page, `/cad/host`
  (`cad-host.ts`), does that and relays calls to and from the app with `postMessage`, hearing only the
  app's own origins. The desktop pane frames `/cad/host` (`CadPanel.tsx`, `cadBridge.ts`); the desktop
  CSP already allows frames from the service.
- **Locked down.** The editor's files get `connect-src 'self'` (it reaches nothing outside the service),
  `frame-ancestors` naming the app's origins, and its offline service worker is not served. The WebSocket
  still refuses the editor's origin, so the editor cannot talk to the service.

## 2. The live session is the pane

A design's live session is the SolidCraft editor in the pane that shows it. The pane loads the design's
latest revision, saves each hand edit back a moment after the design stops changing, and runs the agent's
calls (`cad_call`, answered with `cad_result`, `apps/service/src/cad-relay.ts`). So hand edits, the agent's
steps and undo share one session, and SolidCraft's agent cursor glides to each command the agent runs. The
pane attaches the design (`cad_attach`) once it has loaded it; the window that attached last gets the calls.
A pane opens beside a conversation by itself when its agent starts on a design (a `design` RunEvent).

## 3. One driver at a time, and work without a window

When no window holds a design, the agent's calls go to a headless SolidCraft on the service:
`solidcraft-cli mcp --headless`, one process per design, spoken to over stdio with MCP
(`cad-headless.ts`). It starts from the latest revision and saves each change back, as the pane does. The
command-line program (100 MB) is downloaded and checked the same way, the first time it is needed (64-bit
Windows only for now). With a window open but no pane on the design, the agent waits 15 s for one to open
before working headless. A pane that attaches ends the headless session; the database is the source of
truth in between. The same program exports designs (STEP, IGES, STL, 3MF, OBJ, GLB) and brings files in
(STEP, IGES, STL, KiCad boards, SolidCraft designs) as new designs.

## 4. Designs, revisions and comments are cockpit's

- `designs`, `design_revisions` (SolidCraft's design JSON per revision, with who made it, a summary and
  what it measures), `design_comments`, and the `design_search` FTS5 index (migrations 33–35,
  `apps/service/src/designs.ts`).
- Hand edits close together fold into one revision; each agent step stays its own, so any of them can be
  gone back to. Saves are checked against the revision they started from.
- **Private by default** (the owner's decision): a design is its maker's and their agents' alone, not even
  the computer owner's, until its maker shares it with the team; members may then edit it, viewers look.
- **Comments** are anchored to the point a click picked (`ui.pick`: body, face, point, normal) and drawn as
  pins where `ui.at` puts that point on screen. A fix request sends the open comments to the design's chat
  (made and bound when there is none); the agent resolves them with `cad_comments`.

## 5. Recall

Each save keeps what the revision measures (`DesignFacts`: parameters, each body's size, volume, area and
mass, the features). A design card (name, description, facts, open comments) is indexed for search; `/recall`,
the agent's `memory` recall and `cad_design list` with a query find designs the asker may open, with word
starts so Turkish and English endings match.

## 6. The agent's tools follow SolidCraft's MCP tools

`cad_design`, `cad_find_commands`, `cad_execute`, `cad_batch`, `cad_screenshot` (the picture goes to the
model as an image), `cad_comments`, `cad_export`, `cad_import`, `cad_guide` (`packages/harness/src/cad.ts`).
`cad_execute` and `cad_batch` accept SolidCraft's MCP step names (`measure`, `inspect_design`,
`set_parameter`…), so SolidCraft's own modeling guides, kept unchanged in `cad-guides/`, apply as written.

## Alternatives not taken

- **Driving SolidCraft's desktop app** through its control channel: a second window outside cockpit, and
  nothing to show on a phone later.
- **Our own viewer over a headless session:** every editing tool SolidCraft has would have to be rebuilt.
- **Vendoring the build:** 433 MB in the repository, and its brand material distributed with cockpit.

## Consequences

- The first design downloads 158 MB (and the first export or windowless step 100 MB more).
- The editor needs WebGPU (WebView2 has it); a pane that is re-laid-out (its tab or split changes) reloads the
  editor, which reloads the latest revision in a few seconds.
- The phone app does not show the CAD pane; designs, their cards and comments are reachable there through
  the agent.
- SolidCraft is referred to by name; cockpit's feature is called the CAD pane and Designs, not SolidCraft.
