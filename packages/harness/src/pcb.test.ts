import { expect, test } from "bun:test";
import {
  type BoardOp,
  type BoardSource,
  emptyBoard,
  type LibraryPart,
  type RunEvent,
} from "@cockpit/protocol";
import { type BoardAccess, type BoardInfo, type BoardState, describeBoard, pcbTools } from "./pcb.ts";
import type { HarnessTool, ToolContext } from "./tools.ts";

const context = {} as ToolContext;
const byName = (tools: HarnessTool[], name: string) => {
  const tool = tools.find((t) => t.definition.name === name);
  if (!tool) throw new Error(`no ${name}`);
  return tool;
};

const LIBRARY_PART: LibraryPart = {
  id: "p1",
  name: "AMS1117-3.3",
  description: "LDO",
  manufacturer: "AMS",
  package: "SOT-223",
  source: "jlc",
  sourceId: "C6186",
  element: {
    type: "chip",
    props: { manufacturerPartNumber: "AMS1117-3.3" },
    children: [{ type: "footprint", props: {}, children: [] }],
  },
  image: true,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

/** A service holding boards in memory: edits append what they add, as the real one would. */
function fakeAccess() {
  const boards: BoardInfo[] = [];
  const sources = new Map<string, BoardSource>();
  const edits: { id: string; ops: BoardOp[]; step: string }[] = [];
  const resolved: string[] = [];
  const linked: string[] = [];
  const state = (id: string): BoardState => ({
    revision: edits.filter((e) => e.id === id).length,
    source: sources.get(id) ?? emptyBoard(),
    nets: { GND: ["R1.pin2", "J1.pin2"] },
    problems: [{ level: "warning", message: "R1 has no manufacturer part number" }],
    ms: 120,
  });
  const access: BoardAccess = {
    list: async () => boards,
    details: async (id) => `Board ${id}`,
    create: async ({ name, description }) => {
      const board: BoardInfo = {
        id: `b${boards.length + 1}`,
        name,
        description: description ?? "",
        revision: 0,
        ownerName: "Emir",
        sharing: "private",
        updatedAt: "2026-12-01T10:00:00.000Z",
        here: true,
      };
      boards.push(board);
      return board;
    },
    get: async (id) => {
      const found = boards.find((b) => b.id === id);
      if (!found) throw new Error("This design no longer exists.");
      return found;
    },
    describe: async () => {},
    read: async (id) => state(id),
    edit: async (id, ops, step) => {
      edits.push({ id, ops, step });
      const source = sources.get(id) ?? emptyBoard();
      const added = ops.flatMap((op) => (op.op === "add" ? [op.element] : []));
      sources.set(id, { ...source, elements: [...source.elements, ...added] });
      return state(id);
    },
    picture: async () => ({ data: "iVBORw0KGgo=", width: 1200, height: 800 }),
    simulate: async (_id, setup) => ({
      text: `Net voltages:
- V5: 5 V (${setup.analysis}, ${setup.supplies?.map((s) => `${s.net} ${s.voltage} V`).join(", ")})`,
      ...(setup.analysis === "tran" ? { picture: { data: "iVBORw0KGgo=", width: 1100, height: 560 } } : {}),
    }),
    comments: async () => [
      {
        id: "c1",
        designId: "b1",
        revision: 3,
        anchor: { point: [4.2, -1, 0], view: "pcb", target: { kind: "part", ref: "R1" } },
        text: "Bu direnci 470 Ω yap",
        authorUserId: "owner",
        authorName: "Emir",
        status: "open",
        replies: [],
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ],
    reply: async () => {},
    files: {
      export: async (id, format, folder) => folder ?? `C:/Users/me/Boards/${id}-${format}`,
      kicadCheck: async () => [
        { level: "warning", category: "drc", message: "KiCad DRC: Silkscreen overlap" },
      ],
      importKicad: async (path, name) => {
        const board: BoardInfo = {
          id: `b${boards.length + 1}`,
          name: name ?? path,
          description: "",
          revision: 1,
          ownerName: "Emir",
          sharing: "private",
          updatedAt: "2026-12-01T10:00:00.000Z",
          here: true,
        };
        boards.push(board);
        return board;
      },
    },
    parts: {
      search: async (query, source) => [
        { source, sourceId: "C6186", name: "AMS1117-3.3", description: query, package: "SOT-223", stock: 5 },
      ],
      import: async (source, sourceId) => ({ ...LIBRARY_PART, source, sourceId }),
      list: async () => [LIBRARY_PART],
      get: async () => LIBRARY_PART,
      makeModel: async () => ({ designId: "d9", name: "AMS1117-3.3 3D model" }),
      linkModel: async (partId, designId) => {
        linked.push(`${partId} ← ${designId}`);
      },
    },
    resolve: async (id, note) => {
      resolved.push(`${id}: ${note}`);
    },
  };
  return { access, edits, resolved, linked };
}

test("a new board opens beside the conversation and each edit is one named step", async () => {
  const events: RunEvent[] = [];
  const { access, edits } = fakeAccess();
  const tools = pcbTools(access, (event) => events.push(event));
  const made = await (
    await byName(tools, "pcb_board").prepare({ action: "new", name: "LED" }, context)
  ).run();
  expect(made.output).toContain('Board b1 "LED" is open in the board pane');
  expect(events).toEqual([{ kind: "design", designId: "b1", name: "LED" }]);

  const edit = await byName(tools, "pcb_edit").prepare(
    {
      ops: [
        {
          op: "add",
          element: { type: "resistor", props: { name: "R1", resistance: "330", footprint: "0603" } },
        },
      ],
      step: "Akım direnci",
    },
    context,
  );
  expect(edit.summary).toBe("Board: Akım direnci (1 change)");
  const result = await edit.run();
  expect(result.output).toContain("Saved as revision 1");
  expect(result.output).toContain("Added: R1.");
  expect(edits[0]?.step).toBe("Akım direnci");
});

test("operations are checked before anything is sent", async () => {
  const { access, edits } = fakeAccess();
  const tools = pcbTools(access, () => {});
  await expect(
    byName(tools, "pcb_edit").prepare({ ops: [{ op: "wire", from: "a" }], step: "x" }, context),
  ).rejects.toThrow("Operation 1 is not a board operation");
  await expect(
    byName(tools, "pcb_edit").prepare(
      { ops: [{ op: "add", element: { type: "spaceship", props: {} } }], step: "x" },
      context,
    ),
  ).rejects.toThrow("element.type");
  const run = await byName(tools, "pcb_edit").prepare(
    { ops: [{ op: "remove", target: "R1" }], step: "x" },
    context,
  );
  await expect(run.run()).rejects.toThrow("call pcb_board with new or open first");
  expect(edits).toEqual([]);
});

test("the agent reads parts, connections, nets and problems, and sees pictures", async () => {
  const { access } = fakeAccess();
  const tools = pcbTools(access, () => {});
  await (await byName(tools, "pcb_board").prepare({ action: "new", name: "LED" }, context)).run();
  await (
    await byName(tools, "pcb_edit").prepare(
      {
        ops: [
          { op: "add", element: { type: "resistor", props: { name: "R1", resistance: "330" } } },
          {
            op: "add",
            element: { type: "trace", props: { name: "T1", from: ".R1 > .pin2", to: "net.GND" } },
          },
        ],
        step: "R1",
      },
      context,
    )
  ).run();
  const read = await (await byName(tools, "pcb_read").prepare({}, context)).run();
  expect(read.output).toContain("- R1 resistor: resistance=330");
  expect(read.output).toContain("- T1: .R1 > .pin2 → net.GND");
  expect(read.output).toContain("- GND: R1.pin2, J1.pin2");
  expect(read.output).toContain("No errors.");
  const picture = await (await byName(tools, "pcb_view").prepare({ view: "pcb" }, context)).run();
  expect(picture.images).toEqual([{ mimeType: "image/png", data: "iVBORw0KGgo=" }]);
  const guide = await (await byName(tools, "pcb_guide").prepare({}, context)).run();
  expect(guide.output).toContain("# Writing circuit boards");
  expect(guide.output).toContain("Voltage regulator (3 pins)");
});

test("an empty board reads as such", () => {
  expect(describeBoard({ revision: 0, source: emptyBoard(), nets: {}, problems: [], ms: 5 })).toBe(
    "Revision 0, compiled in 5 ms. Board: width=40mm, height=30mm.\nNo parts yet.\nNo errors.",
  );
});

test("comments read with what they are pinned to, and the agent resolves them", async () => {
  const { access, resolved } = fakeAccess();
  const tools = pcbTools(access, () => {});
  await (await byName(tools, "pcb_board").prepare({ action: "new", name: "LED" }, context)).run();
  const list = await (await byName(tools, "pcb_comments").prepare({ action: "list" }, context)).run();
  expect(list.output).toBe(
    'c1 · Emir: "Bu direnci 470 Ω yap" (on part R1 in the layout at (4.2, -1), written on revision 3)',
  );
  await (
    await byName(tools, "pcb_comments").prepare(
      { action: "resolve", comment: "c1", text: "R1 470 Ω oldu" },
      context,
    )
  ).run();
  expect(resolved).toEqual(["c1: R1 470 Ω oldu"]);
});

test("a simulation is checked before it runs, and over time it comes with a chart", async () => {
  const { access } = fakeAccess();
  const tools = pcbTools(access, () => {});
  await (await byName(tools, "pcb_board").prepare({ action: "new", name: "LED" }, context)).run();
  await expect(byName(tools, "pcb_simulate").prepare({ analysis: "spice" }, context)).rejects.toThrow(
    "Not a simulation: analysis",
  );
  const op = await (
    await byName(tools, "pcb_simulate").prepare(
      { analysis: "op", supplies: [{ net: "VIN", voltage: 9 }] },
      context,
    )
  ).run();
  expect(op.output).toBe("Net voltages:\n- V5: 5 V (op, VIN 9 V)");
  expect(op.images).toBeUndefined();
  const tran = await (
    await byName(tools, "pcb_simulate").prepare(
      { analysis: "tran", signal: { net: "VIN", kind: "step", amplitude: 9 }, stop: 0.002 },
      context,
    )
  ).run();
  expect(tran.images?.[0]?.mimeType).toBe("image/png");
});

test("parts are found, brought in, and a missing 3D model is made in the CAD workspace", async () => {
  const events: RunEvent[] = [];
  const { access, linked } = fakeAccess();
  const tools = pcbTools(access, (event) => events.push(event));
  const found = await (
    await byName(tools, "pcb_part").prepare({ action: "search", query: "AMS1117", source: "jlc" }, context)
  ).run();
  expect(found.output).toBe("jlc C6186 · AMS1117-3.3 · SOT-223 · AMS1117 · stock 5");
  const brought = await (
    await byName(tools, "pcb_part").prepare({ action: "import", source: "jlc", id: "C6186" }, context)
  ).run();
  expect(brought.output).toBe(
    "In the library: p1 · AMS1117-3.3 (AMS) · SOT-223 · jlc C6186 · footprint · no 3D model · photo.",
  );
  const made = await (
    await byName(tools, "pcb_part").prepare({ action: "make_model", part: "p1" }, context)
  ).run();
  expect(made.output).toContain("cad_design open d9");
  expect(events).toEqual([{ kind: "design", designId: "d9", name: "AMS1117-3.3 3D model" }]);
  await (
    await byName(tools, "pcb_part").prepare({ action: "link_model", part: "p1", design: "d9" }, context)
  ).run();
  expect(linked).toEqual(["p1 ← d9"]);
  await expect(
    byName(tools, "pcb_part").prepare({ action: "import", source: "ebay", id: "x" }, context),
  ).rejects.toThrow("import needs source");
});

test("a board's files are written, checked with KiCad, and KiCad's boards come in", async () => {
  const events: RunEvent[] = [];
  const { access } = fakeAccess();
  const tools = pcbTools(access, (event) => events.push(event));
  const ctx = { root: "C:/work", beforeWrite: async () => {} } as unknown as ToolContext;
  await (await byName(tools, "pcb_board").prepare({ action: "new", name: "LED" }, context)).run();
  const gerber = await (
    await byName(tools, "pcb_files").prepare({ action: "export", format: "gerber" }, ctx)
  ).run();
  expect(gerber.output).toBe('Wrote the gerber files of "LED" to C:/Users/me/Boards/b1-gerber.');
  const kicad = await (await byName(tools, "pcb_files").prepare({ action: "kicad_check" }, ctx)).run();
  expect(kicad.output).toBe("- warning: KiCad DRC: Silkscreen overlap");
  const brought = await (
    await byName(tools, "pcb_files").prepare(
      { action: "import", path: "old/power.kicad_pcb", name: "Power" },
      ctx,
    )
  ).run();
  expect(brought.output).toContain('Board b2 "Power" was made from');
  expect(events.at(-1)).toEqual({ kind: "design", designId: "b2", name: "Power" });
  await expect(byName(tools, "pcb_files").prepare({ action: "export", format: "pdf" }, ctx)).rejects.toThrow(
    "export needs format",
  );
});
