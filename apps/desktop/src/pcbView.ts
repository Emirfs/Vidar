/**
 * What the board pane draws (ADR 0027), read from tscircuit's Circuit JSON: the board, each part with its
 * pads, the routed traces, silkscreen, and which pins share a net. Pure, so the drawing, hit-testing and
 * the agent's animation all read the same model.
 */

type Item = Record<string, unknown>;

export interface Pt {
  x: number;
  y: number;
}

export interface PadShape {
  id: string;
  kind: "rect" | "circle" | "hole";
  x: number;
  y: number;
  width: number;
  height: number;
  /** For plated holes: the drill. */
  drill?: number;
  layer: "top" | "bottom" | "both";
  /** The part it belongs to, and its pin name (pin1, anode). */
  part?: string;
  pin?: string;
  net?: string;
  rotation: number;
}

export interface PartShape {
  name: string;
  /** tscircuit's kind: simple_resistor, simple_led … */
  ftype: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  layer: "top" | "bottom";
  /** What a person reads beside its name: 330Ω, 10µF, red. */
  value?: string;
}

export interface TraceShape {
  id: string;
  /** The source trace's reference (T1), when it has one. */
  name?: string;
  net?: string;
  /** The pins it starts and ends at, in the order of its segments. */
  ends: { part?: string; pin?: string }[];
  segments: { from: Pt; to: Pt; width: number; layer: string }[];
  vias: Pt[];
}

export interface SilkShape {
  points: Pt[];
  width: number;
  layer: string;
}

export interface TextShape {
  text: string;
  x: number;
  y: number;
  size: number;
  layer: string;
}

/** A pin of the schematic: where its line ends, in schematic units. */
export interface SchematicPin {
  part: string;
  pin: string;
  x: number;
  y: number;
  net?: string;
}

