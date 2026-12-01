import { afterEach, beforeEach, expect, test } from "bun:test";
import { BOARD_PARTS, type BoardSource, emptyBoard, OWNER_USER_ID } from "@cockpit/protocol";
import { applyOps, BoardOpError, netOf, nextRef, parseSource, partOf } from "./board-ops.ts";
import { issuesOf, netsOf } from "./board-worker.ts";
import { type BoardCompiler, Boards, boardFacts, WorkerCompiler } from "./boards.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { anchorText, Designs, designCard, fixMessage } from "./designs.ts";
import type { Actor } from "./team.ts";

const owner: Actor = { userId: OWNER_USER_ID, role: "owner", local: true };
const member: Actor = { userId: "ayse", role: "member", local: false };

const ledBoard = (): BoardSource =>
  applyOps(emptyBoard(), [
    { op: "add", element: { type: "resistor", props: { resistance: "330", footprint: "0805" } } },
    { op: "add", element: { type: "led", props: { color: "red", footprint: "0805" } } },
    { op: "connect", from: ".R1 > .pin2", to: ".D1 > .anode" },
    { op: "connect", from: ".R1 > .pin1", to: "net.VCC" },
    { op: "connect", from: ".D1 > .cathode", to: "net.GND" },
  ]);

test("parts get the next free reference of their kind, and selectors name parts and nets", () => {
  const board = ledBoard();
  expect(board.elements.map((e) => e.props.name)).toEqual(["R1", "D1", "T1", "T2", "T3"]);
  expect(nextRef(board.elements, "resistor")).toBe("R2");
  expect(partOf(".U1 > .VCC")).toBe("U1");
  expect(partOf("net.GND")).toBeUndefined();
  expect(netOf("net.GND")).toBe("GND");
});

test("operations refuse what cannot be, saying why", () => {
  const board = ledBoard();
  expect(() => applyOps(board, [{ op: "connect", from: ".R9 > .pin1", to: "net.GND" }])).toThrow(
    "There is no part R9 on the board.",
  );
  expect(() => applyOps(board, [{ op: "connect", from: ".R1 > .pin2", to: ".D1 > .anode" }])).toThrow(
    "already connected",
  );
  expect(() =>
    applyOps(board, [{ op: "add", element: { type: "resistor", props: { name: "R1" } } }]),
  ).toThrow("R1 is already on the board");
  expect(() => applyOps(board, [{ op: "set", target: "Q1", props: { color: "blue" } }])).toThrow(
    BoardOpError,
  );
  // The second of two fails: the whole list is refused and says which one.
  expect(() =>
    applyOps(board, [
      { op: "move", target: "R1", view: "pcb", x: 1, y: 2 },
      { op: "remove", target: "X1" },
    ]),
  ).toThrow("Operation 2 (remove)");
});

test("renaming a part takes its connections along; removing it takes its traces", () => {
  const renamed = applyOps(ledBoard(), [
    { op: "set", target: "D1", props: { name: "LED1", color: "green" } },
  ]);
  expect(renamed.elements[1]?.props).toMatchObject({ name: "LED1", color: "green" });
  expect(renamed.elements.find((e) => e.props.name === "T1")?.props.to).toBe(".LED1 > .anode");

  const removed = applyOps(ledBoard(), [{ op: "remove", target: "D1" }]);
  expect(removed.elements.map((e) => e.props.name)).toEqual(["R1", "T2"]);
});

test("a move places a part on the board or in the schematic; null removes a prop", () => {
  const moved = applyOps(ledBoard(), [
    { op: "move", target: "R1", view: "pcb", x: -5.123456, y: 2, rotation: 90, layer: "bottom" },
    { op: "move", target: "R1", view: "schematic", x: 3, y: 1 },
    { op: "set", target: "R1", props: { footprint: null } },
    { op: "board", props: { width: "50mm" } },
  ]);
  expect(moved.elements[0]?.props).toEqual({
    name: "R1",
    resistance: "330",
    pcbX: -5.123,
    pcbY: 2,
    pcbRotation: 90,
    layer: "bottom",
    schX: 3,
    schY: 1,
  });
  expect(moved.board.width).toBe("50mm");
});

test("tscircuit's errors become issues naming the parts they are about", () => {
  const issues = issuesOf(
    [
      {
        type: "pcb_trace_error",
        message: "Trace [.R1 > .pin1 to .D1 > .anode] is not connected",
        center: { x: 1, y: 2 },
      },
      { type: "source_missing_manufacturer_part_number_warning", message: '<led name=".D1" /> is missing' },
      { type: "pcb_smtpad" },
    ],
    ["R1", "D1", "R10"],
  );
  expect(issues).toEqual([
    {
      type: "pcb_trace_error",
      level: "error",
      category: "drc",
      message: "Trace [.R1 > .pin1 to .D1 > .anode] is not connected",
      refs: ["R1", "D1"],
      at: [1, 2],
    },
    {
      type: "source_missing_manufacturer_part_number_warning",
      level: "warning",
      category: "erc",
      message: '<led name=".D1" /> is missing',
      refs: ["D1"],
    },
  ]);
});

