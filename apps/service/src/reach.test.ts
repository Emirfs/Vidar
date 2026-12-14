import { beforeEach, expect, test } from "bun:test";
import type { DeviceEventRecord, InboxItem } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { BY_USER, FieldManager } from "./field.ts";
import type { NewInboxItem } from "./inbox.ts";
import { inQuiet, LEAD_WAIT_MS, Reach, reportText, uptimePercent } from "./reach.ts";

const HOUR = 60 * 60_000;
const at = (offset: number) => new Date(Date.parse("2026-11-27T00:00:00.000Z") + offset).toISOString();
const event = (offset: number, name: string, data: Record<string, unknown> = {}): DeviceEventRecord => ({
  deviceId: "b1",
  at: at(offset),
  kind: "event",
  name,
  data,
});

test("uptime counts from when a box went silent, and a box with no change is what it is now", () => {
  const from = Date.parse(at(0));
  const to = Date.parse(at(10 * HOUR));
  // Newest first, like the history: offline at 2h (silent 1h before it), back at 4h.
  const history = [
    event(4 * HOUR, "online", { returned: true }),
    event(2 * HOUR, "offline", { silentMs: HOUR }),
  ];
  expect(uptimePercent(history, from, to, true)).toBe(70);
  expect(uptimePercent([], from, to, true)).toBe(100);
  expect(uptimePercent([], from, to, false)).toBe(0);
  // Offline before the period and never back.
  expect(uptimePercent([event(-HOUR, "offline")], from, to, false)).toBe(0);
  // A boot inside the period: it was off before it.
  expect(uptimePercent([event(5 * HOUR, "online")], from, to, true)).toBe(50);
});

test("quiet hours run over midnight", () => {
  const local = (h: number, m = 0) => new Date(2026, 10, 27, h, m);
  expect(inQuiet(local(23, 30), "23:00", "08:00")).toBe(true);
  expect(inQuiet(local(3), "23:00", "08:00")).toBe(true);
  expect(inQuiet(local(8), "23:00", "08:00")).toBe(false);
  expect(inQuiet(local(13), "12:00", "14:00")).toBe(true);
  expect(inQuiet(local(13), "09:00", "09:00")).toBe(false);
});

let db: ServiceDatabase;
let field: FieldManager;
let reach: Reach;
let now: number;
let inbox: { item: NewInboxItem; userId: string }[];
let woken: { botId: string; text: string }[];
let sent: string[];
let alerts: string[];
let leadOn: boolean;
let extra: string | undefined;

beforeEach(() => {
  extra = undefined;
  db = openDatabase(":memory:");
  now = new Date(2026, 10, 27, 9, 30).getTime();
  inbox = [];
  woken = [];
  sent = [];
  alerts = [];
  leadOn = false;
  field = new FieldManager({
    db,
    devices: { list: () => [], get: () => undefined },
    inbox: { add: () => {} },
    bots: { list: () => [{ id: "lead", name: "Lead", handle: "lead" }], assign: () => {} },
    changed: () => {},
    now: () => now,
  });
  reach = new Reach({
    db,
    field,
    devices: { list: () => [] },
    bots: {
      list: () => [{ id: "lead", handle: "lead", role: "lead", enabled: leadOn, paused: false, cards: 0 }],
      wake: (botId, text) => woken.push({ botId, text }),
    },
    ops: { view: () => ({ workOrders: [], notices: [], stock: [] }) },
    users: () => [
      { id: "owner", name: "Owner" },
      { id: "u2", name: "Deniz" },
    ],
    inbox: { add: (item, userId) => inbox.push({ item, userId }) },
    gateways: () => [
      {
        send: async (text) => {
          sent.push(text);
        },
        alert: async (text) => {
          alerts.push(text);
        },
      },
    ],
    morningExtra: () => extra,
    changed: () => {},
    now: () => now,
  });
});

test("the morning report carries the day summary it is given; the weekly report does not", () => {
  extra = "**Day summary, 2026-11-26:**\n\n- Sayfa yapıldı";
  reach.make("morning");
  expect(inbox.at(-1)?.item.detail).toContain("Sayfa yapıldı");
  reach.make("weekly");
  expect(inbox.at(-1)?.item.detail).not.toContain("Sayfa yapıldı");
  leadOn = true;
  reach.make("morning");
  expect(woken.at(-1)?.text).toContain("Sayfa yapıldı");
});

