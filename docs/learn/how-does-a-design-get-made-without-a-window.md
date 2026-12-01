# How does a design get made without a window?

The agent can work on a design when no window shows it: a chat from Telegram, a bot at night, or the app
closed. It uses SolidCraft's command-line program instead of the pane.

**Getting the program.** `solidcraft-cli` (100 MB) is downloaded the first time it is needed, checked
against the release's published SHA-256 and unpacked into `solidcraft/cli-0.52.0` in the shared download cache (`~/.cache/vidar`)
(`prepareCli` in `apps/service/src/solidcraft.ts`). It is offered for 64-bit Windows only for now.

**Choosing where a call runs.** For every agent call, the service (`cadAccessFor` in `server.ts`) asks:

1. Does a window's pane hold the design? Then the call goes there (see "How does the agent draw in the CAD
   pane?").
2. Is a headless session already working on it? Then it goes on there.
3. Is a window of yours open? Then it waits up to 15 s for a pane to open on the design (one opens beside
   the conversation when that conversation is on screen).
4. Otherwise the call runs headless.

**A headless session.** `HeadlessCad` (`apps/service/src/cad-headless.ts`) starts
`solidcraft-cli mcp --headless --in design.json --allow-path <its folder>` for the design: SolidCraft's MCP
server, with no window, allowed to touch only its own working folder. Vidar speaks MCP to it over stdin
and stdout (`McpProcess`: JSON-RPC, one message per line; `initialize`, then `tools/call`). Each kind of
call becomes one of its tools: a command becomes `execute`, a batch `batch`, a picture `screenshot` (drawn
on the GPU), and `save` becomes `save` to `design.json` followed by `inspect_design`, after which the
service stores the file as the design's next revision. Before each call the session checks the design's
latest revision and opens it again if someone saved another one meanwhile. A session closes after ten
idle minutes, or as soon as a window's pane attaches the design, which then holds it.

**Files in and out.** Exporting (`design_export`, `cad_export`) opens the latest revision in the session
and runs its `export` tool to the session's folder, then the service copies the file where it was asked:
by default `Designs` in your home folder. Bringing a file in (`design_import`, `cad_import`) copies it into
a fresh folder, opens it with the `open` tool (STEP, IGES, STL, KiCad, SolidCraft), saves it as JSON and
stores that as the first revision of a new design.

SolidCraft refuses Windows' short 8.3 path names (`LONGNA~1`), so the folders it is given are always
resolved to their long names first.