let db: ServiceDatabase;
let designs: Designs;
let compiles: BoardSource[];

/** Compiles nothing: what it was given, and a refusal for a resistor without a resistance. */
const standIn: BoardCompiler = {
  async compile(source) {
    compiles.push(source);
    if (source.elements.some((e) => e.type === "resistor" && e.props.resistance === undefined))
      throw new Error("resistance is required");
    return { id: 0, ok: true, circuit: [{ type: "pcb_board" }], schematicSvg: "<svg/>", issues: [], ms: 1 };
  },
  async model() {
    return "Z2xURg==";
  },
  async picture() {
    return { data: "iVBORw==", width: 2, height: 1 };
  },
  async simulate() {
    throw new Error("not in this test");
  },
  async files() {
    return {};
  },
  stop() {},
};

beforeEach(() => {
  db = openDatabase(":memory:");
  designs = new Designs(
    db.designs,
    (id) => id,
    () => {},
  );
  compiles = [];
});
afterEach(() => db.close());

test("a board is a design whose every change is operations saved as the next revision", async () => {
  const boards = new Boards(designs, standIn);
  const id = designs.create(owner, { name: "LED", kind: "board" });
  expect(designs.summary(owner, id).kind).toBe("board");
  const empty = await boards.view(owner, id);
  expect(empty).toMatchObject({ revision: 0, source: emptyBoard() });

  const first = await boards.edit(
    owner,
    {
      designId: id,
      ops: [{ op: "add", element: { type: "resistor", props: { resistance: "1k" } } }],
      summary: "Add R1",
    },
    "agent",
  );
  expect(first.design.revision).toBe(1);
  expect(first.design.revisions[0]).toMatchObject({ source: "agent", summary: "Add R1" });
  expect(first.view.revision).toBe(1);
  expect(parseSource(first.design.text).elements[0]?.props.name).toBe("R1");

  // The view of a revision is kept: reading it again compiles nothing.
  const before = compiles.length;
  await boards.view(owner, id, 1);
  expect(compiles.length).toBe(before);

  // A change that does not compile is refused and writes nothing.
  await expect(
    boards.edit(
      owner,
      { designId: id, ops: [{ op: "set", target: "R1", props: { resistance: null } }] },
      "user",
    ),
  ).rejects.toThrow("resistance is required");
  expect(designs.summary(owner, id).revision).toBe(1);

  // A pane behind the board gets the newer one back.
  const stale = await boards.edit(
    owner,
    { designId: id, baseRevision: 0, ops: [{ op: "move", target: "R1", view: "pcb", x: 1, y: 1 }] },
    "user",
  );
  expect(stale.conflict).toBe(true);
  expect(stale.design.revision).toBe(1);
});

test("boards stay private and are not CAD parts", async () => {
  const boards = new Boards(designs, standIn);
  const board = designs.create(owner, { name: "Private", kind: "board" });
  const part = designs.create(owner, { name: "Box" });
  await expect(boards.view(member, board)).rejects.toThrow("This design no longer exists.");
  await expect(boards.view(owner, part)).rejects.toThrow("not a circuit board");
  expect(await boards.model(owner, board)).toBe("Z2xURg==");
});

test("edits to one board wait for each other, so none is lost", async () => {
  const boards = new Boards(designs, standIn);
  const id = designs.create(owner, { name: "Busy", kind: "board" });
  await Promise.all(
    ["1k", "2k", "3k"].map((r) =>
      boards.edit(
        owner,
        { designId: id, ops: [{ op: "add", element: { type: "resistor", props: { resistance: r } } }] },
        "agent",
      ),
    ),
  );
  const { source } = boards.source(owner, id);
  expect(source.elements.map((e) => e.props.name)).toEqual(["R1", "R2", "R3"]);
});

test("the worker compiles a board with tscircuit: placed, routed, drawn", async () => {
  const compiler = new WorkerCompiler();
  try {
    // A two-pin header brings VCC and GND in, so each net has two ends to route between.
    const powered = applyOps(ledBoard(), [
      { op: "add", element: { type: "pinheader", props: { pinCount: 2, footprint: "pinrow2" } } },
      { op: "connect", from: ".J1 > .pin1", to: "net.VCC" },
      { op: "connect", from: ".J1 > .pin2", to: "net.GND" },
    ]);
    const compiled = await compiler.compile(powered);
    const types = new Set(compiled.circuit?.map((e) => e.type));
    for (const type of ["pcb_board", "pcb_component", "pcb_smtpad", "schematic_component", "source_trace"])
      expect(types.has(type)).toBe(true);
    expect(compiled.schematicSvg).toContain("<svg");
    expect(compiled.issues?.filter((i) => i.level === "error")).toEqual([]);
    // A part without a footprint compiles, and says so.
    const bare = await compiler.compile(
      applyOps(emptyBoard(), [{ op: "add", element: { type: "resistor", props: { resistance: "1k" } } }]),
    );
    expect(bare.issues?.find((i) => i.type === "pcb_missing_footprint_error")?.refs).toEqual(["R1"]);
  } finally {
    compiler.stop();
  }
}, 60_000);

