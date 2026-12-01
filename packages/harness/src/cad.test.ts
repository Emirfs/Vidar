import { expect, test } from "bun:test";
import type { DesignComment, RunEvent } from "@cockpit/protocol";
import {
  type CadAccess,
  type CadCallInput,
  type CadDesignInfo,
  cadTools,
  findCommands,
  mapStep,
} from "./cad.ts";
import type { HarnessTool, ToolContext } from "./tools.ts";

const context = {} as ToolContext;

/** A service with one pane that answers like SolidCraft would, recording every call. */
function fakeAccess(held = false) {
  const calls: { designId: string; call: CadCallInput }[] = [];
  const designs: CadDesignInfo[] = [];
  let revision = 0;
  const notes: string[] = [];
  const comments: DesignComment[] = [
    {
      id: "c1",
      designId: "d1",
      revision: 2,
      anchor: { point: [10, 0, 20], normal: [0, 0, 1], body: "Kutu", face: 3 },
      text: "Make this wall 3 mm",
      authorUserId: "owner",
      authorName: "Emir",
      status: "open",
      replies: [],
      createdAt: "2026-11-30T10:00:00.000Z",
      updatedAt: "2026-11-30T10:00:00.000Z",
    },
  ];
  const access: CadAccess = {
    list: async () => designs,
    create: async ({ name, description }) => {
      const design: CadDesignInfo = {
        id: `d${designs.length + 1}`,
        name,
        description: description ?? "",
        revision: 0,
        ownerName: "Emir",
        sharing: "private",
        updatedAt: "2026-11-30T10:00:00.000Z",
        here: true,
      };
      designs.push(design);
      return design;
    },
    get: async (id) => {
      const found = designs.find((d) => d.id === id);
      if (!found) throw new Error("This design no longer exists.");
      return found;
    },
    describe: async () => {},
    exportTo: async (id, format, path) => {
      notes.push(`export ${id} ${format}`);
      return path ?? `C:/Users/me/Designs/${id}.${format}`;
    },
    importFile: async (path, name) => {
      notes.push(`import ${path}`);
      return access.create({ name: name ?? "Imported" });
    },
    details: async (id) =>
      `Design "${designs.find((d) => d.id === id)?.name}" (id ${id}): Body "Kutu": 60 × 40 × 20 mm.`,
    comments: async () => comments,
    reply: async (id, text) => {
      notes.push(`reply ${id}: ${text}`);
    },
    resolve: async (id, note) => {
      notes.push(`resolve ${id}: ${note}`);
    },
    holds: () => held,
    call: async (designId, call) => {
      calls.push({ designId, call });
      switch (call.op) {
        case "save":
          revision++;
          return { saved: true, revision };
        case "commands":
          return [
            { id: "solid.fillet", label: "Fillet", params: "edges: [...]; radius" },
            { id: "solid.box", label: "Box", params: "length, width, height" },
          ];
        case "capture":
          return { dataUrl: "data:image/png;base64,iVBORw0KGgo=", width: 1280, height: 800 };
        default:
          return { ok: 1 };
      }
    },
  };
  return { access, calls, notes };
}

const byName = (tools: HarnessTool[], name: string) => {
  const tool = tools.find((t) => t.definition.name === name);
  if (!tool) throw new Error(`no ${name}`);
  return tool;
};

test("MCP step names become SolidCraft's engine commands", () => {
  expect(mapStep("measure", { body: "Body1" })).toEqual({
    command: "inspect.measure",
    params: { bodies: ["Body1"] },
  });
  expect(mapStep("set_parameter", { name: "w", value: 40 })).toEqual({
    command: "parameters.change",
    params: { name: "w", expression: "40" },
  });
  expect(mapStep("inspect_design", {})).toEqual({ command: "document.inspect", params: { measure: true } });
  expect(mapStep("undo", {})).toEqual({ command: "edit.undo", params: {} });
  expect(mapStep("solid.box", { length: 1 })).toEqual({ command: "solid.box", params: { length: 1 } });
  expect(() => mapStep("set_parameter", { name: "w" })).toThrow("value or expression");
});

