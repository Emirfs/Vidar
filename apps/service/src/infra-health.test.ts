import { afterEach, beforeEach, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import {
  DEFAULT_INFRA_SETTINGS,
  type DeviceBrokerView,
  type Incident,
  type InfraReading,
} from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { FieldManager } from "./field.ts";
import { hostPort, InfraScanner, infraFindings } from "./infra-health.ts";

const settings = DEFAULT_INFRA_SETTINGS;
const reading = (fields: Partial<InfraReading> = {}): InfraReading => ({
  at: "2026-11-27T12:00:00.000Z",
  brokers: [{ host: "broker.example", port: 8883, state: "connected", connectMs: 40 }],
  disk: { path: "C:/data", freeBytes: 50e9, totalBytes: 100e9, freePercent: 50 },
  memory: { freeBytes: 8e9, totalBytes: 16e9, freePercent: 50 },
  cpuPercent: 20,
  internet: { ok: true, ms: 20 },
  dns: { ok: true, ms: 5 },
  certs: [{ host: "broker.example", port: 8883, validTo: "2027-06-01T00:00:00.000Z", daysLeft: 180 }],
  service: { uptimeSeconds: 3600, rssBytes: 200e6, eventLoopLagMs: 3 },
  ...fields,
});
const rules = (r: InfraReading, previous?: InfraReading) =>
  infraFindings(r, previous, settings).map((f) => `${f.rule}:${f.severity}`);

test("a healthy reading finds nothing; each part that fails is its own finding", () => {
  expect(rules(reading())).toEqual([]);
  expect(
    rules(
      reading({
        brokers: [
          { host: "a", port: 1883, state: "closed", error: "ECONNREFUSED" },
          { host: "b", port: 1883, state: "connected", connectMs: 3_500 },
        ],
        disk: { path: "C:/data", freeBytes: 4e9, totalBytes: 100e9, freePercent: 4 },
        memory: { freeBytes: 0.3e9, totalBytes: 16e9, freePercent: 2 },
        internet: { ok: false, error: "no answer within 5 s" },
        dns: { ok: false, error: "ENOTFOUND" },
        certs: [{ host: "a", port: 8883, validTo: "2026-11-29T00:00:00.000Z", daysLeft: 1.5 }],
        service: { uptimeSeconds: 10, rssBytes: 1e9, eventLoopLagMs: 4_000 },
      }),
    ),
  ).toEqual([
    "broker_down:critical",
    "broker_slow:warning",
    "disk_low:critical",
    "memory_low:warning",
    "cert_expiring:critical",
    "internet_down:critical",
    "dns_down:warning",
    "service_lag:warning",
  ]);
});

test("CPU counts only when it stays busy; certificates warn ahead and an unreadable one is a finding", () => {
  expect(rules(reading({ cpuPercent: 99 }))).toEqual([]);
  expect(rules(reading({ cpuPercent: 99 }), reading({ cpuPercent: 97 }))).toEqual(["cpu_high:warning"]);
  expect(
    rules(reading({ certs: [{ host: "x", port: 443, daysLeft: 10, validTo: "2026-12-07T00:00:00.000Z" }] })),
  ).toEqual(["cert_expiring:warning"]);
  expect(rules(reading({ certs: [{ host: "x", port: 443, error: "self signed" }] }))).toEqual([
    "cert_expiring:warning",
  ]);
  expect(hostPort("broker.example:8883")).toEqual({ host: "broker.example", port: 8883 });
  expect(hostPort("example.com", 443)).toEqual({ host: "example.com", port: 443 });
  expect(hostPort("not a host")).toBeUndefined();
});

let db: ServiceDatabase;
let field: FieldManager;
let scanner: InfraScanner;
let brokers: DeviceBrokerView[];
let tcpFails: Set<string>;
let woken: { botId: string; incident: Incident }[];

beforeEach(() => {
  db = openDatabase(":memory:");
  brokers = [{ host: "broker.example", port: 8883, state: "connected" }];
  tcpFails = new Set();
  woken = [];
  field = new FieldManager({
    db,
    devices: { list: () => [], get: () => undefined },
    inbox: { add: () => {} },
    bots: {
      list: () => [{ id: "infra", name: "Infrastructure", handle: "infra" }],
      assign: (botId, incident) => woken.push({ botId, incident }),
    },
    changed: () => {},
  });
  scanner = new InfraScanner({
    db,
    field,
    probes: {
      brokers: () => brokers,
      dataDir: tmpdir(),
      tcp: async (host) => {
        if (tcpFails.has(host)) throw new Error("ECONNREFUSED");
        return 12;
      },
      certificate: async () => "2027-06-01T00:00:00.000Z",
      resolve: async () => ({}),
    },
    bots: { list: () => [{ id: "infra", role: "infra", enabled: true, paused: false }] },
    changed: () => {},
  });
});

afterEach(() => {
  scanner.stop();
  db.close();
});

test("the checks start off; on, a broker that goes down opens an incident for @infra and resolves when it is back", async () => {
  expect(scanner.settings().enabled).toBe(false);
  brokers[0] = { host: "broker.example", port: 8883, state: "closed", error: "connection lost" };
  tcpFails.add("broker.example");
  // A reading is taken on demand even while off, but nothing is raised.
  await scanner.scan(true);
  expect(scanner.reading?.brokers[0]).toMatchObject({ state: "closed", error: "connection lost" });
  expect(field.openIncidents()).toEqual([]);

  scanner.setSettings({ enabled: true, dnsName: "", internetTarget: "" });
  await scanner.scan();
  const [incident] = field.openIncidents();
  expect(incident).toMatchObject({
    rule: "broker_down",
    title: "Broker broker.example:8883 is not connected",
    botId: "infra",
  });
  expect(woken.map((w) => w.botId)).toEqual(["infra"]);
  expect(scanner.cause()).toContain("Broker broker.example:8883 is not connected");

  // A second broker down is its own incident.
  brokers.push({ host: "backup.example", port: 1883, state: "closed" });
  await scanner.scan();
  expect(
    field
      .openIncidents()
      .map((i) => i.title)
      .sort(),
  ).toEqual(["Broker backup.example:1883 is not connected", "Broker broker.example:8883 is not connected"]);

  brokers.splice(0, brokers.length, { host: "broker.example", port: 8883, state: "connected" });
  tcpFails.clear();
  await scanner.scan();
  expect(field.openIncidents()).toEqual([]);
  expect(scanner.cause()).toBeUndefined();
  expect(() => scanner.setSettings({ certHosts: ["not a host"] })).toThrow("is not host:port");
});