export interface SchematicPart {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BoardModel {
  board: { x: number; y: number; width: number; height: number; outline?: Pt[]; layers: number };
  parts: PartShape[];
  pads: PadShape[];
  traces: TraceShape[];
  silk: SilkShape[];
  texts: TextShape[];
  holes: { x: number; y: number; diameter: number }[];
  schematic: { parts: SchematicPart[]; pins: SchematicPin[] };
  /** Every net by name, with the pins on it (`R1.pin1`). */
  nets: Map<string, string[]>;
}

const num = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const pt = (v: unknown): Pt => {
  const p = (typeof v === "object" && v !== null ? v : {}) as Item;
  return { x: num(p.x), y: num(p.y) };
};

/** A part's value as people write it, from tscircuit's source component. */
function partValue(source: Item): string | undefined {
  for (const key of [
    "display_resistance",
    "display_capacitance",
    "display_inductance",
    "display_value",
    "display_voltage",
  ])
    if (str(source[key])) return str(source[key]);
  return str(source.color) ?? str(source.manufacturer_part_number);
}

export function boardModel(circuit: readonly Item[]): BoardModel {
  const byType = (type: string) => circuit.filter((item) => item.type === type);
  const sourceComponents = new Map(byType("source_component").map((c) => [str(c.source_component_id), c]));
  const pcbComponents = new Map(byType("pcb_component").map((c) => [str(c.pcb_component_id), c]));

  // Nets: tscircuit gives every connected group of ports one connectivity key; a named net shares it.
  const netNames = new Map<string, string>();
  for (const net of byType("source_net")) {
    const key = str(net.subcircuit_connectivity_map_key);
    const name = str(net.name);
    if (key && name && !netNames.has(key)) netNames.set(key, name);
  }
  let unnamed = 0;
  const netOfKey = (key: string | undefined): string | undefined => {
    if (!key) return undefined;
    let name = netNames.get(key);
    if (!name) {
      name = `Net${++unnamed}`;
      netNames.set(key, name);
    }
    return name;
  };
  const sourcePorts = new Map(byType("source_port").map((p) => [str(p.source_port_id), p]));
  const pcbPorts = new Map(byType("pcb_port").map((p) => [str(p.pcb_port_id), p]));
  const portInfo = (pcbPortId: unknown): { part?: string; pin?: string; net?: string } => {
    const source = sourcePorts.get(str(pcbPorts.get(str(pcbPortId))?.source_port_id));
    if (!source) return {};
    const part = str(sourceComponents.get(str(source.source_component_id))?.name);
    const pin = str(source.name);
    const net = netOfKey(str(source.subcircuit_connectivity_map_key));
    return { ...(part ? { part } : {}), ...(pin ? { pin } : {}), ...(net ? { net } : {}) };
  };

  const nets = new Map<string, string[]>();
  for (const port of sourcePorts.values()) {
    const net = netOfKey(str(port.subcircuit_connectivity_map_key));
    const part = str(sourceComponents.get(str(port.source_component_id))?.name);
    if (!net || !part) continue;
    nets.set(net, [...(nets.get(net) ?? []), `${part}.${str(port.name) ?? "?"}`]);
  }
  // A net with a single pin is no connection; keep only those with two or more, or a name of their own.
  for (const [name, pins] of [...nets]) if (pins.length < 2 && /^Net\d+$/.test(name)) nets.delete(name);

  const boardItem = byType("pcb_board")[0] ?? {};
  const outline = Array.isArray(boardItem.outline) ? (boardItem.outline as unknown[]).map(pt) : undefined;
  const board = {
    ...pt(boardItem.center),
    width: num(boardItem.width, 40),
    height: num(boardItem.height, 30),
    ...(outline && outline.length > 2 ? { outline } : {}),
    layers: num(boardItem.num_layers, 2),
  };

  const parts: PartShape[] = [];
  for (const pcb of pcbComponents.values()) {
    const source = sourceComponents.get(str(pcb.source_component_id));
    const name = str(source?.name);
    if (!name || !source) continue;
    const value = partValue(source);
    parts.push({
      name,
      ftype: str(source.ftype) ?? "part",
      ...pt(pcb.center),
      width: num(pcb.width),
      height: num(pcb.height),
      rotation: num(pcb.rotation),
      layer: pcb.layer === "bottom" ? "bottom" : "top",
      ...(value ? { value } : {}),
    });
  }

  const pads: PadShape[] = [];
  for (const pad of byType("pcb_smtpad")) {
    const circle = pad.shape === "circle";
    const radius = num(pad.radius);
    pads.push({
      id: str(pad.pcb_smtpad_id) ?? `pad${pads.length}`,
      kind: circle ? "circle" : "rect",
      x: num(pad.x),
      y: num(pad.y),
      width: circle ? radius * 2 : num(pad.width),
      height: circle ? radius * 2 : num(pad.height),
      layer: pad.layer === "bottom" ? "bottom" : "top",
      rotation: num(pad.ccw_rotation),
      ...portInfo(pad.pcb_port_id),
    });
  }
  for (const hole of byType("pcb_plated_hole")) {
    const outer = num(hole.outer_diameter, num(hole.rect_pad_width, num(hole.outer_width, 1.5)));
    pads.push({
      id: str(hole.pcb_plated_hole_id) ?? `hole${pads.length}`,
      kind: hole.shape === "circular_hole_with_rect_pad" ? "rect" : "hole",
      x: num(hole.x),
      y: num(hole.y),
      width: num(hole.rect_pad_width, num(hole.outer_width, outer)),
      height: num(hole.rect_pad_height, num(hole.outer_height, outer)),
      drill: num(hole.hole_diameter, 0.8),
      layer: "both",
      rotation: 0,
      ...portInfo(hole.pcb_port_id),
    });
  }

  const sourceTraces = new Map(byType("source_trace").map((t) => [str(t.source_trace_id), t]));
  const traces: TraceShape[] = [];
  for (const trace of byType("pcb_trace")) {
    const route = Array.isArray(trace.route) ? (trace.route as Item[]) : [];
    const segments: TraceShape["segments"] = [];
    const vias: Pt[] = [];
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1] as Item;
      const b = route[i] as Item;
      if (a.route_type === "via") vias.push(pt(a));
      if (a.route_type !== "wire" || b.route_type !== "wire") continue;
      segments.push({ from: pt(a), to: pt(b), width: num(a.width, 0.15), layer: str(a.layer) ?? "top" });
    }
    const last = route.at(-1);
    if (last?.route_type === "via") vias.push(pt(last));
    const ports = Array.isArray(trace.connectsTo) ? (trace.connectsTo as unknown[]) : [];
    const start = route.find((r) => str(r.start_pcb_port_id))?.start_pcb_port_id ?? ports[0];
    const end = [...route].reverse().find((r) => str(r.end_pcb_port_id))?.end_pcb_port_id ?? ports[1];
    const endOf = (port: unknown) => {
      const { part, pin } = portInfo(port);
      return { ...(part ? { part } : {}), ...(pin ? { pin } : {}) };
    };
    const net = portInfo(start).net;
    const source = sourceTraces.get(str(trace.source_trace_id) ?? str(trace.connection_name));
    const name = str(source?.name);
    traces.push({
      id: str(trace.pcb_trace_id) ?? `trace${traces.length}`,
      ...(name ? { name } : {}),
      ...(net ? { net } : {}),
      ends: [endOf(start), endOf(end)],
      segments,
      vias,
    });
  }
  for (const via of byType("pcb_via")) {
    traces.push({
      id: str(via.pcb_via_id) ?? `via${traces.length}`,
      ends: [],
      segments: [],
      vias: [pt(via)],
    });
  }

  const silk: SilkShape[] = byType("pcb_silkscreen_path").map((path) => ({
    points: (Array.isArray(path.route) ? (path.route as unknown[]) : []).map(pt),
    width: num(path.stroke_width, 0.1),
    layer: str(path.layer) ?? "top",
  }));
  const texts: TextShape[] = byType("pcb_silkscreen_text").map((text) => ({
    text: str(text.text) ?? "",
    ...pt(text.anchor_position),
    size: num(text.font_size, 0.6),
    layer: str(text.layer) ?? "top",
  }));
  const holes = byType("pcb_hole").map((hole) => ({
    x: num(hole.x),
    y: num(hole.y),
    diameter: num(hole.hole_diameter, 1),
  }));

  const schematicComponents = new Map(
    byType("schematic_component").map((c) => [str(c.schematic_component_id), c]),
  );
  const schematicParts: SchematicPart[] = [];
  for (const c of schematicComponents.values()) {
    const name = str(sourceComponents.get(str(c.source_component_id))?.name);
    if (!name) continue;
    const size = (c.size ?? {}) as Item;
    schematicParts.push({
      name,
      ...pt(c.center),
      width: num(size.width, 0.5),
      height: num(size.height, 0.5),
    });
  }
  const schematicPins: SchematicPin[] = [];
  for (const port of byType("schematic_port")) {
    const source = sourcePorts.get(str(port.source_port_id));
    const part = str(sourceComponents.get(str(source?.source_component_id))?.name);
    const pin = str(source?.name);
    if (!part || !pin) continue;
    const net = netOfKey(str(source?.subcircuit_connectivity_map_key));
    schematicPins.push({ part, pin, ...pt(port.center), ...(net ? { net } : {}) });
  }

  return {
    board,
    parts,
    pads,
    traces,
    silk,
    texts,
    holes,
    schematic: { parts: schematicParts, pins: schematicPins },
    nets,
  };
}