test("commands are found by their words", () => {
  const catalog = [
    { id: "solid.fillet", label: "Fillet", params: "edges, radius" },
    { id: "solid.chamfer", label: "Chamfer", params: "edges, distance" },
    { id: "sketch.circle", label: "Circle", params: "center, radius" },
  ];
  expect(findCommands(catalog, "fillet edges", 5).map((c) => c.id)).toEqual([
    "solid.fillet",
    "solid.chamfer",
  ]);
  expect(findCommands(catalog, "", 5)).toEqual([]);
});

test("a new design opens beside the conversation, and a change is run there and saved with its step", async () => {
  const { access, calls } = fakeAccess();
  const events: RunEvent[] = [];
  const tools = cadTools(access, (event) => events.push(event));
  const design = byName(tools, "cad_design");
  await (await design.prepare({ action: "new", name: "Sensor box" }, context)).run();
  expect(events).toEqual([{ kind: "design", designId: "d1", name: "Sensor box" }]);

  const execute = byName(tools, "cad_execute");
  const box = await execute.prepare(
    { command: "solid.box", params: { length: 40 }, step: "Draw the body" },
    context,
  );
  expect(box.tier).toBe("write");
  const outcome = await box.run();
  expect(outcome.output).toContain("Saved as revision 1.");
  expect(calls.map((c) => c.call)).toEqual([
    { op: "execute", command: "solid.box", params: { length: 40 }, summary: "Draw the body" },
    { op: "save", summary: "Draw the body" },
  ]);
  // The pane is still starting: the app is not asked twice.
  expect(events).toHaveLength(1);

  // Reading saves nothing and needs no approval.
  calls.length = 0;
  const measure = await execute.prepare({ command: "measure", params: {} }, context);
  expect(measure.tier).toBe("read");
  await measure.run();
  expect(calls.map((c) => c.call.op)).toEqual(["execute"]);
});

test("a batch runs as one request and one revision; a picture comes back as an image", async () => {
  const { access, calls } = fakeAccess(true);
  const events: RunEvent[] = [];
  const tools = cadTools(access, (event) => events.push(event));
  await (await byName(tools, "cad_design").prepare({ action: "new", name: "Lid" }, context)).run();
  const batch = await byName(tools, "cad_batch").prepare(
    {
      commands: [
        { command: "set_parameter", params: { name: "w", value: 30 } },
        { command: "solid.box", params: {} },
      ],
      step: "Lid body",
    },
    context,
  );
  await batch.run();
  expect(calls[0]?.call).toEqual({
    op: "request",
    method: "engine.batch",
    params: {
      commands: [
        { command: "parameters.change", params: { name: "w", expression: "30" } },
        { command: "solid.box", params: {} },
      ],
      rollback: true,
    },
    summary: "Lid body",
  });
  expect(calls[1]?.call).toEqual({ op: "save", summary: "Lid body" });
  // Held by a pane: no event beyond the one for the new design.
  expect(events).toHaveLength(1);
  await expect(
    byName(tools, "cad_batch").prepare({ commands: [{ command: "screenshot" }], step: "x" }, context),
  ).rejects.toThrow("is a tool, not a step");

  const shot = await (await byName(tools, "cad_screenshot").prepare({ view: "top" }, context)).run();
  expect(shot.images).toEqual([{ mimeType: "image/png", data: "iVBORw0KGgo=" }]);
  expect(calls.at(-2)?.call).toEqual({
    op: "request",
    method: "ui.view",
    params: { view: "top", animate: false },
  });
});

