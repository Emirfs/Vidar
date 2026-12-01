/**
 * Boards (ADR 0027): circuit boards made in the board pane, a kind of design. A board's revision holds its
 * source: a tree of tscircuit elements as JSON (never code), changed only through board operations, by a
 * person in the pane or by the agent. The service compiles the source with tscircuit into Circuit JSON
 * (schematic, layout, routed traces) and sends that view to the pane.
 */
import { z } from "zod";

/** The source format's version, kept in every board's JSON. */
export const BOARD_SOURCE_VERSION = 1;
/** At most this many elements on one board. */
export const BOARD_ELEMENTS_MAX = 2_000;
export const BOARD_OPS_MAX = 200;

/** A value an element's property may hold: tscircuit's props are strings, numbers, booleans and lists. */
export const BoardPropValue: z.ZodType<BoardPropValue> = z.lazy(() =>
  z.union([
    z.string().max(2_000),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(BoardPropValue).max(500),
    z.record(z.string().max(100), BoardPropValue),
  ]),
);
export type BoardPropValue =
  | string
  | number
  | boolean
  | null
  | BoardPropValue[]
  | { [key: string]: BoardPropValue };

/**
 * The tscircuit elements a board may hold. Parts, connections and board features; `footprint` and its pads
 * describe a part's own footprint as its child.
 */
export const BOARD_ELEMENT_TYPES = [
  "resistor",
  "capacitor",
  "inductor",
  "led",
  "diode",
  "transistor",
  "mosfet",
  "chip",
  "opamp",
  "pinheader",
  "connector",
  "pushbutton",
  "switch",
  "crystal",
  "resonator",
  "fuse",
  "potentiometer",
  "battery",
  "voltagesource",
  "currentsource",
  "testpoint",
  "jumper",
  "solderjumper",
  "hole",
  "via",
  "fiducial",
  "netlabel",
  "net",
  "trace",
  "copperpour",
  "silkscreentext",
  "footprint",
  "smtpad",
  "platedhole",
  "cadmodel",
] as const;
export const BoardElementType = z.enum(BOARD_ELEMENT_TYPES);
export type BoardElementType = z.infer<typeof BoardElementType>;

/** One element. Its `name` prop is its reference (R1, U2, T3): unique on the board, what operations target. */
export const BoardElement: z.ZodType<BoardElement> = z.lazy(() =>
  z.object({
    type: BoardElementType,
    props: z.record(z.string().max(100), BoardPropValue),
    children: z.array(BoardElement).max(500).optional(),
  }),
);
export interface BoardElement {
  type: BoardElementType;
  props: Record<string, BoardPropValue>;
  children?: BoardElement[];
}

/** A board's source: the board's own props (size, layers, outline) and its elements. */
export const BoardSource = z.object({
  version: z.literal(BOARD_SOURCE_VERSION),
  board: z.record(z.string().max(100), BoardPropValue),
  elements: z.array(BoardElement).max(BOARD_ELEMENTS_MAX),
});
export type BoardSource = z.infer<typeof BoardSource>;

/** The source of a new board: 40 × 30 mm, two layers, nothing on it. */
export function emptyBoard(): BoardSource {
  return { version: BOARD_SOURCE_VERSION, board: { width: "40mm", height: "30mm" }, elements: [] };
}

const ref = z.string().trim().min(1).max(100);

/**
 * One change to a board. Parts are named by their reference; pins as tscircuit selectors (`.R1 > .pin1`,
 * `.U1 > .VCC`) or nets (`net.GND`).
 */
