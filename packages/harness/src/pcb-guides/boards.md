# Writing circuit boards

A board is a list of tscircuit elements written as data: `{type, props, children?}`. You change it only
with `pcb_edit` operations. tscircuit places what you do not place, routes every connection on the copper
and draws the schematic, so you mostly say which parts and which connections; then you look and adjust.

## Operations

- `{"op":"board","props":{"width":"50mm","height":"30mm"}}`: the board's size. Also `layers` (2 or 4) and
  `outline` (a list of `{x,y}` in mm for a shaped board).
- `{"op":"add","element":{"type":"resistor","props":{"name":"R1","resistance":"10k","footprint":"0603"}}}`:
  a part. Without `name` it gets the next free reference of its kind (R, C, L, D, Q, U, J, SW, Y, F…).
- `{"op":"connect","from":".R1 > .pin2","to":".D1 > .anode"}`: a connection between two pins.
  `{"op":"connect","from":".U1 > .GND","to":"net.GND"}` puts a pin on a named net. Every pin on the same
  net is connected, so give power and ground nets names (`net.GND`, `net.V5`, `net.VIN`).
- `{"op":"set","target":"R1","props":{"resistance":"4.7k"}}`: change props; `null` removes one. Renaming
  (`"name":"R10"`) takes the part's connections along.
- `{"op":"remove","target":"R1"}`: removes a part and its connections.
- `{"op":"move","target":"U1","view":"pcb","x":-8,"y":4,"rotation":90}`: places a part on the board, in mm
  from the board's centre (y up); `"layer":"bottom"` puts it on the back. `"view":"schematic"` places it in
  the schematic instead (schematic units, about 1 per symbol).

Several operations in one `pcb_edit` become one revision. Build a board in steps a person can follow:
the board, then the power section, then each functional group, then connections, then placement.

## Pins

A pin is written `.<part> > .<pin>`:

| Part | Pins |
| --- | --- |
| resistor, capacitor, inductor, fuse | `pin1`, `pin2` (a polarized capacitor: `pin1` is +) |
| led, diode | `anode`, `cathode` (also `pin1`, `pin2`) |
| transistor (`type`: `npn` or `pnp`) | `base`, `collector`, `emitter` |
| mosfet (`channelType`: `n` or `p`, `mosfetMode`: `enhancement`) | `gate`, `drain`, `source` |
| pinheader (`pinCount`) | `pin1` … `pinN`, or the names in `pinLabels` |
| pushbutton | `pin1` … `pin4` (1–2 and 3–4 are joined inside) |
| chip | `pin1` … `pinN`, or the names in `pinLabels` (`{"pin1":"GND","pin2":"VOUT","pin3":"VIN"}`) |
| voltagesource (`voltage`) | `pin1` (+), `pin2` (−) |
| battery (`voltage`) | `pin1` (+), `pin2` (−) |

A chip's `pinLabels` name its pins after its datasheet, so connections read like the datasheet
(`.U1 > .VIN`). Give a chip `manufacturerPartNumber` (e.g. `AMS1117-3.3`) so the bill of materials and
part search know it.

## Footprints

`footprint` is a footprinter string:
- Chip resistors and capacitors: `0402`, `0603`, `0805`, `1206`.
- Small packages: `sod123`, `sot23`, `sot23_5`, `sot223`.
- ICs: `soic8`, `tssop8`, `ssop8`, `dip8`, `qfn16`, `qfp32`.
- Through-hole: `to92`, `to220_3`, `axial_p7.62mm`, `hc49`.
- Pin headers: `pinrow4` (one row of 4), `pinrow8_rows2` (two rows).

Sizes can be set in the string, e.g.:
- `soic8_w5.3mm_p1.27mm`;
- `pinrow6_p2.54mm_id1mm_od1.5mm`.

A part without a footprint compiles but is not on the board: tscircuit reports
`pcb_missing_footprint_error`.

## Values

Values are written with units as people write them: `"10k"`, `"4.7uF"`, `"100nF"`, `"10uH"`, `"3.3V"`,
`"16MHz"`. An LED takes `color`. A crystal takes `frequency` and `loadCapacitance`.

## Problems

After each step the result says its errors. The usual ones:
- **`pcb_port_not_connected_error`**: a net with a single pin cannot be routed. Every power net needs at
  least two pins, for example a connector bringing the supply in.
- **`pcb_trace_error` and overlap problems**: the board is too small or crowded. Make it larger, or move
  parts apart.
- **`pcb_missing_footprint_error`**: a part has no footprint. Give it one.

Warnings about a missing manufacturer part number or a missing schematic sheet do not stop the board.