test("without an open design the tools say what to do; the guides are SolidCraft's own", async () => {
  const { access } = fakeAccess();
  const tools = cadTools(access, () => {});
  const run = await byName(tools, "cad_execute").prepare({ command: "solid.box" }, context);
  await expect(run.run()).rejects.toThrow("call cad_design with new or open first");
  const guide = await (await byName(tools, "cad_guide").prepare({ guide: "modeling" }, context)).run();
  expect(guide.output).toContain("SolidCraft modeling");
  const reference = await (
    await byName(tools, "cad_guide").prepare({ guide: "modeling", part: "reference" }, context)
  ).run();
  expect(reference.ok).toBe(true);
  await (await byName(tools, "cad_design").prepare({ action: "new", name: "Part" }, context)).run();
  const found = await (await byName(tools, "cad_find_commands").prepare({ query: "fillet" }, context)).run();
  expect(found.output.split("\n")[0]).toBe("solid.fillet (Fillet)");
});

test("comments are read with where they are pinned, and resolved with what was done", async () => {
  const { access, notes } = fakeAccess(true);
  const tools = cadTools(access, () => {});
  await (await byName(tools, "cad_design").prepare({ action: "new", name: "Box" }, context)).run();
  const list = await (await byName(tools, "cad_comments").prepare({ action: "list" }, context)).run();
  expect(list.output).toBe(
    'c1 · Emir: "Make this wall 3 mm" (at (10, 0, 20) mm, body "Kutu", face 3, normal (0, 0, 1), written on revision 2)',
  );
  const resolve = await byName(tools, "cad_comments").prepare(
    { action: "resolve", comment: "c1", text: "Wall made 3 mm" },
    context,
  );
  expect(resolve.tier).toBe("write");
  await resolve.run();
  expect(notes).toEqual(["resolve c1: Wall made 3 mm"]);
  await expect(
    byName(tools, "cad_comments").prepare({ action: "resolve", comment: "c1" }, context),
  ).rejects.toThrow("resolve needs comment and text.");
});

test("designs are found by words and read without opening them", async () => {
  const { access, calls } = fakeAccess();
  const asked: (string | undefined)[] = [];
  const list = access.list;
  access.list = async (query) => {
    asked.push(query);
    return list(query);
  };
  const tools = cadTools(access, () => {});
  await (await byName(tools, "cad_design").prepare({ action: "new", name: "Sensör kutusu" }, context)).run();
  const found = await (
    await byName(tools, "cad_design").prepare(
      { action: "list", query: "sensör kutusunun delikleri" },
      context,
    )
  ).run();
  expect(asked).toEqual(["sensör kutusunun delikleri"]);
  expect(found.output).toContain("Sensör kutusu");
  const details = await (
    await byName(tools, "cad_design").prepare({ action: "details", design: "d1" }, context)
  ).run();
  expect(details.output).toContain("60 × 40 × 20 mm");
  // Reading details needs no pane.
  expect(calls).toEqual([]);
});

test("a design is exported to a file and a file is brought in as a design", async () => {
  const { access, notes } = fakeAccess(true);
  const events: RunEvent[] = [];
  const tools = cadTools(access, (event) => events.push(event));
  const writes: string[] = [];
  const ctx = {
    root: "C:/work",
    beforeWrite: async (path: string) => void writes.push(path),
  } as unknown as ToolContext;
  await (await byName(tools, "cad_design").prepare({ action: "new", name: "Lid" }, context)).run();
  const exported = await byName(tools, "cad_export").prepare({ format: "step", path: "out/lid.step" }, ctx);
  expect(exported.summary).toContain("STEP");
  expect((await exported.run()).output).toMatch(/^Wrote .*lid\.step\.$/);
  expect(writes).toHaveLength(1);
  await expect(byName(tools, "cad_export").prepare({ format: "dwg" }, ctx)).rejects.toThrow(
    "format is one of",
  );
  const imported = await (
    await byName(tools, "cad_import").prepare({ path: "board.kicad_pcb", name: "Board" }, ctx)
  ).run();
  expect(imported.output).toContain('"Board"');
  expect(notes.at(-1)).toMatch(/^import .*board\.kicad_pcb$/);
  // The imported design opens beside the conversation.
  expect(events.at(-1)).toMatchObject({ kind: "design", name: "Board" });
});
