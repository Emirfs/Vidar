import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  DEFAULT_FIELD_SETTINGS,
  DEFAULT_INFRA_SETTINGS,
  DEVICE_EVENTS_KEPT,
  type Incident,
} from "@cockpit/protocol";
import { type EspDeviceRow, openDatabase, type ServiceDatabase } from "./db.ts";
import { BY_USER, FieldManager, SAMPLE_EVERY_MS } from "./field.ts";
import type { NewInboxItem } from "./inbox.ts";

let db: ServiceDatabase;
let field: FieldManager;
let now: number;
let inbox: NewInboxItem[];
let assigned: { botId: string; incident: Incident }[];
const devices: EspDeviceRow[] = [
  {
    id: "fa-1",
    label: "Klima",
    aliases: ["ac"],
    createdAt: "2026-11-01T00:00:00.000Z",
    online: true,
    topics: {},
  } as EspDeviceRow,
  {
    id: "fa-2",
    label: "Test box",
    aliases: [],
    createdAt: "2026-11-01T00:00:00.000Z",
    online: false,
    topics: {},
  } as EspDeviceRow,
];
const bots = [{ id: "b-tech", name: "Field technician", handle: "tech" }];

beforeEach(() => {
  db = openDatabase(":memory:");
  now = Date.parse("2026-11-27T10:00:00.000Z");
  inbox = [];
  assigned = [];
  field = new FieldManager({
    db,
    devices: { list: () => devices, get: (id) => devices.find((d) => d.id === id) },
    inbox: { add: (item) => inbox.push(item) },
    bots: { list: () => bots, assign: (botId, incident) => assigned.push({ botId, incident }) },
    changed: () => {},
    now: () => now,
  });
});

afterEach(() => db.close());

const at = () => new Date(now).toISOString();

test("a box's events are kept, heartbeats only as a sample every 15 minutes, the newest 2000 per box", () => {
  field.record("fa-1", { name: "heartbeat", at: at(), data: { rssi: -61, uptime_ms: 1000 } });
  now += 60_000;
  field.record("fa-1", { name: "heartbeat", at: at(), data: { rssi: -62 } });
  field.record("fa-1", { name: "offline", at: at(), data: { silentMs: 150_000 } });
  now += SAMPLE_EVERY_MS;
  field.record("fa-1", { name: "heartbeat", at: at(), data: { rssi: -70 } });
  expect(field.history("fa-1", 10).map((r) => `${r.kind}:${r.name}`)).toEqual([
    "sample:sample",
    "event:offline",
    "sample:sample",
  ]);
  expect(field.history("fa-1", 10)[0]?.data).toEqual({ rssi: -70 });

  for (let i = 0; i < DEVICE_EVENTS_KEPT + 5; i++)
    db.addDeviceEvent({ deviceId: "fa-2", at: at(), name: `e${i}`, kind: "event", data: {} });
  const kept = field.history("fa-2", 5_000);
  expect(kept).toHaveLength(DEVICE_EVENTS_KEPT);
  expect(kept[0]?.name).toBe(`e${DEVICE_EVENTS_KEPT + 4}`);
  // The other box's history is untouched.
  expect(field.history("fa-1", 10)).toHaveLength(3);
});

test("the same problem is counted again instead of opened twice, and getting worse reaches the inbox", () => {
  const access = field.access("@tech", "b-tech");
  const first = access.openIncident({
    title: "Klima keeps dropping",
    severity: "warning",
    box: "klima",
    rule: "flapping",
  });
  expect(first.created).toBe(true);
  expect(inbox).toEqual([
    {
      kind: "incident",
      tone: "warning",
      title: "Incident: Klima keeps dropping",
      detail: "Klima",
      incidentId: String(first.incident.id),
    },
  ]);
  const again = access.openIncident({
    title: "Klima keeps dropping",
    severity: "critical",
    box: "ac",
    rule: "flapping",
    evidence: "5 drops in an hour",
  });
  expect(again.created).toBe(false);
  expect(again.incident).toMatchObject({ id: first.incident.id, count: 2, severity: "critical" });
  expect(inbox.at(-1)).toMatchObject({
    tone: "failed",
    title: "Incident is critical now: Klima keeps dropping",
  });
  // Info is kept quietly.
  access.openIncident({ title: "Signal a bit low", severity: "info", box: "Test box" });
  expect(inbox).toHaveLength(2);
});

