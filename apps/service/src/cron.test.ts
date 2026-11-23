import { afterAll, beforeAll, expect, test } from "bun:test";
import { checkSpec, nextFire, parseSpec, SpecError } from "./cron.ts";

// Berlin has daylight saving: 2026-03-29 02:00 → 03:00 and 2026-10-25 03:00 → 02:00.
const previousTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Europe/Berlin";
});
afterAll(() => {
  if (previousTz === undefined) delete process.env.TZ;
  else process.env.TZ = previousTz;
});

/** Local Berlin time → Date. */
const local = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi);
const next = (spec: string, after: Date) => nextFire(parseSpec(spec), after);
/** The next `count` fire times as local `YYYY-MM-DD HH:MM` with the UTC offset. */
function fires(spec: string, after: Date, count: number): string[] {
  const parsed = parseSpec(spec);
  const out: string[] = [];
  let at = after;
  for (let i = 0; i < count; i++) {
    const fire = nextFire(parsed, at);
    if (!fire) break;
    const offset = -fire.getTimezoneOffset() / 60;
    out.push(
      `${fire.getFullYear()}-${String(fire.getMonth() + 1).padStart(2, "0")}-${String(fire.getDate()).padStart(2, "0")} ${String(fire.getHours()).padStart(2, "0")}:${String(fire.getMinutes()).padStart(2, "0")} +${offset}`,
    );
    at = fire;
  }
  return out;
}

test("intervals count from the last fire", () => {
  const at = local(2026, 5, 1, 10, 7);
  expect(next("every 15 minutes", at)?.getTime()).toBe(at.getTime() + 15 * 60_000);
  expect(next("Every 2 hours", at)?.getTime()).toBe(at.getTime() + 2 * 3_600_000);
  expect(next("every minute", at)?.getTime()).toBe(at.getTime() + 60_000);
  expect(parseSpec("every hour").description).toBe("Every hour");
  expect(parseSpec("every 5 min").description).toBe("Every 5 minutes");
});

test("daily, weekday and day-list forms fire on the right days", () => {
  // 2026-05-01 is a Friday.
  expect(fires("daily 09:00", local(2026, 5, 1, 9, 0), 2)).toEqual([
    "2026-05-02 09:00 +2",
    "2026-05-03 09:00 +2",
  ]);
  expect(fires("every day at 9:05", local(2026, 5, 1, 8), 1)).toEqual(["2026-05-01 09:05 +2"]);
  expect(fires("weekdays 09:00", local(2026, 5, 1, 10), 3)).toEqual([
    "2026-05-04 09:00 +2",
    "2026-05-05 09:00 +2",
    "2026-05-06 09:00 +2",
  ]);
  expect(fires("weekends at 10:30", local(2026, 5, 1, 10), 2)).toEqual([
    "2026-05-02 10:30 +2",
    "2026-05-03 10:30 +2",
  ]);
  expect(fires("mon,wed,fri 18:30", local(2026, 5, 1, 19), 3)).toEqual([
    "2026-05-04 18:30 +2",
    "2026-05-06 18:30 +2",
    "2026-05-08 18:30 +2",
  ]);
  expect(fires("tue thu at 07:00", local(2026, 5, 1, 19), 2)).toEqual([
    "2026-05-05 07:00 +2",
    "2026-05-07 07:00 +2",
  ]);
  expect(parseSpec("weekdays 9:00").description).toBe("Weekdays at 09:00");
  expect(parseSpec("mon-fri 09:00").description).toBe("Weekdays at 09:00");
  expect(parseSpec("09:00").description).toBe("Every day at 09:00");
});

test("five-hour work slots follow the selected zone's weekdays, exclusive close and DST", () => {
  const spec = "workdays 09:15-19:15 America/New_York";
  expect(next(spec, new Date("2026-03-06T14:15:00Z"))?.toISOString()).toBe("2026-03-06T19:15:00.000Z");
  expect(next(spec, new Date("2026-03-06T19:15:00Z"))?.toISOString()).toBe("2026-03-09T13:15:00.000Z");
  expect(() => checkSpec("workdays 18:00-09:00 UTC")).toThrow(SpecError);
  expect(() => checkSpec("workdays 09:00-18:00 Moon/Base")).toThrow(SpecError);
});

test("five-field cron lines: steps, ranges, names, and day-of-month OR day-of-week", () => {
  expect(fires("*/20 9-10 * * mon-fri", local(2026, 5, 1, 10, 30), 3)).toEqual([
    "2026-05-01 10:40 +2",
    "2026-05-04 09:00 +2",
    "2026-05-04 09:20 +2",
  ]);
  expect(fires("0 12 1 jan,jul *", local(2026, 5, 1, 0), 2)).toEqual([
    "2026-07-01 12:00 +2",
    "2027-01-01 12:00 +1",
  ]);
  // Both limited: the 13th of a month or any Friday.
  expect(fires("0 8 13 * 5", local(2026, 5, 1, 9), 3)).toEqual([
    "2026-05-08 08:00 +2",
    "2026-05-13 08:00 +2",
    "2026-05-15 08:00 +2",
  ]);
  // 7 is Sunday too.
  expect(fires("30 6 * * 7", local(2026, 5, 1, 9), 1)).toEqual(["2026-05-03 06:30 +2"]);
  // Leap day.
  expect(fires("0 0 29 2 *", local(2026, 5, 1, 0), 1)).toEqual(["2028-02-29 00:00 +1"]);
});

test("daylight saving: a skipped time fires when the clock jumps, a repeated time fires once", () => {
  // 02:30 does not exist on 2026-03-29: it fires at 03:00 (+2), then normally.
  expect(fires("daily 02:30", local(2026, 3, 28, 12), 3)).toEqual([
    "2026-03-29 03:00 +2",
    "2026-03-30 02:30 +2",
    "2026-03-31 02:30 +2",
  ]);
  // Every quarter hour across the jump: 02:00–02:45 collapse into one fire at 03:00.
  expect(fires("*/15 * * * *", local(2026, 3, 29, 1, 30), 4)).toEqual([
    "2026-03-29 01:45 +1",
    "2026-03-29 03:00 +2",
    "2026-03-29 03:15 +2",
    "2026-03-29 03:30 +2",
  ]);
  // 02:30 happens twice on 2026-10-25: only the first (+2) fires.
  expect(fires("daily 02:30", local(2026, 10, 24, 12), 2)).toEqual([
    "2026-10-25 02:30 +2",
    "2026-10-26 02:30 +1",
  ]);
  // Starting inside the repeated hour, its times are not fired a second time.
  const secondPass = new Date(Date.UTC(2026, 9, 25, 1, 10)); // 02:10 +1, the second 02:10
  expect(fires("40 2 * * *", secondPass, 1)).toEqual(["2026-10-26 02:40 +1"]);
  // A daily time far from the change keeps its wall-clock time on both sides of it.
  expect(fires("daily 09:00", local(2026, 10, 24, 12), 2)).toEqual([
    "2026-10-25 09:00 +1",
    "2026-10-26 09:00 +1",
  ]);
});

test("specs cockpit cannot read, or that never fire, are refused with a reason", () => {
  for (const bad of [
    "",
    "sometimes",
    "daily 25:00",
    "every 0 minutes",
    "61 * * * *",
    "* * * * 8",
    "5-1 * * * *",
    "every 40 days",
  ]) {
    expect(() => parseSpec(bad)).toThrow(SpecError);
  }
  expect(() => checkSpec("0 0 31 2 *")).toThrow("never fires");
});
