# How does the board pane draw a circuit?

A circuit board in cockpit is a design of kind `board` (ADR 0027). It opens in the board pane
(`apps/desktop/src/PcbPanel.tsx`) instead of SolidCraft's editor. The same Designs page, revisions,
sharing and pane beside the chat apply to it.

## What a revision holds

A revision holds the board's source: plain JSON, not code (`BoardSource` in
`packages/protocol/src/boards.ts`).

```json
{ "version": 1, "board": { "width": "40mm", "height": "30mm" },
  "elements": [
    { "type": "resistor", "props": { "name": "R1", "resistance": "330", "footprint": "0603" } },
    { "type": "trace", "props": { "name": "T1", "from": ".R1 > .pin1", "to": "net.V5" } } ] }
```

Each element is one tscircuit element written as data:
- `type` is the element (`resistor`, `chip`, `trace`);
- `props` are its props.

A part's `name` is its reference. Pins are written the way tscircuit selects them: `.R1 > .pin1`,
`.U1 > .VIN`, or a net, `net.GND`.

## How it changes

Nobody writes the JSON directly. The pane and the agent both send a list of **board operations** with
`board_edit`:
- `add` an element;
- `set` props;
- `remove` an element;
- `connect` two pins, or a pin and a net;
- `move` a part on the board or in the schematic;
- change the `board` itself.

The service then does four things (`apps/service/src/boards.ts`):

1. **Apply.** It applies the operations to the latest revision (`applyOps` in `board-ops.ts`).
   - A part without a name gets the next free one (R3, C2).
   - Renaming a part rewrites the traces that point at it.
   - Removing a part removes its traces.
   - Anything that cannot apply refuses the whole list, saying which operation failed and why.
2. **Compile.** It compiles the result with tscircuit in a worker (`board-worker.ts`). tscircuit places the
   schematic, packs the parts that have no place of their own, routes the traces, and returns Circuit
   JSON: a flat list of everything on the board. Its errors and warnings become the board's problems,
   with the parts they name.
3. **Save.** It saves the source as the next revision. This happens only once the board compiles, so
   every revision opens.
4. **Answer.** It answers with the compiled view: the Circuit JSON, the schematic as SVG and the problems.

Edits to one board wait for each other, so two at once never lose one.

## How the pane draws it

`pcbView.ts` reads the Circuit JSON into a model. The model has:
- the board outline;
- each part with its value;
- each pad with its part, pin and net;
- each trace as segments on a layer, with its vias;
- silkscreen;
- the schematic's parts and pins.

Nets come from tscircuit's connectivity key: every pin connected to another shares one, and a named net
(`net.GND`) gives the key its name.

The pane has three tabs:
- **Board** (`BoardCanvas` in `PcbCanvas.tsx`):
  - drawn as SVG from that model, with y turned up as on a real board;
  - a drag on a part moves it, a click picks a part or a pin, a click on a trace lights its net;
  - the wheel zooms and a drag on empty space pans.
- **Schematic** (`SchematicCanvas`):
  - tscircuit's own SVG shown as an image;
  - boxes and pin dots laid over it at the places the SVG's `data-real-to-screen-transform` gives, so they
    can be picked and dragged too.
- **3D** (`Pcb3D.tsx`): the service turns the revision into binary glTF (`board_model`), and three.js
  shows it.

## Editing by hand

- **Moving.** Moving a part sends a `move`. tscircuit re-packs every part that has no place of its own, so
  the pane first pins all such parts where they are now; only the dragged part moves.
- **The inspector.** It edits any prop (a resistance, a footprint, a pin label), turns a part by 90°, puts
  it on the other side, or removes it.
- **Wiring.** In wiring mode, a click on two pins connects them; after one pin, a net name connects it to
  that net.
- **Adding parts.** The palette adds common parts (`BOARD_PARTS`), each one checked by a test to compile
  with its footprint.

## Watching the agent

The agent's steps are revisions like anyone's. When a newer revision arrives and it was the agent's, the
pane compares it with the board it showed (`changedBetween`):
- the parts that came or moved and the traces that came light up for a moment;
- the agent's cursor glides to the first of them;
- the Steps strip lists the agent's revisions by their step text.
