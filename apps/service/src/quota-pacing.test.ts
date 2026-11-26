import { expect, test } from "bun:test";
import { quotaHold, weeklyPace } from "@cockpit/protocol";

const now = Date.parse("2026-11-04T12:00:00Z");
const sample = (usedPercent: number) => ({
  observedAt: new Date(now).toISOString(),
  windows: [
    { minutes: 10080, usedPercent, resetAt: "2026-11-08T00:00:00Z" },
    { minutes: 300, usedPercent: 20, resetAt: "2026-11-04T14:00:00Z" },
  ],
});
test("weekly pacing uses provider percent, stays uncertain with stale or young evidence and retains the chosen reserve", () => {
  expect(weeklyPace(sample(30), now)).toEqual({ used: 30, projected: 60, daysLeft: 3.5 });
  expect(quotaHold(sample(30), 20, now)).toBeUndefined();
  expect(quotaHold(sample(45), 20, now)).toContain("projects 90%");
  expect(quotaHold(sample(85), 20, now)).toContain("reserve reached");
  expect(quotaHold(sample(30), 20, now + 900000)).toContain("stale");
  const young = sample(1);
  young.windows[0]!.resetAt = "2026-11-11T00:00:00Z";
  expect(quotaHold(young, 20, now)).toContain("Less than one");
  expect(quotaHold(undefined, 20, now)).toContain("unknown");
  const short = sample(30);
  short.windows[1]!.usedPercent = 100;
  expect(quotaHold(short, 20, now)).toContain("exhausted");
});
