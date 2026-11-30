import { expect, test } from "bun:test";
import { type FieldAccess, fieldTools } from "./field.ts";
import { ToolError } from "./paths.ts";
import type { HarnessTool, ToolContext } from "./tools.ts";

const saved: Record<string, unknown>[] = [];
const drafted: Record<string, unknown>[] = [];
const adjusted: unknown[][] = [];
const unused = () => {
  throw new Error("not used here");
};
const access = {
  sites: unused,
  site: unused,
  saveSite: unused,
  box: unused,
  setBox: unused,
  history: unused,
  incidents: unused,
  incident: unused,
  openIncident: unused,
  updateIncident: unused,
  maintenance: unused,
  startMaintenance: unused,
  endMaintenance: unused,
  workOrders: () => [{ id: "w1" }],
  technicians: () => [{ id: "u1", name: "Ali" }],
  saveWorkOrder: (fields: Record<string, unknown>) => {
    saved.push(fields);
    return { id: "w2", ...fields };
  },
  notices: () => [],
  draftNotice: (fields: Record<string, unknown>) => {
    drafted.push(fields);
    return { id: "n1", status: "draft" };
  },
  stock: () => [],
  adjustStock: (...args: unknown[]) => {
    adjusted.push(args);
    if (args[0] === "gone") throw new Error('No stock item called "gone".');
    return { name: args[0] };
  },
} as unknown as FieldAccess;
const context = {} as ToolContext;
const tool = (name: string, given: FieldAccess = access) =>
  fieldTools(given).find((t) => t.definition.name === name) as HarnessTool;

test("work_order lists orders with the technicians, and saves only the fields given", async () => {
  const list = await (await tool("work_order").prepare({}, context)).run();
  expect(JSON.parse((list as { output: string }).output)).toEqual({
    workOrders: [{ id: "w1" }],
    technicians: [{ id: "u1", name: "Ali" }],
  });
  await expect(tool("work_order").prepare({ op: "save", steps: "x" }, context)).rejects.toThrow(
    "needs a title",
  );
  await expect(
    tool("work_order").prepare({ op: "save", title: "x", kind: "repair" }, context),
  ).rejects.toThrow(ToolError);
  const save = await tool("work_order").prepare(
    {
      op: "save",
      title: "Swap the box",
      site: "North",
      technician: "Ali",
      parts: ["Spare box", 3],
      visit_at: "2026-11-28T09:00:00Z",
    },
    context,
  );
  await save.run();
  expect(saved.at(-1)).toEqual({
    title: "Swap the box",
    site: "North",
    technician: "Ali",
    parts: ["Spare box"],
    visitAt: "2026-11-28T09:00:00Z",
  });
});

test("customer_notice only drafts, and needs a channel, a recipient and a text", async () => {
  await expect(tool("customer_notice").prepare({ op: "draft", to: "x", body: "y" }, context)).rejects.toThrow(
    "channel",
  );
  await expect(
    tool("customer_notice").prepare({ op: "draft", channel: "email", to: " ", body: "y" }, context),
  ).rejects.toThrow("to and body");
  await expect(tool("customer_notice").prepare({ op: "send" }, context)).rejects.toThrow("op is one of");
  const draft = await tool("customer_notice").prepare(
    { op: "draft", channel: "whatsapp", to: "+1 555", body: "Fixed today.", site: "North" },
    context,
  );
  await draft.run();
  expect(drafted.at(-1)).toEqual({ channel: "whatsapp", to: "+1 555", body: "Fixed today.", site: "North" });
});

test("stock adjusts by whole numbers and names a missing item back to the model", async () => {
  await expect(tool("stock").prepare({ op: "adjust", item: "box", delta: 0 }, context)).rejects.toThrow(
    "whole",
  );
  await expect(tool("stock").prepare({ op: "adjust", item: "box", delta: 1.5 }, context)).rejects.toThrow(
    "whole",
  );
  await (await tool("stock").prepare({ op: "adjust", item: "box", delta: -1, note: "North" }, context)).run();
  expect(adjusted.at(-1)).toEqual(["box", -1, "North"]);
  const missing = await tool("stock").prepare({ op: "adjust", item: "gone", delta: 1 }, context);
  await expect(missing.run()).rejects.toThrow("gone");
});

test("the tools say so where field operations are not reachable", async () => {
  const bare = {
    ...access,
    workOrders: undefined,
    draftNotice: undefined,
    adjustStock: undefined,
  } as FieldAccess;
  await expect(tool("work_order", bare).prepare({}, context)).rejects.toThrow("not reachable");
  await expect(
    tool("customer_notice", bare).prepare({ op: "draft", channel: "email", to: "a@b.c", body: "x" }, context),
  ).rejects.toThrow("not reachable");
  await expect(tool("stock", bare).prepare({ op: "adjust", item: "a", delta: 1 }, context)).rejects.toThrow(
    "not reachable",
  );
});

test("report reads the counted facts for 1 to 30 days and publishes a report's words", async () => {
  const published: unknown[][] = [];
  const withReports = {
    ...access,
    reportFacts: (days: number) => ({ days }),
    publishReport: (id: string, text: string) => {
      published.push([id, text]);
      return { id };
    },
  } as FieldAccess;
  const facts = await (await tool("report", withReports).prepare({ days: 7 }, context)).run();
  expect(JSON.parse((facts as { output: string }).output)).toEqual({ days: 7 });
  await expect(tool("report", withReports).prepare({ days: 90 }, context)).rejects.toThrow("1 to 30");
  await expect(
    tool("report", withReports).prepare({ op: "publish", id: "r1", text: " " }, context),
  ).rejects.toThrow("text");
  await (
    await tool("report", withReports).prepare({ op: "publish", id: "r1", text: "All quiet." }, context)
  ).run();
  expect(published).toEqual([["r1", "All quiet."]]);
  await expect(tool("report").prepare({}, context)).rejects.toThrow("not reachable");
});