test("the morning report goes out at its time once a day; with the lead on, the lead writes it", () => {
  reach.tick();
  expect(db.latestReport("morning")).toBeUndefined();
  reach.setSettings({ morningReport: true, morningAt: "09:00" });
  reach.tick();
  reach.tick();
  // No lead: the service's own words, at once, once.
  expect(inbox.map((i) => i.item.kind)).toEqual(["report"]);
  expect(inbox[0]?.item.detail).toContain("All quiet");

  // The next morning the lead is on: it is woken, and its words go out.
  now += 24 * HOUR;
  leadOn = true;
  field.open({ title: "Box offline", severity: "critical", by: BY_USER });
  reach.tick();
  expect(woken).toHaveLength(1);
  expect(woken[0]?.text).toContain("report tool");
  const id = db.latestReport("morning")?.id as string;
  expect(inbox).toHaveLength(1);
  reach.publish(id, "One box is down; @tech is on it.", "@lead");
  expect(inbox.at(-1)?.item).toMatchObject({
    kind: "report",
    detail: "One box is down; @tech is on it.",
    tone: "warning",
  });

  // A report the lead never writes goes out by itself.
  const late = reach.make("weekly");
  expect(inbox).toHaveLength(2);
  now += LEAD_WAIT_MS;
  reach.tick();
  expect(inbox.at(-1)?.item.reportId).toBe(late);
  expect(db.getReport(late)?.by).toBe("vidar");
});

test("quiet hours hold back all but critical incidents and send them as one message after", () => {
  reach.setSettings({ quietHours: true, quietFrom: "23:00", quietTo: "08:00" });
  now = new Date(2026, 10, 27, 23, 30).getTime();
  const item = (kind: InboxItem["kind"], tone: InboxItem["tone"], title: string): InboxItem => ({
    id: title,
    at: new Date(now).toISOString(),
    kind,
    tone,
    title,
  });
  expect(reach.pass(item("task", "ok", "Task done"))).toBe(false);
  expect(reach.pass(item("incident", "warning", "Weak signal"))).toBe(false);
  expect(reach.pass(item("incident", "failed", "Site down"))).toBe(true);
  expect(reach.view()).toMatchObject({ held: 2, quietNow: true });
  reach.tick();
  expect(sent).toEqual([]);
  now = new Date(2026, 10, 28, 8, 1).getTime();
  reach.tick();
  expect(sent).toEqual(["While it was quiet (2):\n- Task done\n- Weak signal"]);
  expect(reach.view().held).toBe(0);
  expect(reach.pass(item("task", "ok", "Day task"))).toBe(true);
});

test("a critical incident nobody takes up climbs the ladder, and taking it up stops it", () => {
  reach.setSettings({ escalate: true, escalateMinutes: 30, backupUserId: "u2" });
  expect(() => reach.setSettings({ backupUserId: "nobody" })).toThrow(/team/);
  const { incident } = field.open({ title: "Site down", severity: "critical", by: BY_USER });
  field.open({ title: "Weak signal", severity: "warning", by: BY_USER });
  reach.tick();
  expect(reach.view().escalations.map((e) => [e.title, e.step])).toEqual([["Site down", "notified"]]);
  now += 30 * 60_000;
  reach.tick();
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toContain(`/ack ${incident.id}`);
  now += 30 * 60_000;
  reach.tick();
  expect(reach.view().escalations[0]?.step).toBe("ringing");
  now += 30 * 60_000;
  reach.tick();
  expect(reach.view().escalations[0]?.step).toBe("backup");
  expect(inbox.at(-1)).toMatchObject({ userId: "u2", item: { kind: "incident", tone: "failed" } });
  expect(sent.at(-1)).toContain("Deniz");
  // Taken up: off the ladder, and nothing more is sent.
  reach.ack(incident.id);
  expect(reach.view().escalations).toEqual([]);
  now += 60 * 60_000;
  reach.tick();
  expect(alerts).toHaveLength(1);
  // Resolved: its record goes.
  field.update(incident.id, { status: "resolved", note: "Power back.", by: BY_USER });
  reach.tick();
  expect(db.listEscalations()).toEqual([]);
  // Clearing the backup person.
  reach.setSettings({ backupUserId: "" });
  expect(reach.settings().backupUserId).toBeUndefined();
});

test("the service's words name what waits and on whom; the weekly report adds uptime", () => {
  const text = reportText("weekly", {
    from: at(0),
    to: at(7 * 24 * HOUR),
    incidents: { opened: 3, resolved: 2, open: 1, critical: 0, meanRepairMinutes: 45 },
    waiting: [{ id: "i1", title: "Weak signal", severity: "warning", status: "fixing", waitingOn: "@tech" }],
    forecasts: { made: 2, cameTrue: 1 },
    boxes: [{ deviceId: "b1", label: "AC box", uptimePercent: 97.5, incidents: 2, restarts: 1 }],
    sites: [],
    team: [{ botId: "t", handle: "tech", resolved: 2, openCards: 0 }],
    workOrders: { open: 1, done: 0 },
    noticesWaiting: 0,
    stockLow: ["Spare box"],
  });
  expect(text).toContain("3 incidents opened, 2 resolved (mean repair 45 min)");
  expect(text).toContain("- Weak signal (warning, fixing): waits on @tech");
  expect(text).toContain("- AC box: 97.5%, 2 incidents, 1 restart");
  expect(text).toContain("1 of 2 were followed");
  expect(text).toContain("@tech resolved 2");
  expect(text).toContain("low stock: Spare box");
});