export const BoardOp = z.discriminatedUnion("op", [
  /** Adds an element; a part without a name gets the next free reference for its kind (R3, C2). */
  z.object({ op: z.literal("add"), element: BoardElement }),
  /** Changes props of an element; a null removes that prop. */
  z.object({
    op: z.literal("set"),
    target: ref,
    props: z.record(z.string().max(100), BoardPropValue),
  }),
  z.object({ op: z.literal("remove"), target: ref }),
  /** Joins two pins or a pin and a net with a trace; `name` is the trace's reference (T1 when absent). */
  z.object({ op: z.literal("connect"), from: ref, to: ref, name: ref.optional() }),
  /** Places a part on the board (`pcb`, millimetres from the board's centre) or in the schematic. */
  z.object({
    op: z.literal("move"),
    target: ref,
    view: z.enum(["pcb", "schematic"]),
    x: z.number().min(-10_000).max(10_000),
    y: z.number().min(-10_000).max(10_000),
    rotation: z.number().min(-360).max(360).optional(),
    /** pcb only: the side the part sits on. */
    layer: z.enum(["top", "bottom"]).optional(),
  }),
  /** Changes the board itself: width, height, layers, outline, thickness. */
  z.object({ op: z.literal("board"), props: z.record(z.string().max(100), BoardPropValue) }),
]);
export type BoardOp = z.infer<typeof BoardOp>;

/** A problem tscircuit or a check found, with the references it is about. */
export const BoardIssue = z.object({
  /** tscircuit's own type, e.g. `pcb_trace_error`, `source_missing_property_error`. */
  type: z.string(),
  level: z.enum(["error", "warning"]),
  /** The kind of check: design rules (copper, placement), electrical rules, the schematic's drawing. */
  category: z.enum(["drc", "erc", "schematic", "other"]).optional(),
  message: z.string(),
  /** References of parts and traces it names, when known. */
  refs: z.array(z.string()).optional(),
  /** Where on the board, millimetres, when known. */
  at: z.tuple([z.number(), z.number()]).optional(),
});
export type BoardIssue = z.infer<typeof BoardIssue>;

/**
 * A revision compiled: tscircuit's Circuit JSON (the pane draws the board and places pins from it), the
 * schematic drawn as SVG by the service, and what went wrong.
 */
export const BoardView = z.object({
  designId: z.string(),
  revision: z.number().int().nonnegative(),
  source: BoardSource,
  /** tscircuit's Circuit JSON elements, as tscircuit writes them. */
  circuit: z.array(z.record(z.string(), z.unknown())),
  schematicSvg: z.string(),
  issues: z.array(BoardIssue),
  /** How long the compile took, milliseconds. */
  ms: z.number().nonnegative(),
});
export type BoardView = z.infer<typeof BoardView>;

/** A part the pane's palette and the agent's guide offer: what it is, and the element it adds. */
export interface BoardPart {
  id: string;
  /** English; the pane translates it. */
  label: string;
  element: BoardElement;
}

/** Common parts with sizes that place and route as they are. Every one is compiled in the service's tests. */
export const BOARD_PARTS: readonly BoardPart[] = [
  {
    id: "resistor",
    label: "Resistor",
    element: { type: "resistor", props: { resistance: "10k", footprint: "0603" } },
  },
  {
    id: "capacitor",
    label: "Capacitor",
    element: { type: "capacitor", props: { capacitance: "100nF", footprint: "0603" } },
  },
  {
    id: "electrolytic",
    label: "Electrolytic capacitor",
    element: { type: "capacitor", props: { capacitance: "10uF", footprint: "1206", polarized: true } },
  },
  {
    id: "inductor",
    label: "Inductor",
    element: { type: "inductor", props: { inductance: "10uH", footprint: "0805" } },
  },
  { id: "led", label: "LED", element: { type: "led", props: { color: "red", footprint: "0805" } } },
  { id: "diode", label: "Diode", element: { type: "diode", props: { footprint: "sod123" } } },
  {
    id: "npn",
    label: "NPN transistor",
    element: { type: "transistor", props: { type: "npn", footprint: "sot23" } },
  },
  {
    id: "nmos",
    label: "N-channel MOSFET",
    element: { type: "mosfet", props: { channelType: "n", mosfetMode: "enhancement", footprint: "sot23" } },
  },
  {
    id: "regulator",
    label: "Voltage regulator (3 pins)",
    element: {
      type: "chip",
      props: {
        manufacturerPartNumber: "AMS1117-3.3",
        footprint: "sot223",
        pinLabels: { pin1: "GND", pin2: "VOUT", pin3: "VIN", pin4: "TAB" },
      },
    },
  },
  {
    id: "chip8",
    label: "8-pin chip (SOIC)",
    element: { type: "chip", props: { footprint: "soic8" } },
  },
  {
    id: "header2",
    label: "2-pin header",
    element: { type: "pinheader", props: { pinCount: 2, footprint: "pinrow2" } },
  },
  {
    id: "header4",
    label: "4-pin header",
    element: { type: "pinheader", props: { pinCount: 4, footprint: "pinrow4" } },
  },
  { id: "button", label: "Push button", element: { type: "pushbutton", props: { footprint: "pushbutton" } } },
  {
    id: "testpoint",
    label: "Test point",
    element: { type: "testpoint", props: { footprintVariant: "pad" } },
  },
  { id: "hole", label: "Mounting hole", element: { type: "hole", props: { diameter: "3.2mm" } } },
];

