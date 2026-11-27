import { afterEach, beforeEach, expect, test } from "bun:test";
import type { BotRole, DeviceInfo, FirmwareRelease, Incident } from "@cockpit/protocol";
import { type EspDeviceRow, openDatabase, type ServiceDatabase } from "./db.ts";
import { BY_USER, FieldManager } from "./field.ts";
import { FieldScanner } from "./field-scan.ts";
import type { NewInboxItem } from "./inbox.ts";
import { RolloutManager } from "./rollouts.ts";

const MIN = 60_000;
let db: ServiceDatabase;
let now: number;
let devices: EspDeviceRow[];
let bots: { id: string; name: string; handle: string; role: BotRole; enabled: boolean; paused: boolean }[];
let woken: { botId: string; incident: Incident }[];
let inbox: NewInboxItem[];
let flashed: { deviceId: string; path: string; version?: string }[];
let field: FieldManager;
let scanner: FieldScanner;
let rollouts: RolloutManager;

const iso = (offset = 0) => new Date(now + offset).toISOString();
const row = (id: string, fields: Partial<EspDeviceRow> = {}): EspDeviceRow =>
  ({
    id,
    label: id,
    aliases: [],
    createdAt: iso(-30 * 24 * 60 * MIN),
    online: true,
    topics: {},
    ...fields,
  }) as EspDeviceRow;

beforeEach(() => {
  db = openDatabase(":memory:");
  now = Date.parse("2026-11-27T12:00:00.000Z");
  devices = [
    row("a", { info: { firmware: "1.0", board: "mhi", ssid: "plant" } as DeviceInfo }),
    row("b", { info: { firmware: "1.0", board: "mhi", ssid: "plant" } as DeviceInfo }),
    row("c", { info: { firmware: "1.0", board: "mhi", ssid: "plant" } as DeviceInfo }),
  ];
  bots = [
    { id: "tech", name: "Tech", handle: "tech", role: "technician", enabled: true, paused: false },
    { id: "eng", name: "Engineer", handle: "engineer", role: "engineer", enabled: false, paused: false },
  ];
  woken = [];
  inbox = [];
  flashed = [];
  const get = (id: string) => devices.find((d) => d.id === id);
  field = new FieldManager({
    db,
    devices: { list: () => devices, get },
    inbox: { add: (item) => inbox.push(item) },
    bots: { list: () => bots, assign: (botId, incident) => woken.push({ botId, incident }) },
    changed: () => {},
    now: () => now,
  });
  scanner = new FieldScanner({
    db,
    field,
    devices: {
      list: () => devices,
      get,
      refresh: async (id) => ({ esp: { fw: get(id)?.info?.firmware ?? "" } }),
      request: async () => ({ networks: ["plant"] }),
    },
    bots: { list: () => bots },
    changed: () => {},
    now: () => now,
  });
  // Off until the owner turns them on.
  expect(scanner.settings().enabled).toBe(false);
  scanner.setSettings({ enabled: true, dailyBackup: false });
  const release = (version: string): FirmwareRelease => ({
    kind: "esp",
    target: "esp32-mhi",
    version,
    size: 1,
    path: `/releases/esp-${version}.bin`,
  });
  rollouts = new RolloutManager({
    db,
    devices: {
      list: () => devices,
      get,
      releases: () => [release("1.1"), release("1.0")],
      firmware: async (params) => {
        flashed.push({
          deviceId: params.deviceId,
          path: params.path,
          ...(params.version ? { version: params.version } : {}),
        });
      },
    },
    field,
    scanner,
    inbox: { add: (item) => inbox.push(item) },
    owner: "owner",
    changed: () => {},
    now: () => now,
  });
});

