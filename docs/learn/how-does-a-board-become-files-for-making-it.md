# How does a board become files for making it?

A board house wants Gerber files, an assembler wants a bill of materials and a pick-and-place list, KiCad
wants its own project, and a mechanical CAD program wants STEP. All of them are written from the board's
compiled Circuit JSON (`apps/service/src/board-files.ts`), in the same worker that compiles the board.

## What each format is

| Format | File | How it is made |
| --- | --- | --- |
| `gerber` | `<name>-gerber.zip` | tscircuit's `circuit-json-to-gerber` writes one Gerber file per layer (copper, mask, paste, silkscreen, outline) and the Excellon drill files; `fflate` puts them in one zip, the way JLCPCB and other board houses take them. |
| `bom` | `<name>-bom.csv` | The bill of materials in JLCPCB's columns: Comment, Designator, Footprint, Manufacturer Part, LCSC Part #, Quantity. Identical parts share a line: "R1,R2". A part from the parts library brings its part number and its LCSC number. |
| `pnp` | `<name>-cpl.csv` | The pick-and-place list (CPL): each part's centre in millimetres, its side and its turn. |
| `kicad` | `.kicad_pcb`, `.kicad_sch`, `.kicad_pro` | tscircuit's `circuit-json-to-kicad`: a KiCad project that opens in KiCad. |
| `step` | `<name>.step` | The assembled board with its parts' bodies (`circuit-json-to-step`), for a fit check in the CAD workspace or any mechanical CAD. |
| `glb` | `<name>.glb` | The same 3D scene the board pane shows. |

## Where the files go

`board_export` writes them on the service's computer: in `Boards/<name>` in the home folder, or the
folder asked for. The pane's Export menu shows where. Only the computer owner may export, as for CAD
designs. The agent's `pcb_files export` does the same; a folder it names goes through the same write
check as its other writes.

## KiCad as the last word

Vidar runs its own checks on every compile (DRC and ERC, see "How does a board get simulated?").
When KiCad is installed, "Check with KiCad" (`board_kicad_check`, the agent's `pcb_files kicad_check`)
goes further:
1. it exports the KiCad project into a temporary folder;
2. it runs KiCad's own command-line program (`kicad-cli pcb drc`, `kicad-cli sch erc`, with JSON
   reports);
3. it reads the reports into the board's problems, marked "KiCad DRC" or "KiCad ERC" (`kicadIssues`).

`findKicadCli` looks for the program in three places, in order:
- `VIDAR_KICAD_CLI`;
- the PATH;
- `Program Files\KiCad\<version>\bin`.

Without KiCad, the button says it is not installed. Everything else works as before.

## KiCad's boards coming in

A `.kicad_pcb` (and the `.kicad_sch` beside it, when there is one) comes in as a new circuit board. You
bring it in with "Bring in as a circuit board" on the Designs page (New › Bring in a file), or the agent's
`pcb_files import`.
`boardFromKicad` reads it with `kicad-to-circuit-json` and writes a board source:
- each footprint becomes a part with its own pads, placed where KiCad had it;
- each pin goes on KiCad's net.

tscircuit routes the connections again: KiCad's own copper is not kept, so a board brought in is a
starting point to go on with, not a copy of the original. The same `.kicad_pcb` brought in from the
Designs page's plain "Bring in" still opens in SolidCraft, as a 3D model for mechanical work.