/** A supply the simulation puts on a net: a DC voltage to ground, and for AC analysis its AC size. */
export const BoardSupply = z.object({
  net: z.string().trim().min(1).max(100),
  voltage: z.number().min(-1_000).max(1_000),
});
export type BoardSupply = z.infer<typeof BoardSupply>;

/** A changing source on a net, for transient and AC analysis. */
export const BoardSignal = z.object({
  net: z.string().trim().min(1).max(100),
  kind: z.enum(["sine", "pulse", "step"]),
  /** Volts: the sine's peak, the pulse's or step's height. */
  amplitude: z.number().min(-1_000).max(1_000),
  /** Volts the signal sits at. */
  offset: z.number().min(-1_000).max(1_000).optional(),
  /** Hertz, for a sine or a pulse train. */
  frequency: z.number().positive().max(1e10).optional(),
  /** Seconds before it starts. */
  delay: z.number().nonnegative().max(1e3).optional(),
});
export type BoardSignal = z.infer<typeof BoardSignal>;

/**
 * What to simulate (ADR 0027, phase 4): an analysis, the supplies on nets (a board brings its power in
 * through connectors, which SPICE does not know), a signal, and which switches are closed. Voltage sources
 * and batteries on the board count as they are.
 */
export const SimulationSetup = z.object({
  /** `op` the DC operating point, `dc` a sweep of one supply, `ac` frequency response, `tran` over time. */
  analysis: z.enum(["op", "dc", "ac", "tran"]),
  supplies: z.array(BoardSupply).max(20).optional(),
  signal: BoardSignal.optional(),
  /** tran: seconds to simulate, and the largest step (stop / 500 when absent). */
  stop: z.number().positive().max(1e3).optional(),
  step: z.number().positive().max(1e3).optional(),
  /** ac: from and to, hertz, and points per decade. */
  from: z.number().positive().max(1e12).optional(),
  to: z.number().positive().max(1e12).optional(),
  points: z.number().int().min(1).max(200).optional(),
  /** dc: the supply net swept, from `start` to `end` volts in `increment` steps. */
  sweep: z
    .object({
      net: z.string().trim().min(1).max(100),
      start: z.number(),
      end: z.number(),
      increment: z.number().positive(),
    })
    .optional(),
  /** Switches and buttons that are closed (pressed); the others are open. */
  closed: z.array(z.string().max(100)).max(100).optional(),
});
export type SimulationSetup = z.infer<typeof SimulationSetup>;

/** One simulated quantity over the sweep: a net's voltage or a part's current. */
export const SimulationSignal = z.object({
  kind: z.enum(["voltage", "current"]),
  /** A net's name, a part's reference, or a supply's net for its current. */
  ref: z.string(),
  values: z.array(z.number()),
  /** AC only: the phase in degrees (`values` then holds the magnitude). */
  phase: z.array(z.number()).optional(),
});
export type SimulationSignal = z.infer<typeof SimulationSignal>;

