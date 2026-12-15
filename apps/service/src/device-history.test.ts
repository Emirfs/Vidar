import { expect, test } from "bun:test";
import type { DeviceEventRecord } from "@vidar/protocol";
import { historyCells, latestReading } from "./device-history.ts";

const HOUR = 60 * 60_000;
const start = Date.parse("2026-12-01T00:00:00.000Z");
const at = (offset: number) => new Date(start + offset).toISOString();
const record = (
  offset: number,
  name: string,
  data: Record<string, unknown> = {},
  kind: DeviceEventRecord["kind"] = "event",
): DeviceEventRecord => ({ deviceId: "b1", at: at(offset), kind, name, data });
const window = { from: start, cellMs: 2 * HOUR, now: start + 10 * HOUR, createdAt: 0, onlineNow: true };

test("a box that went silent and came back has a partial cell, silent cells and one drop", () => {
  // Silent from 3h (the watchdog noticed at 3h30), back at 7h.
  const records = [
    record(3.5 * HOUR, "offline", { silentMs: 0.5 * HOUR }),
    record(7 * HOUR, "online", { returned: true }),
  ];
  expect(historyCells(records, window)).toEqual({ cells: ["on", "flap", "off", "flap", "on"], drops: 1 });
});

test("a box with no connection event is what it is now, and cells before it was added are none", () => {
  expect(historyCells([], { ...window, onlineNow: false }).cells).toEqual([
    "off",
    "off",
    "off",
    "off",
    "off",
  ]);
  expect(historyCells([], { ...window, createdAt: start + 4 * HOUR }).cells).toEqual([
    "none",
    "none",
    "on",
    "on",
    "on",
  ]);
});

test("a fault in a sample or an active fault event marks its cell, and a cleared fault does not", () => {
  const records = [
    record(1 * HOUR, "sample", { faults: ["F06"] }, "sample"),
    record(5 * HOUR, "fault", { "fault.code": "F11", "fault.active": true }),
    record(9 * HOUR, "fault", { "fault.code": "F11", "fault.active": false }),
  ];
  expect(historyCells(records, window).cells).toEqual(["fault", "on", "fault", "on", "on"]);
});

test("a box offline for a week before the period stays silent throughout, without a drop", () => {
  const records = [record(-7 * 24 * HOUR, "offline", { silentMs: 150_000 })];
  expect(historyCells(records, { ...window, onlineNow: false })).toEqual({
    cells: ["off", "off", "off", "off", "off"],
    drops: 0,
  });
});

test("the reading is the temperature when samples carry one, else the signal", () => {
  const samples = [
    record(8 * HOUR, "sample", { rssi: -60, temp_c: 23.1 }, "sample"),
    record(9 * HOUR, "sample", { rssi: -62, temp_c: 23.4 }, "sample"),
  ];
  expect(latestReading(samples)).toEqual({
    name: "temp_c",
    points: [
      { at: at(8 * HOUR), value: 23.1 },
      { at: at(9 * HOUR), value: 23.4 },
    ],
  });
  const signal = samples.map((s) => ({ ...s, data: { rssi: s.data.rssi } }));
  expect(latestReading(signal)?.name).toBe("rssi");
  // A single point: no line to draw.
  expect(latestReading(samples.slice(0, 1))).toBeUndefined();
});

test("a silent box's reading is its last hours before it went silent", () => {
  const samples = [
    record(-20 * HOUR, "sample", { rssi: -70 }, "sample"),
    record(-2 * HOUR, "sample", { rssi: -60 }, "sample"),
    record(-1 * HOUR, "sample", { rssi: -61 }, "sample"),
  ];
  expect(latestReading(samples)?.points.map((p) => p.value)).toEqual([-60, -61]);
});
