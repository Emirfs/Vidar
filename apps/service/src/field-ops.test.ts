import { beforeEach, expect, test } from "bun:test";
import type { BotRole, Task } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { BY_USER, FieldManager } from "./field.ts";
import { FieldOps, STOCK_RULE } from "./field-ops.ts";
import type { NewInboxItem } from "./inbox.ts";

let db: ServiceDatabase;
let field: FieldManager;
let ops: FieldOps;
let cards: Task[];
let inbox: { item: NewInboxItem; userId: string }[];
let notified: { botId: string; text: string }[];
let now: number;
const bots = [
  {
    id: "ops",
    name: "Field operations",
    handle: "fieldops",
    role: "field_ops" as BotRole,
    enabled: true,
    paused: false,
    model: "m",
  },
  {
    id: "lead",
    name: "Lead",
    handle: "lead",
    role: "lead" as BotRole,
    enabled: true,
    paused: false,
    model: "m",
  },
];
const users = [
  { id: "owner", name: "Owner" },
  { id: "u-ali", name: "Ali" },
];

beforeEach(() => {
  db = openDatabase(":memory:");
  now = Date.parse("2026-11-27T12:00:00.000Z");
  cards = [];
  inbox = [];
  notified = [];
  field = new FieldManager({
    db,
    devices: { list: () => [], get: () => undefined },
    inbox: { add: () => {} },
    bots: { list: () => bots.map((b) => ({ id: b.id, name: b.name, handle: b.handle })), assign: () => {} },
    changed: () => {},
    now: () => now,
  });
  ops = new FieldOps({
    db,
    field,
    devices: { list: () => [], get: () => undefined },
    tasks: { set: (task) => cards.push(task) },
    inbox: { add: (item, userId) => inbox.push({ item, userId }) },
    users: () => users,
    bots: { list: () => bots, notify: (botId, text) => notified.push({ botId, text }) },
    changed: () => {},
    now: () => now,
  });
  db.saveSite({
    id: "s1",
    name: "North",
    customer: "Acme",
    address: "1 Main St",
    contact: "",
    notes: "",
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  });
});

test("a work order goes on the board and into its technician's inbox, and the incident waits for it", () => {
  const { incident } = field.open({ title: "Box offline", severity: "warning", by: BY_USER, siteId: "s1" });
  const tools = ops.tools("@fieldops");
  const order = tools.saveWorkOrder({
    title: "Replace the box",
    site: "north",
    technician: "Ali",
    incident: incident.id,
    symptom: "Offline since yesterday",
    steps: "1. Check the power\n2. Swap the box",
    parts: ["Spare box"],
  });
  expect(order?.status).toBe("open");
  expect(order?.siteId).toBe("s1");
  expect(order?.technicianId).toBe("u-ali");
  // One card, assigned to the technician, with the site's address.
  expect(cards).toHaveLength(1);
  expect(cards[0]?.assigneeId).toBe("u-ali");
  expect(cards[0]?.status).toBe("todo");
  expect(cards[0]?.description).toContain("1 Main St");
  expect(inbox.map((i) => i.userId)).toEqual(["u-ali"]);
  expect(field.openIncidents().find((i) => i.id === incident.id)?.status).toBe("waiting");
  // Unknown people and sites are named back.
  expect(() => tools.saveWorkOrder({ title: "x", technician: "Nobody" })).toThrow(/Ali/);
  expect(() => tools.saveWorkOrder({ title: "x", site: "South" })).toThrow(/No site/);
});