export const SimulationResult = z.object({
  analysis: z.enum(["op", "dc", "ac", "tran"]),
  /** op: each net's voltage, volts. */
  voltages: z.record(z.string(), z.number()),
  /** op: each part's current, amperes (into its first pin, through it, out of its second). */
  currents: z.record(z.string(), z.number()),
  /** op: power each part takes, watts. */
  power: z.record(z.string(), z.number()),
  /** op: current each supply gives, amperes, by net. */
  supplied: z.record(z.string(), z.number()),
  /** dc, ac, tran: what the signals run over: seconds, hertz or the swept volts. */
  x: z.object({ unit: z.enum(["s", "Hz", "V"]), values: z.array(z.number()) }).optional(),
  signals: z.array(SimulationSignal),
  /** What the simulation left out or assumed: parts with no model, switches open. */
  notes: z.array(z.string()),
  /** The SPICE netlist it ran, for anyone who wants to check it. */
  netlist: z.string(),
  ms: z.number().nonnegative(),
});
export type SimulationResult = z.infer<typeof SimulationResult>;

const designId = z.string().min(1);

/** A board's files: Gerber and drill (zip), bill of materials and pick-and-place (CSV), KiCad, STEP, GLB. */
export const BoardExportFormat = z.enum(["gerber", "bom", "pnp", "kicad", "step", "glb"]);
export type BoardExportFormat = z.infer<typeof BoardExportFormat>;

/** The fields of each board request (the `type` and `id` are added in `index.ts`). */
export const BOARD_REQUESTS = {
  /** A revision compiled (the latest when absent): `boardView` in the ack. */
  board_view: { designId, revision: z.number().int().positive().optional() },
  /**
   * Applies operations to the latest revision and saves the result as the next one; `boardView` and
   * `design` in the ack. With `baseRevision` and the board moved on since, nothing is written
   * (`designConflict`). An operation that does not apply refuses them all.
   */
  board_edit: {
    designId,
    ops: z.array(BoardOp).min(1).max(BOARD_OPS_MAX),
    baseRevision: z.number().int().nonnegative().optional(),
    summary: z.string().trim().max(500).optional(),
  },
  /** The board in 3D as a binary glTF, base64 in `boardModel`. */
  board_model: { designId, revision: z.number().int().positive().optional() },
  /**
   * Writes a board's files on the service's computer (phase 6): Gerber and drill files in a zip, the bill
   * of materials and pick-and-place list as CSV, a KiCad project, STEP or GLB. In `folder`, else
   * `Boards/<name>` in the home folder; `createdId` is the folder. The computer owner's.
   */
  board_export: {
    designId,
    format: BoardExportFormat,
    folder: z.string().min(1).max(1_000).optional(),
  },
  /** Checks the board with KiCad's own DRC and ERC (KiCad must be installed): `kicadIssues` in the ack. */
  board_kicad_check: { designId },
  /** Brings a KiCad board (`.kicad_pcb`, its schematic beside it) in as a new circuit board: `createdId`. */
  board_import: { path: z.string().min(1).max(1_000), name: z.string().trim().min(1).max(120).optional() },
  /** Simulates a revision with SPICE (ngspice): `boardSimulation` in the ack. */
  board_simulate: { designId, revision: z.number().int().positive().optional(), setup: SimulationSetup },
} as const;

/** Where a part comes from (ADR 0027, phase 5). */
export const PartSource = z.enum(["manual", "jlc", "mouser", "digikey", "kicad", "cad"]);
export type PartSource = z.infer<typeof PartSource>;
/** The sources a part can be searched in: the library on this computer and the suppliers. */
export const PartSearchSource = z.enum(["library", "jlc", "mouser", "digikey"]);
export type PartSearchSource = z.infer<typeof PartSearchSource>;

export const PART_NAME_CHARS = 200;

/**
 * A part in the library on this computer: the board element it adds (its kind, props such as footprint,
 * pin labels and part number, and its own footprint's pads when it has one), what it is, where it came
 * from, its photo and its 3D model. A board uses it as `props.part` = its id; the service fills in the
 * rest when it compiles, so a better footprint or model reaches every board that uses the part.
 */
