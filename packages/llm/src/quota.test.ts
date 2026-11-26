import { expect, test } from "bun:test";
import { planQuota } from "./quota.ts";

const at = new Date("2026-01-01T00:00:00Z");
test("a missing measurement stays unknown; minutes, fractions and percents are not interchangeable", () => {
  const headers = new Headers({
    "x-codex-primary-window-minutes": "60",
    "x-codex-primary-used-percent": "12.5",
    "x-codex-primary-reset-at": "1767229200",
    "x-codex-secondary-used-percent": "33",
    "anthropic-ratelimit-unified-7d-utilization": "0.25",
    "anthropic-ratelimit-unified-5h-utilization": "0",
    "retry-after": "60",
  });
  expect(planQuota("openai", headers, at)?.windows).toEqual([
    { minutes: 60, usedPercent: 12.5, resetAt: "2026-01-01T01:00:00.000Z" },
  ]);
  expect(planQuota("anthropic", headers, at)?.windows).toEqual([
    { minutes: 300, usedPercent: 0 },
    { minutes: 10080, usedPercent: 25 },
  ]);
  expect(planQuota("local", headers, at)).toBeUndefined();
  expect(
    planQuota(
      "anthropic",
      new Headers({ "anthropic-ratelimit-unified-7d-utilization": "1.7", "retry-after": "30" }),
      at,
    ),
  ).toBeUndefined();
});