test("every part the palette offers compiles with a footprint", async () => {
  const compiler = new WorkerCompiler();
  try {
    for (const part of BOARD_PARTS) {
      const compiled = await compiler.compile(applyOps(emptyBoard(), [{ op: "add", element: part.element }]));
      const errors = compiled.issues?.filter(
        (i) => i.level === "error" && !i.type.includes("not_connected") && !i.type.includes("trace"),
      );
      expect({ part: part.id, errors }).toEqual({ part: part.id, errors: [] });
    }
  } finally {
    compiler.stop();
  }
}, 120_000);

test("the worker pictures a board for the model and says which pins share a net", async () => {
  const compiler = new WorkerCompiler();
  try {
    const board = applyOps(ledBoard(), [
      { op: "add", element: { type: "pinheader", props: { pinCount: 2, footprint: "pinrow2" } } },
      { op: "connect", from: ".J1 > .pin1", to: "net.VCC" },
      { op: "connect", from: ".J1 > .pin2", to: "net.GND" },
    ]);
    const compiled = await compiler.compile(board);
    expect(netsOf(compiled.circuit ?? [])).toMatchObject({
      VCC: ["R1.pin1", "J1.pin1"],
      GND: ["D1.pin2", "J1.pin2"],
      Net1: ["R1.pin2", "D1.pin1"],
    });
    for (const view of ["schematic", "pcb", "3d"] as const) {
      const picture = await compiler.picture(board, view);
      expect(picture.width).toBe(1200);
      expect(Buffer.from(picture.data, "base64").subarray(1, 4).toString()).toBe("PNG");
    }
  } finally {
    compiler.stop();
  }
}, 120_000);

test("a board's card says what it holds, so recall finds it by parts and nets", async () => {
  const facts = boardFacts({
    source: applyOps(ledBoard(), [
      { op: "set", target: "R1", props: { manufacturerPartNumber: "RC0805-330R" } },
    ]),
    circuit: [
      { type: "pcb_board", width: 40, height: 30, num_layers: 2 },
      { type: "source_component", source_component_id: "a", name: "R1" },
      {
        type: "source_port",
        source_port_id: "p1",
        name: "pin1",
        source_component_id: "a",
        subcircuit_connectivity_map_key: "k",
      },
      {
        type: "source_port",
        source_port_id: "p2",
        name: "pin2",
        source_component_id: "a",
        subcircuit_connectivity_map_key: "k",
      },
      { type: "source_net", name: "VCC", subcircuit_connectivity_map_key: "k" },
    ],
    issues: [{ type: "x_warning", level: "warning", message: "w" }],
  });
  expect(facts).toEqual({
    width: 40,
    height: 30,
    layers: 2,
    parts: [
      { ref: "R1", type: "resistor", value: "330", footprint: "0805", mpn: "RC0805-330R" },
      { ref: "D1", type: "led", value: "red", footprint: "0805" },
    ],
    nets: [{ name: "VCC", pins: 2 }],
    errors: 0,
    warnings: 1,
  });
  const card = designCard(
    {
      id: "b1",
      kind: "board",
      name: "LED",
      description: "5 V LED",
      sharing: "private",
      revision: 4,
      updatedAt: "2026-12-01T10:00:00.000Z",
      ownerName: "Emir",
    },
    { parameters: [], bodies: [], features: [], board: facts },
    [{ text: "R1 470 olsun", authorName: "Emir" }],
  );
  expect(card).toBe(
    [
      'Circuit board "LED" (id b1) by Emir, private, revision 4, last changed 2026-12-01.',
      "5 V LED",
      "Board: 40 × 30 mm, 2 layers, 2 parts, 0 errors, 1 warnings.",
      "Parts: R1 resistor 330 RC0805-330R 0805; D1 led red 0805.",
      "Nets: VCC (2 pins).",
      'Open comments: Emir: "R1 470 olsun".',
    ].join("\n"),
  );
});

test("a comment on a board says what it is pinned to, and its fix request names the board tools", () => {
  const anchor = {
    point: [4, -1, 0] as [number, number, number],
    view: "pcb" as const,
    target: { kind: "pin" as const, ref: "U1.VIN" },
  };
  expect(anchorText(anchor)).toBe("on pin U1.VIN, on the board at (4, -1) mm");
  const message = fixMessage({ id: "b1", name: "LED", kind: "board" }, [
    {
      id: "c1",
      designId: "b1",
      revision: 2,
      anchor,
      text: "Add a 100 nF capacitor here",
      authorUserId: "owner",
      authorName: "Emir",
      status: "open",
      replies: [],
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    },
  ]);
  expect(message).toContain('on the circuit board "LED" (design b1)');
  expect(message).toContain("(on pin U1.VIN, on the board at (4, -1) mm)");
  expect(message).toContain("resolve each comment with pcb_comments");
});