export const LibraryPart = z.object({
  id: z.string(),
  name: z.string().max(PART_NAME_CHARS),
  description: z.string().max(4_000),
  mpn: z.string().max(200).optional(),
  manufacturer: z.string().max(200).optional(),
  /** The package, as its maker calls it: SOT-223, 0805. */
  package: z.string().max(200).optional(),
  source: PartSource,
  /** The supplier's number: an LCSC number (C6186), a Mouser or DigiKey part number. */
  sourceId: z.string().max(200).optional(),
  element: BoardElement,
  /** A photo of the part is kept on this computer (`part_image`). */
  image: z.boolean(),
  /** A 3D model is kept on this computer; `designId` when it was made in the CAD workspace. */
  model: z.object({ format: z.enum(["obj", "glb", "stl"]), designId: z.string().optional() }).optional(),
  datasheet: z.string().max(2_000).optional(),
  /** The supplier's page for it. */
  url: z.string().max(2_000).optional(),
  price: z.number().optional(),
  currency: z.string().max(10).optional(),
  stock: z.number().int().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type LibraryPart = z.infer<typeof LibraryPart>;

/** A part found in a search: enough to choose it and bring it into the library. */
export const PartHit = z.object({
  source: PartSearchSource,
  sourceId: z.string(),
  name: z.string(),
  description: z.string(),
  mpn: z.string().optional(),
  manufacturer: z.string().optional(),
  package: z.string().optional(),
  imageUrl: z.string().optional(),
  datasheet: z.string().optional(),
  url: z.string().optional(),
  price: z.number().optional(),
  currency: z.string().optional(),
  stock: z.number().optional(),
  /** Already in the library: its id. */
  partId: z.string().optional(),
});
export type PartHit = z.infer<typeof PartHit>;

/** Which supplier searches are set up on this computer (their keys are in the OS credential store). */
export const PartSources = z.object({ jlc: z.boolean(), mouser: z.boolean(), digikey: z.boolean() });
export type PartSources = z.infer<typeof PartSources>;

const partId = z.string().min(1);

/** The fields of each parts library request. */
export const PART_REQUESTS = {
  /** Every part in the library: `parts` in the ack. */
  part_list: {},
  /** Parts matching `query` in one source: `partHits` in the ack. */
  part_search: { query: z.string().trim().min(1).max(200), source: PartSearchSource },
  /**
   * Brings a supplier's part into the library: its footprint, pin names, photo and 3D model when the
   * supplier has them. `createdId` is the part's id (the one there already, when it was brought in before).
   */
  part_import: {
    source: z.enum(["jlc", "mouser", "digikey", "kicad"]),
    /** An LCSC number (C6186), a Mouser or DigiKey part number, or a KiCad footprint "Library:Name". */
    sourceId: z.string().trim().min(1).max(200),
  },
  /** Adds a part by hand (no `partId`) or changes one. */
  part_save: {
    partId: z.string().optional(),
    name: z.string().trim().min(1).max(PART_NAME_CHARS),
    description: z.string().max(4_000).optional(),
    mpn: z.string().max(200).optional(),
    manufacturer: z.string().max(200).optional(),
    datasheet: z.string().max(2_000).optional(),
    element: BoardElement,
  },
  part_delete: { partId },
  /** A part's photo as a data URL: `partImage` in the ack. */
  part_image: { partId },
  /** Which supplier searches are set up: `partSources` in the ack. */
  part_sources: {},
  /** Sets (or with nothing given, removes) a supplier's key; the computer owner's. */
  part_keys: {
    source: z.enum(["mouser", "digikey"]),
    key: z.string().trim().max(500).optional(),
    secret: z.string().trim().max(500).optional(),
  },
  /** Makes a CAD design the part's 3D model: exported as GLB with SolidCraft and kept with the part. */
  part_model: { partId, designId: z.string().min(1) },
} as const;
