import { expect, test } from "bun:test";
import { DEFAULT_FIELD_SETTINGS, type DeviceEventRecord, type DeviceInfo } from "@vidar/protocol";
import { boxFindings, fleetFindings, type HealthBox } from "./field-health.ts";

const NOW = Date.parse("2026-11-27T12:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const settings = DEFAULT_FIELD_SETTINGS;

const iso = (offset: number) => new Date(NOW - offset).toISOString();
const event = (ago: number, name: string, data: Record<string, unknown> = {}): DeviceEventRecord => ({
  deviceId: "b1",
  at: iso(ago),
  name,
  kind: "event",
  data,
});
const sample = (ago: number, rssi: number): DeviceEventRecord => ({
  deviceId: "b1",
  at: iso(ago),
  name: "sample",
  kind: "sample",
  data: { rssi },
});

function box(fields: Partial<HealthBox> & { history?: DeviceEventRecord[] } = {}): HealthBox {
  const history = [...(fields.history ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { id: "b1", label: "Klima", online: true, ...fields, history };
}
const rules = (b: HealthBox) => boxFindings(b, settings, NOW).map((f) => `${f.rule}:${f.severity}`);

test("offline past the limit is a warning, past the critical limit critical; a short silence is nothing", () => {
  expect(rules(box({ online: false, history: [event(4 * MIN, "offline", { silentMs: 150_000 })] }))).toEqual(
    [],
  );
  expect(rules(box({ online: false, history: [event(15 * MIN, "offline", { silentMs: 150_000 })] }))).toEqual(
    ["offline:warning"],
  );
  expect(rules(box({ online: false, lastSeenAt: iso(3 * HOUR) }))).toEqual(["offline:critical"]);
  // Back online after an offline: nothing.
  expect(
    rules(box({ history: [event(15 * MIN, "offline"), event(5 * MIN, "online", { returned: true })] })),
  ).toEqual([]);
});

test("dropping again and again, errors, crash restarts and restart loops", () => {
  const drops = [50, 30, 10].map((m) => event(m * MIN, "offline"));
  expect(rules(box({ history: drops }))).toEqual(["flapping:warning"]);
  expect(rules(box({ history: [event(5 * MIN, "stm_fault", { code: 3 })] }))).toEqual([
    "error_event:critical",
  ]);
  expect(rules(box({ history: [event(2 * HOUR, "bus_error")] }))).toEqual([]);
  expect(
    rules(box({ history: [event(5 * MIN, "online", { idf_reset: "TASK_WDT", boot_count: 9 })] })),
  ).toEqual(["crash_reset:warning"]);
  // A plain restart (power on) is not a crash.
  expect(rules(box({ history: [event(5 * MIN, "online", { idf_reset: "POWERON" })] }))).toEqual([]);
  // The boards send ESP-IDF codes: 6 is the task watchdog, 1 power on, 3 a software restart.
  const crashed = boxFindings(
    box({ history: [event(5 * MIN, "online", { idf_reset: 6, rom_reset: 12 })] }),
    settings,
    NOW,
  );
  expect(crashed.map((f) => f.rule)).toEqual(["crash_reset"]);
  expect(crashed[0]?.evidence).toContain("task watchdog");
  expect(rules(box({ history: [event(5 * MIN, "online", { idf_reset: 1, rom_reset: 12 })] }))).toEqual([]);
  expect(rules(box({ history: [event(5 * MIN, "online", { idf_reset: 3 })] }))).toEqual([]);
  const loop = [40, 25, 10].map((m) => event(m * MIN, "online", { idf_reset: "PANIC" }));
  expect(rules(box({ history: loop }))).toEqual(["reboot_loop:critical"]);
});

test("failed and unconfirmed updates, a rolled back image, a silent STM", () => {
  expect(
    rules(
      box({
        history: [
          event(HOUR, "firmware", {
            ok: false,
            kind: "stm",
            version: "2.1",
            stage: "flash",
            error: "timeout",
            restored: "2.0",
          }),
        ],
      }),
    ),
  ).toEqual(["firmware_failed:warning"]);
  expect(
    rules(
      box({ history: [event(2 * HOUR, "firmware", { ok: false }), event(HOUR, "firmware", { ok: true })] }),
    ),
  ).toEqual([]);
  const info: DeviceInfo = {
    firmware: "1.2",
    rolledBack: "1.3",
    pendingVerify: true,
    uptimeMs: HOUR,
    status: { at: iso(0), esp: {}, stmError: "no answer" },
  } as DeviceInfo;
  expect(rules(box({ info }))).toEqual([
    "rolled_back:warning",
    "pending_verify:warning",
    "stm_error:warning",
  ]);
});

test("a weak signal is a finding only when it is not the box's own normal, and a falling one is a forecast", () => {
  const weak = { rssi: -84 } as DeviceInfo;
  expect(rules(box({ info: weak }))).toEqual(["weak_signal:info"]);
  // Always around -85 for two weeks: its normal.
  const usual = Array.from({ length: 40 }, (_, i) => sample(2 * DAY + i * HOUR, -85));
  expect(rules(box({ info: weak, history: usual }))).toEqual([]);
  // Usually -60, the last day -72: a forecast, not yet weak.
  const before = Array.from({ length: 40 }, (_, i) => sample(2 * DAY + i * HOUR, -60));
  const lately = Array.from({ length: 10 }, (_, i) => sample(i * HOUR, -72));
  expect(rules(box({ info: { rssi: -72 } as DeviceInfo, history: [...before, ...lately] }))).toEqual([
    "signal_trend:warning",
  ]);
  expect(
    boxFindings(box({ history: [...before, ...lately] }), { ...settings, forecast: false }, NOW),
  ).toEqual([]);
});

test("restarts more often than usual is a forecast; a Wi-Fi network unlike its backup is drift", () => {
  const old = [event(10 * DAY, "online"), event(6 * DAY, "online")];
  const today = [20, 14, 8, 3].map((h) => event(h * HOUR, "online", { idf_reset: "SW" }));
  expect(rules(box({ history: [...old, ...today] }))).toEqual(["reboot_trend:warning"]);
  expect(rules(box({ info: { ssid: "guest" } as DeviceInfo, backupSsid: "plant" }))).toEqual([
    "config_drift:info",
  ]);
});

test("many boxes of a site down at once are one site outage; across the fleet one fleet outage", () => {
  const down = (id: string, siteId?: string) =>
    box({ id, label: id, online: false, lastSeenAt: iso(20 * MIN), ...(siteId ? { siteId } : {}) });
  const site = fleetFindings(
    [
      down("a", "s1"),
      down("b", "s1"),
      box({ id: "c", label: "c", siteId: "s1" }),
      box({ id: "d", label: "d" }),
    ],
    settings,
    NOW,
  );
  expect(site.map((f) => `${f.rule}:${f.siteId ?? f.deviceId ?? ""}`)).toEqual(["site_outage:s1"]);
  const fleet = fleetFindings([down("a"), down("b"), down("c"), box({ id: "d", label: "d" })], settings, NOW);
  expect(fleet.map((f) => f.rule)).toEqual(["fleet_outage"]);
  // One box down among many: just that box.
  const one = fleetFindings(
    [down("a"), box({ id: "b", label: "b" }), box({ id: "c", label: "c" })],
    settings,
    NOW,
  );
  expect(one.map((f) => `${f.rule}:${f.deviceId}`)).toEqual(["offline:a"]);
});

test("firmware unlike the fleet's, and one firmware failing the same way on several boxes", () => {
  const on = (id: string, firmware: string, history: DeviceEventRecord[] = []) =>
    box({ id, label: id, info: { firmware } as DeviceInfo, history });
  const crash = [event(5 * MIN, "online", { idf_reset: "PANIC" })];
  const found = fleetFindings(
    [on("a", "1.4", crash), on("b", "1.4", crash), on("c", "1.4"), on("d", "1.3")],
    settings,
    NOW,
  );
  expect(found.map((f) => `${f.rule}:${f.deviceId ?? ""}:${f.owner}`).sort()).toEqual([
    "crash_reset:a:technician",
    "crash_reset:b:technician",
    "firmware_drift:d:technician",
    "firmware_suspect::engineer",
  ]);
  expect(found.find((f) => f.rule === "firmware_suspect")?.title).toBe("Firmware 1.4 fails on 2 boxes");
});

test("the box's own STM and board faults are one box_fault finding; its own reports are not error events", () => {
  const info = {
    faults: [
      { code: "F01", name: "stm_silent", detail: "no answer for 90 s", since: iso(10 * MIN) },
      { code: "F07", name: "board_unknown" },
      // ESP crashes and weak Wi-Fi have their own rules.
      { code: "F11", name: "wifi_weak" },
    ],
  } as DeviceInfo;
  const found = boxFindings(box({ info }), settings, NOW);
  expect(found.map((f) => `${f.rule}:${f.severity}`)).toEqual(["box_fault:critical"]);
  expect(found[0]?.title).toBe("Klima: 2 faults: F01, F07");
  expect(found[0]?.evidence).toContain("F01 The STM32 does not answer (no answer for 90 s)");
  expect(rules(box({ info: { faults: [{ code: "F06", name: "stm_line_errors" }] } as DeviceInfo }))).toEqual([
    "box_fault:warning",
  ]);
  expect(rules(box({ online: false, lastSeenAt: iso(MIN), info }))).toEqual([]);
  expect(
    rules(
      box({
        history: [
          event(MIN, "fault", { fault: { code: "F01", active: true } }),
          event(MIN, "stm_recovery", { result: { ok: false } }),
        ],
      }),
    ),
  ).toEqual([]);
});
