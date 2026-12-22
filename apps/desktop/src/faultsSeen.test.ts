import { expect, test } from "bun:test";
import type { DeviceFault, DeviceSummary } from "@vidar/protocol";
import { type FaultsSeen, unseenFaults } from "./faultsSeen.ts";

const box = (online: boolean, faults: DeviceFault[]): DeviceSummary =>
  ({ id: "d1", online, info: { faults } }) as DeviceSummary;
const crash: DeviceFault = { code: "F10", name: "esp_crash", since: "2026-12-22T10:40:00.000Z", count: 1 };
const weak: DeviceFault = { code: "F11", name: "wifi_weak", since: "2026-12-22T10:48:00.000Z" };
const codes = (seen: FaultsSeen, device: DeviceSummary) => unseenFaults(seen, device).map((f) => f.code);

test("an online box waits with its faults; an offline one does not, whatever it last said", () => {
  expect(codes({}, box(true, [crash, weak]))).toEqual(["F10", "F11"]);
  expect(codes({}, box(false, [crash, weak]))).toEqual([]);
  expect(codes({}, box(true, []))).toEqual([]);
});

test("a fault marked seen waits again only when it is new, counted once more, or begun again", () => {
  const seen: FaultsSeen = { d1: { at: "2026-12-22T11:00:00.000Z", counts: { F10: 1 } } };
  expect(codes(seen, box(true, [crash]))).toEqual([]);
  // Another box's mark says nothing about this one.
  expect(codes({ d2: seen.d1 as FaultsSeen[string] }, box(true, [crash]))).toEqual(["F10"]);
  expect(codes(seen, box(true, [crash, weak]))).toEqual(["F11"]);
  expect(codes(seen, box(true, [{ ...crash, count: 2 }]))).toEqual(["F10"]);
  expect(codes(seen, box(true, [{ ...crash, since: "2026-12-22T12:30:00.000Z" }]))).toEqual(["F10"]);
});