/** The schematic SVG's own mapping from schematic units to its pixels: `matrix(a,b,c,d,e,f)`. */
export function schematicTransform(svg: string): { a: number; d: number; e: number; f: number } | undefined {
  const match = /data-real-to-screen-transform="matrix\(([^)]*)\)"/.exec(svg);
  const parts = match?.[1]?.split(",").map(Number);
  if (parts?.length !== 6 || parts.some((n) => !Number.isFinite(n))) return undefined;
  return { a: parts[0] as number, d: parts[3] as number, e: parts[4] as number, f: parts[5] as number };
}

export function svgSize(svg: string): { width: number; height: number } {
  const head = /<svg[^>]*>/.exec(svg)?.[0] ?? "";
  const width = Number(/\swidth="([\d.]+)"/.exec(head)?.[1] ?? 1200);
  const height = Number(/\sheight="([\d.]+)"/.exec(head)?.[1] ?? 800);
  return { width, height };
}

/**
 * What changed between two revisions, for the agent's animation: parts that came or moved and traces
 * that came. The first is where the agent's cursor goes.
 */
export function changedBetween(
  before: BoardModel | undefined,
  after: BoardModel,
): { parts: string[]; traces: string[]; focus?: Pt } {
  if (!before) return { parts: [], traces: [] };
  const old = new Map(before.parts.map((p) => [p.name, p]));
  const parts = after.parts
    .filter((p) => {
      const was = old.get(p.name);
      return (
        !was ||
        Math.abs(was.x - p.x) > 0.01 ||
        Math.abs(was.y - p.y) > 0.01 ||
        was.rotation !== p.rotation ||
        was.value !== p.value
      );
    })
    .map((p) => p.name);
  const oldTraces = new Set(before.traces.map((t) => t.id));
  const newTraces = after.traces.filter((t) => !oldTraces.has(t.id));
  const first = after.parts.find((p) => p.name === parts[0]);
  const segment = newTraces[0]?.segments[0];
  const focus = first ? { x: first.x, y: first.y } : segment ? segment.from : undefined;
  return { parts, traces: newTraces.map((t) => t.id), ...(focus ? { focus } : {}) };
}

