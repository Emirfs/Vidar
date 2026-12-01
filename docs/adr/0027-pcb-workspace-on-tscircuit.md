# Circuit boards on tscircuit

The owner wants for electronics what the CAD workspace (ADR 0023) gives 3D parts:
- a pane beside the conversation where the agent draws the schematic and the board step by step;
- comments pinned to a pad, a net, a part or a trace, which become fix requests;
- editing by hand;
- boards kept so the agent can recall them later.

On top of that it should have:
- simulation (DC, AC, transient) with voltage and current probes and how current flows along the traces;
- DRC and ERC;
- footprints and real part models;
- parts without a model made in the CAD workspace;
- Gerber, BOM, pick-and-place and KiCad files.

## 1. tscircuit as the model, compiled on the service

tscircuit (github.com/tscircuit, MIT; its footprinter and SVG renderer ISC) turns a tree of React-like
elements (`<board>`, `<resistor>`, `<trace>`) into Circuit JSON:
- the schematic, placed;
- the board, with parts packed and traces routed by its autorouter;
- 3D bodies for common packages.

Its converters write Gerber, BOM, pick-and-place, KiCad and STEP, and feed SPICE.

How cockpit uses it:
- **Pinned.** Its packages are pinned to exact versions in `apps/service/package.json`. tscircuit is
  still 0.0.x and releases daily, so updating it is a deliberate change.
- **In a worker.** The service compiles boards in a worker (`board-worker.ts`). A large board that takes
  seconds to place and route never holds up the service, and a compile that hangs is ended after
  `COMPILE_TIMEOUT_MS`.
- **Loaded by name.** tscircuit is loaded by name at run time, so the service's type check does not carry
  its 300 000-line declarations.
- **A zod patch.** tscircuit is written against zod 3, so the service declares zod 3 for it; the protocol
  keeps zod 4. One package, `circuit-json`, imports zod without declaring it and would get zod 4. The
  patch in `patches/` makes it import `zod/v3`, which both versions ship.

## 2. A board is data, changed by operations

**The source.** A board's revision holds its source, never code:
- the board's own props;
- a list of tscircuit elements as JSON (`BoardSource`, `packages/protocol/src/boards.ts`).

The agent does not write TSX, so nothing the agent writes is ever run.

**Operations are the only change** (`BoardOp`: add, set, remove, connect, move, board):
- **Applied on the service.** `board-ops.ts` applies them to the latest revision, whether they come from
  a hand edit in the pane or a step of the agent.
- **Refused when they cannot apply.** Examples are a part that is not there, or a connection that already
  exists. A list that fails anywhere is refused whole.
- **Refused when they do not compile.** So every revision opens.

**References.** Parts are named by their reference (R1, U2), which the next free number gives when none
is given. Renaming a part takes its connections along; removing one takes its traces.

## 3. Boards are designs

A board is a design of kind `board` (migration 38 adds `designs.kind`). So everything ADR 0023 built for
designs applies as it is:
- sharing (private by default);
- revisions, with quick hand edits folded and every agent step its own;
- going back to a revision;
- comments and fix requests;
- the design card and recall;
- the Designs page;
- the pane beside a conversation.

The CAD tools, the SolidCraft relay and the export refuse a board.

## 4. The pane shows; the service is the live session

- **No live session in the pane.** Unlike the CAD pane, the board pane holds no session of its own. The
  service is the source of truth: it compiles each revision (`board_view`, kept in memory) and answers
  edits with the new view.
- **Hand edits are operations.** Moving a part by hand pins every part that tscircuit placed by itself
  where it is, so only that part moves.
- **No headless mode needed.** The agent needs no window and no headless program; its steps are revisions
  like anyone's.
- **The agent's steps on screen.** The pane lights what an agent revision changed and moves the agent's
  cursor there.

The pane draws three views:
- **The board** (`PcbCanvas.tsx`): drawn from the Circuit JSON (`pcbView.ts`), so parts, pads, pins, nets
  and traces can be picked and dragged.
- **The schematic:** tscircuit's own SVG, shown as an image with what can be picked laid over it using the
  SVG's own transform.
- **The 3D view:** binary glTF made on the service, shown with three.js (`Pcb3D.tsx`), which is loaded
  only when the 3D tab opens.

## Alternatives not taken

- **KiCad as the engine.** Its board editor does not run in a browser, its command-line program ships only
  in the full 1 GB installer, and KiCanvas only views files. KiCad stays optional: a final check and
  exports when it is installed.
- **tscircuit's own viewers and editor** (`@tscircuit/pcb-viewer`, `3d-viewer`, `runframe`):
  - The 3D viewer needs the whole tscircuit core in the app.
  - The viewers own their canvas, so pins, comments and the current-flow view would have to work around
    them.
  - runframe runs code the agent writes.
- **The agent writing tscircuit TSX.** It is the format tscircuit is made for, but it would mean running
  model-written code. The JSON tree says the same with nothing to run.
- **Falstad's circuit simulator** for the current flow: it is GPL-2.0, and it simulates its own circuit
  rather than the board. The flow is drawn from cockpit's own simulation results instead.

## Consequences

- **Dependencies.** The service carries about 70 packages of tscircuit (some hundred MB in `node_modules`).
- **The zod patch.** It must be redone when `circuit-json` changes version.
- **Layout.** Placement and routing are tscircuit's; a board that does not route says so as problems
  rather than failing.
- **Not on the phone.** The phone app does not show the board pane. Boards, their cards and comments are
  reachable there through the agent.
