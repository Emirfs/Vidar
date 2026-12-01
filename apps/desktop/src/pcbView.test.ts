import { expect, test } from "bun:test";
import {
  boardModel,
  changedBetween,
  commentSpots,
  schematicTransform,
  svgSize,
  traceDirection,
  voltageColor,
} from "./pcbView.ts";

/** A resistor wired to a header pin, as tscircuit's Circuit JSON has it (cut down to what the pane reads). */
const circuit = (rx = 0) => [
  { type: "pcb_board", center: { x: 0, y: 0 }, width: 30, height: 20, num_layers: 2 },
  {
    type: "source_component",
    source_component_id: "sc0",
    name: "R1",
    ftype: "simple_resistor",
    display_resistance: "330Ω",
  },
  { type: "source_component", source_component_id: "sc1", name: "J1", ftype: "simple_pin_header" },
  {
    type: "pcb_component",
    pcb_component_id: "pc0",
    source_component_id: "sc0",
    center: { x: rx, y: 0 },
    width: 2.8,
    height: 1.4,
    rotation: 0,
    layer: "top",
  },
  {
    type: "pcb_component",
    pcb_component_id: "pc1",
    source_component_id: "sc1",
    center: { x: -5, y: 0 },
    width: 2.5,
    height: 5,
    rotation: 90,
    layer: "top",
  },
  {
    type: "source_port",
    source_port_id: "sp0",
    name: "pin1",
    source_component_id: "sc0",
    subcircuit_connectivity_map_key: "k1",
  },
  {
    type: "source_port",
    source_port_id: "sp1",
    name: "pin2",
    source_component_id: "sc0",
    subcircuit_connectivity_map_key: "k2",
  },
  {
    type: "source_port",
    source_port_id: "sp2",
    name: "pin1",
    source_component_id: "sc1",
    subcircuit_connectivity_map_key: "k1",
  },
  { type: "source_net", source_net_id: "n0", name: "VCC", subcircuit_connectivity_map_key: "k1" },
  { type: "pcb_port", pcb_port_id: "pp0", source_port_id: "sp0", x: rx - 0.9, y: 0 },
  { type: "pcb_port", pcb_port_id: "pp2", source_port_id: "sp2", x: -5, y: 0 },
  {
    type: "pcb_smtpad",
    pcb_smtpad_id: "pad0",
    pcb_port_id: "pp0",
    shape: "rect",
    x: rx - 0.9,
    y: 0,
    width: 1,
    height: 1.4,
    layer: "top",
  },
  {
    type: "pcb_plated_hole",
    pcb_plated_hole_id: "h0",
    pcb_port_id: "pp2",
    shape: "circle",
    x: -5,
    y: 0,
    outer_diameter: 1.6,
    hole_diameter: 1,
  },
  {
    type: "pcb_trace",
    pcb_trace_id: "t0",
    route: [
      { route_type: "wire", x: rx - 0.9, y: 0, width: 0.15, layer: "top", start_pcb_port_id: "pp0" },
      { route_type: "via", x: -3, y: 0 },
      { route_type: "wire", x: -5, y: 0, width: 0.15, layer: "bottom" },
    ],
  },
  {
    type: "schematic_component",
    schematic_component_id: "s0",
    source_component_id: "sc0",
    center: { x: 1, y: 2 },
    size: { width: 0.6, height: 0.4 },
  },
  { type: "schematic_port", schematic_port_id: "spt0", source_port_id: "sp0", center: { x: 0.7, y: 2 } },
];

test("parts, pads, nets and traces come out of the Circuit JSON by their names", () => {
  const model = boardModel(circuit());
  expect(model.board).toMatchObject({ width: 30, height: 20, layers: 2 });
  expect(model.parts.map((p) => [p.name, p.value ?? ""])).toEqual([
    ["R1", "330Ω"],
    ["J1", ""],
  ]);
  expect(model.pads.find((p) => p.id === "pad0")).toMatchObject({
    part: "R1",
    pin: "pin1",
    net: "VCC",
    kind: "rect",
  });
  expect(model.pads.find((p) => p.id === "h0")).toMatchObject({
    part: "J1",
    pin: "pin1",
    net: "VCC",
    drill: 1,
  });
  // A pin alone on an unnamed net is no net; VCC holds both pins.
  expect([...model.nets]).toEqual([["VCC", ["R1.pin1", "J1.pin1"]]]);
  const trace = model.traces[0];
  expect(trace?.net).toBe("VCC");
  expect(trace?.vias).toEqual([{ x: -3, y: 0 }]);
  expect(model.schematic.pins).toEqual([{ part: "R1", pin: "pin1", x: 0.7, y: 2, net: "VCC" }]);
});

test("what moved between two revisions is where the agent's cursor goes", () => {
  const before = boardModel(circuit(0));
  const after = boardModel(circuit(4));
  const changed = changedBetween(before, after);
  expect(changed.parts).toEqual(["R1"]);
  expect(changed.focus).toEqual({ x: 4, y: 0 });
  expect(changedBetween(undefined, after)).toEqual({ parts: [], traces: [] });
});

test("the schematic SVG says how its units map to pixels", () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" data-real-to-screen-transform="matrix(136.97,0,0,-136.97,751.35,300.34)">';
  expect(schematicTransform(svg)).toEqual({ a: 136.97, d: -136.97, e: 751.35, f: 300.34 });
  expect(svgSize(svg)).toEqual({ width: 1200, height: 800 });
  expect(schematicTransform("<svg>")).toBeUndefined();
});

test("a comment's pin follows the part it is pinned to, and stays put when pinned to the board", () => {
  const comments = [
    {
      id: "a",
      status: "open" as const,
      anchor: { point: [0, 0, 0], view: "pcb" as const, target: { kind: "part" as const, ref: "R1" } },
    },
    {
      id: "b",
      status: "resolved" as const,
      anchor: { point: [7, 8, 0], view: "pcb" as const, target: { kind: "board" as const, ref: "" } },
    },
    {
      id: "c",
      status: "open" as const,
      anchor: { point: [1, 1, 0], view: "pcb" as const, target: { kind: "pin" as const, ref: "J1.pin1" } },
    },
  ];
  expect(commentSpots(comments, boardModel(circuit(4)), "pcb")).toEqual([
    { id: "a", n: 1, x: 4, y: 0, resolved: false },
    { id: "b", n: 2, x: 7, y: 8, resolved: true },
    { id: "c", n: 3, x: -5, y: 0, resolved: false },
  ]);
  // In the schematic only what has a place there shows.
  expect(commentSpots(comments, boardModel(circuit(4)), "schematic")).toEqual([
    { id: "a", n: 1, x: 1, y: 2, resolved: false },
  ]);
});

test("current runs along a trace from the part it leaves, and voltages colour from blue to red", () => {
  const trace = boardModel(circuit()).traces[0];
  if (!trace) throw new Error("no trace");
  // The trace starts at R1.pin1: with current into pin1, it runs toward R1, against the segments.
  expect(trace.ends[0]).toEqual({ part: "R1", pin: "pin1" });
  expect(traceDirection(trace, { R1: 0.01 })).toEqual({ sign: -1, amps: 0.01 });
  expect(traceDirection(trace, { R1: -0.002 })).toEqual({ sign: 1, amps: 0.002 });
  expect(traceDirection(trace, {})).toEqual({ sign: 0, amps: 0 });
  expect(voltageColor(0, 0, 5)).toBe("hsl(225 85% 55%)");
  expect(voltageColor(5, 0, 5)).toBe("hsl(0 85% 55%)");
});