/** What a board comment is pinned to, as the protocol keeps it. */
export interface CommentTarget {
  kind: "part" | "pin" | "net" | "trace" | "board";
  ref: string;
}

/** A comment's pin on one view: where it stands now, in that view's own units. */
export interface CommentSpot {
  id: string;
  /** Its number in the list, from 1. */
  n: number;
  x: number;
  y: number;
  resolved: boolean;
}

/**
 * Where each comment's pin stands on a view. A pin follows what it is pinned to: a part's centre, a pin's
 * pad, a trace's first segment, a net's first pin; a comment pinned to the board (or to something gone)
 * stays at the point it was written at, on the view it was written on.
 */
export function commentSpots(
  comments: readonly {
    id: string;
    status: "open" | "resolved";
    anchor: { point: readonly number[]; view?: "schematic" | "pcb" | "3d"; target?: CommentTarget };
  }[],
  model: BoardModel,
  view: "schematic" | "pcb",
): CommentSpot[] {
  const spots: CommentSpot[] = [];
  comments.forEach((c, index) => {
    const target = c.anchor.target;
    let at: Pt | undefined;
    if (target && view === "pcb") {
      if (target.kind === "part") at = model.parts.find((p) => p.name === target.ref);
      else if (target.kind === "pin") at = model.pads.find((p) => `${p.part}.${p.pin}` === target.ref);
      else if (target.kind === "trace") {
        const segment = model.traces.find((t) => t.id === target.ref || t.name === target.ref)?.segments[0];
        if (segment) at = { x: (segment.from.x + segment.to.x) / 2, y: (segment.from.y + segment.to.y) / 2 };
      } else if (target.kind === "net") at = model.pads.find((p) => p.net === target.ref);
    }
    if (target && view === "schematic") {
      if (target.kind === "part") at = model.schematic.parts.find((p) => p.name === target.ref);
      else if (target.kind === "pin")
        at = model.schematic.pins.find((p) => `${p.part}.${p.pin}` === target.ref);
      else if (target.kind === "net") at = model.schematic.pins.find((p) => p.net === target.ref);
    }
    if (!at && c.anchor.view === view) at = { x: c.anchor.point[0] ?? 0, y: c.anchor.point[1] ?? 0 };
    if (at) spots.push({ id: c.id, n: index + 1, x: at.x, y: at.y, resolved: c.status === "resolved" });
  });
  return spots;
}

/** The pins a part's current goes in at (positive current enters here) when it has two ends. */
const IN_PINS = new Set(["pin1", "anode", "pos", "collector", "drain", "terminal1"]);

/**
 * How current runs along a trace in a simulation: +1 along its segments, −1 against them, 0 when neither
 * end's part has a current. A part's current enters at its first pin (pin1, anode, collector, drain).
 */
export function traceDirection(
  trace: TraceShape,
  currents: Readonly<Record<string, number>>,
): { sign: number; amps: number } {
  for (const [index, end] of trace.ends.entries()) {
    const current = end.part ? currents[end.part] : undefined;
    if (current === undefined || !end.pin || Math.abs(current) < 1e-9) continue;
    // At the start, current leaving the part runs along the trace; at the end, against it.
    const leaving = IN_PINS.has(end.pin) ? -current : current;
    const sign = Math.sign(leaving) * (index === 0 ? 1 : -1);
    return { sign, amps: Math.abs(current) };
  }
  return { sign: 0, amps: 0 };
}

/** A voltage's colour between the board's lowest and highest: blue for low, red for high. */
export function voltageColor(volts: number, low: number, high: number): string {
  const t = high - low < 1e-9 ? 0 : Math.min(1, Math.max(0, (volts - low) / (high - low)));
  return `hsl(${Math.round(225 - t * 225)} 85% 55%)`;
}