afterEach(() => {
  scanner.stop();
  rollouts.stop();
  db.close();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const offline = (id: string, minutesAgo: number) => {
  const device = devices.find((d) => d.id === id) as EspDeviceRow;
  device.online = false;
  field.record(id, { name: "offline", at: iso(-minutesAgo * MIN), data: { silentMs: 150_000 } });
};

test("a new problem opens an incident for the technician; it is not raised twice; it resolves itself", () => {
  offline("a", 15);
  scanner.scan();
  const [incident] = field.openIncidents();
  expect(incident).toMatchObject({ rule: "offline", deviceId: "a", severity: "warning", botId: "tech" });
  expect(woken.map((w) => w.botId)).toEqual(["tech"]);
  expect(inbox[0]).toMatchObject({ kind: "incident", title: "Incident: a: offline" });

  now += 5 * MIN;
  scanner.scan();
  expect(field.openIncidents()).toHaveLength(1);
  expect(field.openIncidents()[0]?.count).toBe(1);

  // Worse: critical, counted again.
  now += 2 * 60 * MIN;
  scanner.scan();
  expect(field.openIncidents()[0]).toMatchObject({ severity: "critical", count: 2 });

  // Back: resolved by the check, unless someone escalated it.
  (devices[0] as EspDeviceRow).online = true;
  field.record("a", { name: "online", at: iso(), data: { returned: true } });
  scanner.scan();
  expect(field.openIncidents()).toEqual([]);
  expect(inbox.at(-1)).toMatchObject({ tone: "ok", title: "Resolved: a: offline" });
});

test("maintenance keeps a box out of the checks; firmware suspicions go to the engineer, else the lead", () => {
  field.startMaintenance({ kind: "device", id: "a" }, 1, "wiring", BY_USER);
  offline("a", 30);
  scanner.scan();
  expect(field.openIncidents()).toEqual([]);

  const crash = (id: string) =>
    field.record(id, { name: "online", at: iso(-2 * MIN), data: { idf_reset: "PANIC" } });
  crash("b");
  crash("c");
  scanner.scan();
  const suspect = field.openIncidents().find((i) => i.rule === "firmware_suspect");
  // The engineer is off and there is no lead: nobody takes it.
  expect(suspect?.botId).toBeUndefined();
  bots.push({ id: "lead", name: "Lead", handle: "lead", role: "lead", enabled: true, paused: false });
  expect(scanner.botFor("engineer")).toBe("lead");
});

test("the settings change the rules and are kept", () => {
  scanner.setSettings({ offlineMinutes: 30 });
  offline("a", 15);
  scanner.scan();
  expect(field.openIncidents()).toEqual([]);
  expect(scanner.settings().offlineMinutes).toBe(30);
  expect(() => scanner.setSettings({ criticalOfflineMinutes: 20 })).toThrow("longer than offline");
  scanner.setSettings({ enabled: false });
  offline("b", 60);
  expect(scanner.scan()).toEqual([]);
});

test("a backup keeps the box's status and Wi-Fi networks, and the daily backup takes each box once", async () => {
  const backup = await scanner.snapshot("a", "asked for", BY_USER);
  expect(backup).toMatchObject({
    deviceId: "a",
    firmware: "1.0",
    ssid: "plant",
    esp: { fw: "1.0" },
    wifi: { networks: ["plant"] },
  });
  scanner.setSettings({ dailyBackup: true });
  scanner.scan();
  await flush();
  await flush();
  expect(scanner.snapshots("a")).toHaveLength(1);
  expect(scanner.snapshots("b").map((s) => s.reason)).toEqual(["daily"]);
  offline("c", 1);
  await expect(scanner.snapshot("c", "asked for", BY_USER)).rejects.toThrow("offline");
});

test("a rollout updates the canary alone, watches it, then the rest a batch at a time", async () => {
  const id = rollouts.begin({ kind: "esp", version: "1.1", batchSize: 2, watchMinutes: 10, by: BY_USER });
  await flush();
  expect(flashed.map((f) => f.deviceId)).toEqual(["a"]);
  expect(scanner.snapshots("a")[0]?.reason).toBe("before esp 1.1");
  rollouts.event("a", { name: "firmware", at: iso(), data: { ok: true } });
  expect(rollouts.list()[0]?.steps[0]).toMatchObject({
    state: "watching",
    from: "1.0",
    fromPath: "/releases/esp-1.0.bin",
  });
  rollouts.tick();
  expect(flashed).toHaveLength(1);

  now += 11 * MIN;
  rollouts.tick();
  await flush();
  expect(flashed.map((f) => f.deviceId)).toEqual(["a", "b", "c"]);
  for (const box of ["b", "c"]) rollouts.event(box, { name: "firmware", at: iso(), data: { ok: true } });
  now += 11 * MIN;
  rollouts.tick();
  const done = rollouts.list().find((r) => r.id === id);
  expect(done).toMatchObject({ status: "done", note: "3 boxes updated." });
  expect(inbox.at(-1)).toMatchObject({ tone: "ok", title: "Rollout of esp 1.1 done" });
});

test("an unhealthy canary stops the rollout, gets its old image back and an incident for the technician", async () => {
  rollouts.begin({ kind: "esp", version: "1.1", watchMinutes: 10, by: BY_USER });
  await flush();
  rollouts.event("a", { name: "firmware", at: iso(), data: { ok: true } });
  now += 2 * MIN;
  for (const ago of [1, 0.5, 0.1])
    field.record("a", { name: "online", at: iso(-ago * MIN), data: { idf_reset: "PANIC" } });
  rollouts.tick();
  const rollout = rollouts.list()[0];
  expect(rollout).toMatchObject({ status: "failed", note: "Stopped at a." });
  expect(rollout?.steps[0]?.state).toBe("rolling_back");
  expect(flashed.at(-1)).toEqual({ deviceId: "a", path: "/releases/esp-1.0.bin", version: "1.0" });
  rollouts.event("a", { name: "firmware", at: iso(), data: { ok: true } });
  expect(rollouts.list()[0]?.steps[0]?.state).toBe("rolled_back");
  const incident = field.openIncidents().find((i) => i.rule === "rollout");
  expect(incident).toMatchObject({ severity: "critical", deviceId: "a", botId: "tech" });
  expect(flashed.filter((f) => f.deviceId !== "a")).toEqual([]);
  expect(() => rollouts.begin({ kind: "esp", version: "9.9", by: BY_USER })).toThrow("No box takes esp 9.9");
});
