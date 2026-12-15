import { expect, test } from "bun:test";
import type { DeviceSummary } from "@vidar/protocol";
import { boxMood, columnOf, historyNote, readingLine } from "./boxBoard.ts";

type Box = Pick<DeviceSummary, "online" | "lastSeen" | "info" | "job" | "agent">;
const agent: DeviceSummary["agent"] = { enabled: false, paused: false, state: "off", pending: 0 };
const box = (over: Partial<Box> = {}): Box => ({ online: true, agent, ...over });
const fault = { code: "F06", name: "stm_line_errors" };

test("a box offline for a week stays offline, even with the fault it had when it went silent", () => {
  const silent = box({ online: false, lastSeen: "2026-12-08T14:42:00.000Z", info: { faults: [fault] } });
  expect(columnOf(silent)).toBe("offline");
  expect(boxMood(silent)).toBe("off");
});

test("an online box with a fault or a silent STM32 is in trouble; one whose bot works is online and working", () => {
  expect(columnOf(box({ info: { faults: [fault] } }))).toBe("fault");
  expect(
    columnOf(box({ info: { status: { at: "2026-12-15T08:00:00.000Z", esp: {}, stmError: "timeout" } } })),
  ).toBe("fault");
  const working = box({ agent: { ...agent, enabled: true, state: "acting" } });
  expect(columnOf(working)).toBe("online");
  expect(boxMood(working)).toBe("work");
});

test("the strip's note says faults first, then drops, else that it never dropped", () => {
  expect(
    historyNote(box({ info: { faults: [fault, { code: "F11", name: "wifi_weak" }] } }), undefined).tone,
  ).toBe("bad");
  expect(historyNote(box(), { drops: 2 }).tone).toBe("plain");
  expect(historyNote(box(), { drops: 0 }).tone).toBe("good");
});

test("the line is the stored samples, then the heartbeats heard after the newest of them", () => {
  const reading = {
    name: "rssi",
    points: [
      { at: "2026-12-15T08:00:00.000Z", value: -60 },
      { at: "2026-12-15T08:15:00.000Z", value: -62 },
    ],
  };
  const live = [
    { name: "heartbeat", at: "2026-12-15T08:10:00.000Z", data: { rssi: -99 } },
    { name: "heartbeat", at: "2026-12-15T08:16:00.000Z", data: { rssi: -63 } },
  ];
  expect(readingLine(reading, live)?.points.map((p) => p.value)).toEqual([-60, -62, -63]);
  // Nothing stored: the window's own heartbeats, once there are two.
  expect(readingLine(undefined, live)?.name).toBe("rssi");
  expect(readingLine(undefined, live.slice(0, 1))).toBeUndefined();
});