test("a box or site in maintenance raises nothing from the bots, but the owner can still open one", () => {
  const siteId = field.saveSite({
    name: "North plant",
    customer: "ACME",
    address: "",
    contact: "",
    notes: "",
  });
  field.setBox({ deviceId: "fa-1", siteId, system: "MHI VRF" });
  const access = field.access("@tech", "b-tech");
  const window = access.startMaintenance("North plant", 2, "filter change");
  expect(window).toMatchObject({ title: "North plant", by: "@tech", target: { kind: "site", id: siteId } });
  expect(field.maintenanceOf({ deviceId: "fa-1" })?.reason).toBe("filter change");
  expect(() => access.openIncident({ title: "Klima offline", severity: "warning", box: "Klima" })).toThrow(
    "North plant is in maintenance",
  );
  expect(
    field.open({ title: "Check the filter", severity: "info", deviceId: "fa-1", by: BY_USER }).created,
  ).toBe(true);
  // The window ends by itself.
  now += 2 * 60 * 60_000 + 1;
  expect(field.maintenanceOf({ deviceId: "fa-1" })).toBeUndefined();
  expect(access.openIncident({ title: "Klima offline", severity: "warning", box: "Klima" }).created).toBe(
    true,
  );
});

test("an incident handed to a bot wakes it, its log names who did what, and resolving it reaches the inbox", () => {
  const { incident } = field.open({
    title: "Box offline",
    severity: "warning",
    deviceId: "fa-2",
    by: BY_USER,
  });
  field.update(incident.id, { botId: "b-tech", by: BY_USER });
  expect(assigned.map((a) => a.botId)).toEqual(["b-tech"]);
  expect(field.assigned("b-tech").map((i) => i.id)).toEqual([incident.id]);

  const access = field.access("@tech", "b-tech");
  access.updateIncident(incident.id, { status: "fixing", note: "Reading its status." });
  expect(() => access.updateIncident(incident.id, { assign: "@nobody" })).toThrow("No bot is called");
  const resolved = access.updateIncident(incident.id, {
    status: "resolved",
    note: "Wi-Fi came back after a restart.",
  });
  expect(resolved).toMatchObject({ status: "resolved", where: "Test box", bot: "tech" });
  expect((resolved.steps as Incident["steps"]).map((s) => `${s.by}: ${s.text}`)).toEqual([
    "you: Opened.",
    "you: Handed to Field technician (@tech).",
    "@tech: Status: fixing. Reading its status.",
    "@tech: Status: resolved. Wi-Fi came back after a restart.",
  ]);
  expect(inbox.at(-1)).toMatchObject({ kind: "incident", tone: "ok", title: "Resolved: Box offline" });
  expect(field.assigned("b-tech")).toEqual([]);
  // Resolved ones stay in view for a week.
  now += 8 * 24 * 60 * 60_000;
  expect(
    field.view({
      settings: DEFAULT_FIELD_SETTINGS,
      rollouts: [],
      infra: { settings: DEFAULT_INFRA_SETTINGS },
      ops: { workOrders: [], notices: [], stock: [] },
    }).incidents,
  ).toEqual([]);
});

test("a box's card and site, its history through the tools, and removing a site", () => {
  const access = field.access("your agent");
  const site = access.saveSite({ name: "South depot", customer: "ACME", address: "Main st 1" });
  access.setBox("Klima", { site: "south depot", system: "MHI VRF unit 2", installedAt: "2026-10-03" });
  expect(access.box("ac")).toMatchObject({
    name: "Klima",
    identity: { siteId: site.id, system: "MHI VRF unit 2", installedAt: "2026-10-03" },
    site: { name: "South depot" },
    maintenance: null,
    openIncidents: [],
  });
  field.record("fa-1", { name: "offline", at: at(), data: {} });
  now += 60_000;
  field.record("fa-1", { name: "online", at: at(), data: { returned: true } });
  expect(access.history("Klima", { last: 10, names: ["offline"] }).map((r) => r.name)).toEqual(["offline"]);
  expect(() => access.box("Nope")).toThrow('No box called "Nope"');

  field.removeSite(String(site.id));
  expect(
    field.view({
      settings: DEFAULT_FIELD_SETTINGS,
      rollouts: [],
      infra: { settings: DEFAULT_INFRA_SETTINGS },
      ops: { workOrders: [], notices: [], stock: [] },
    }).boxes[0]?.siteId,
  ).toBeUndefined();
  expect(
    field.view({
      settings: DEFAULT_FIELD_SETTINGS,
      rollouts: [],
      infra: { settings: DEFAULT_INFRA_SETTINGS },
      ops: { workOrders: [], notices: [], stock: [] },
    }).sites,
  ).toEqual([]);
});
