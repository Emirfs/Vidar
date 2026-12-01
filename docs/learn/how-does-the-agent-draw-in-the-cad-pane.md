# How does the agent draw in the CAD pane?

cockpit's agent gets CAD tools (`packages/harness/src/cad.ts`) in every chat and run: `cad_design`,
`cad_find_commands`, `cad_execute`, `cad_batch`, `cad_screenshot`, `cad_comments`, `cad_export`,
`cad_import` and `cad_guide`. Their names follow SolidCraft's own MCP tools, so SolidCraft's modeling
guides (kept unchanged in `cad-guides/`, read with `cad_guide`) apply as written: where a guide says
`measure {}`, the agent calls `cad_execute` with the command `measure`.

**Where a call goes.** A tool never draws by itself. It hands the call to the service (`CadAccess`), which
sends it to the window whose CAD pane holds the design:

1. `cad_design new` makes the design and emits a `design` event in the conversation. The conversation's
   own pane shows the CAD pane beside its thread (`ChatDrawing` in `CadPanel.tsx`): the design the agent
   touched last, taking about two thirds of the width. It is part of the conversation, so it is there
   again whenever the conversation is opened; the divider resizes it, Enlarge leaves the thread a narrow
   column, Hide folds it away and the Design pane button on the thread brings it back. Each conversation
   remembers this in the browser. A new `design` event opens it again.
2. The pane loads the design and tells the service it holds it (`cad_attach`). `CadRelay`
   (`apps/service/src/cad-relay.ts`) remembers which window attached last.
3. `cad_execute solid.box {…}` becomes a `cad_call` message to that window. The pane runs it through the
   bridge (`execute` in SolidCraft's API) and answers with `cad_result`. The relay hands the answer back
   to the tool, which gives it to the model.
4. After a change the tool sends one more call, `save`, with the step's short text. The pane exports the
   design and saves it as a revision by the agent, named by that step. Each agent step is its own
   revision, so any of them can be gone back to.

**Watching it.** When the pane attaches it turns on SolidCraft's agent cursor (`ui.agent_cursor`): before
each command runs, a pointer labelled with the command's name glides to its toolbar button. The pane's
Steps strip lists every call as it arrives (the agent's step text, the command, then done or the error).
Calls and hand edits take turns (`exclusive`), and a hand edit not saved yet is saved as the user's before
the agent works on top of it.

**Seeing it.** `cad_screenshot` turns the camera if asked (`ui.view`), and the host page copies the
editor's canvas into a PNG. The tool returns it as an image next to its text (`ToolOutcome.images`), and
the harness puts both in the tool result the model reads.

**No pane.** If no window holds the design, the service waits up to 15 s for one to open (when a window is
open at all) and otherwise runs the call in a headless SolidCraft (see "How does a design get made without
a window?").
