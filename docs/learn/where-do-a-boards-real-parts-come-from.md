# Where do a board's real parts come from?

A board can be drawn with generic parts: a resistor with an 0603 footprint, a chip with a SOIC-8. A real
board needs real parts, with:
- the footprint the maker drew;
- the pin names on the datasheet;
- a photo to check the part against;
- a 3D model to check the fit.

These live in the **parts library** (`apps/service/src/parts.ts`), on this computer:
- each part is a JSON row in the `parts` table (migration 39);
- its photo and model are files in `<data>/pcb/parts/<id>/`.

## Bringing a part in

The Parts page (`PartsPage.tsx`) and the agent's `pcb_part` tool search one source at a time
(`part-sources.ts`):

| Source | How it is reached | What a part comes with |
| --- | --- | --- |
| **JLCPCB / LCSC** | EasyEDA's component library, the one JLCPCB's assembly uses. No key, but not an official API: it may change or stop. A search by LCSC number (C6186) puts that exact part first. | Pads, pin names (GND, VOUT, VIN), the product photo, the 3D model, and LCSC's price and stock. |
| **Mouser** | Its search API, with the owner's key. | Maker, part number, description, photo, datasheet, price and stock. No footprint: one is given later. |
| **DigiKey** | Its search API, with the owner's client id and secret (a token first, then the search). | Maker, part number, description, photo, datasheet, price and stock. No footprint. |
| **KiCad** | A footprint from KiCad's own library on GitLab, written `Library:Name`, turned into pads by `kicad-component-converter`. | The footprint. |

**Requests say who they are.** Every request goes through `honestFetch`: it names cockpit as the asker
and sends no cookie, no fake browser and no borrowed origin.

**Keys stay out of the database.** The Mouser and DigiKey keys are in the OS credential store
(`parts:mouser`, `parts:digikey`), set by the computer owner on the Parts page.

**What `part_import` does:**
1. turns the supplier's answer into the library's terms: a board element (`chip` with
   `manufacturerPartNumber` and `pinLabels`) whose child `footprint` holds the pads, each at its place
   relative to the part's centre and named after its pin (`footprintOf`, `pinLabelsOf`);
2. downloads the photo and the model;
3. keeps the part.

Bringing the same part in twice gives the one already there.

## Using it on a board

A board element names a library part instead of copying it: `{type: "chip", props: {name: "U2", part:
"<id>"}}`. Before the board is compiled, `Parts.expand` fills the element in:
- the part's props, under the element's own;
- its footprint;
- a `cadModel` pointing at the model file.

So a better footprint or model reaches every board that uses the part, and the board's source stays
small.

In the board pane:
- the palette lists the library first, under "Parts library";
- the inspector shows the part's photo, maker, package and datasheet;
- the 3D tab shows the supplier's model on the board.

## A part without a model

Mouser, DigiKey and some LCSC parts come without a 3D model. The CAD workspace makes one:
1. "Make its 3D model in the CAD workspace" (or the agent's `pcb_part make_model`) starts a CAD
   design for it. The agent draws the body with the `cad_*` tools to the datasheet's sizes, its origin
   at the part's centre on the board's surface.
2. "Use a CAD design as its 3D model" (or `pcb_part link_model`) exports the design as GLB with
   SolidCraft's command-line program and keeps it as the part's model (`part_model`). The design stays
   linked (`model.designId`).

From then on, every board with the part shows that body in 3D.