test("the technician's report wakes the incident's bot, and Done on the board finishes an order", () => {
  const { incident } = field.open({ title: "Box offline", severity: "warning", by: BY_USER });
  field.update(incident.id, { botId: "lead", by: BY_USER });
  const id = ops.saveOrder(
    {
      kind: "visit",
      title: "Fix it",
      symptom: "",
      steps: "",
      parts: [],
      incidentId: incident.id,
      technicianId: "u-ali",
    },
    BY_USER,
  );
  expect(() => ops.report(id, { status: "done" }, "Ali")).toThrow(/found/);
  ops.report(id, { status: "scheduled", visitAt: "2026-11-28T09:00:00.000Z" }, "Ali");
  expect(cards.at(-1)?.status).toBe("in_progress");
  ops.report(id, { status: "done", result: "Loose power cable, fixed." }, "Ali");
  expect(db.getWorkOrder(id)?.status).toBe("done");
  expect(cards.at(-1)?.status).toBe("review");
  expect(notified.at(-1)?.botId).toBe("lead");
  expect(notified.at(-1)?.text).toContain("Loose power cable");
  expect(() => ops.report(id, { status: "cancelled" }, "Ali")).toThrow(/already/);

  // A second order, finished by moving its card to Done; the field operations bot hears it.
  const second = ops.saveOrder(
    { kind: "install", title: "New box", symptom: "", steps: "", parts: [] },
    BY_USER,
  );
  const card = cards.at(-1) as Task;
  ops.cardSaved({ ...card, status: "done" }, card);
  expect(db.getWorkOrder(second)?.status).toBe("done");
  expect(notified.at(-1)?.botId).toBe("ops");
});

test("customer notices are drafts until the owner decides; the drafting bot hears the decision", () => {
  const tools = ops.tools("@fieldops");
  const notice = tools.draftNotice({
    channel: "whatsapp",
    to: "+1 555 0100",
    body: "We are fixing it.",
    site: "North",
  });
  expect(notice.status).toBe("draft");
  expect(notice.siteId).toBe("s1");
  expect(inbox.at(-1)?.item.kind).toBe("notice");
  expect(inbox.at(-1)?.userId).toBe("owner");
  // A draft a client could not read back is refused, not stored.
  expect(() => tools.draftNotice({ channel: "email", to: "a", body: "x" })).toThrow(/to/);
  expect(() => ops.decide(notice.id, { status: "sent" })).toThrow(/Approve/);
  const approved = ops.decide(notice.id, { status: "approved", body: "We are fixing it today." });
  expect(approved.body).toBe("We are fixing it today.");
  expect(notified.at(-1)).toMatchObject({ botId: "ops" });
  expect(FieldOps.sendLink(approved)).toBe(
    `https://wa.me/15550100?text=${encodeURIComponent("We are fixing it today.")}`,
  );
  ops.decide(notice.id, { status: "sent" });
  expect(() => ops.decide(notice.id, { status: "rejected" })).toThrow(/sent already/);
  expect(FieldOps.sendLink({ ...approved, channel: "email", to: "a@example.com", subject: "Outage" })).toBe(
    `mailto:a@example.com?subject=Outage&body=${encodeURIComponent("We are fixing it today.")}`,
  );
});

test("stock below its minimum opens one incident for the field operations bot; restocking resolves it", () => {
  const id = ops.saveStock({
    name: "Spare box",
    kind: "box",
    quantity: 2,
    minimum: 1,
    location: "Shelf A",
    notes: "",
  });
  const open = () => field.openIncidents().filter((i) => i.rule === STOCK_RULE);
  expect(open()).toHaveLength(0);
  const tools = ops.tools("@fieldops");
  tools.adjustStock("spare box", -1, "North visit");
  tools.adjustStock(id, -1, "South visit");
  expect(open()).toHaveLength(1);
  expect(open()[0]?.severity).toBe("critical");
  expect(open()[0]?.botId).toBe("ops");
  expect(() => tools.adjustStock("Spare box", -1)).toThrow(/Only 0/);
  // A second low item is its own incident.
  ops.saveStock({ name: "Antenna", kind: "part", quantity: 0, minimum: 2, location: "", notes: "" });
  expect(open()).toHaveLength(2);
  tools.adjustStock("Spare box", 3, "Delivered");
  expect(open().map((i) => i.title)).toEqual(["Stock low: Antenna"]);
  expect(db.listStock().find((i) => i.id === id)?.notes).toContain("+3 Delivered");
});
