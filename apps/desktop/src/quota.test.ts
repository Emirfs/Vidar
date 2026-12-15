import { expect, test } from "bun:test";
import type { AccountView } from "@vidar/protocol";
import { setLanguage } from "./i18n.tsx";
import { forecastLine, forecastWindow, mostUrgent, planLabel, urgentLine } from "./quota.ts";
import { perDay, periods } from "./usagePeriods.ts";

const HOUR = 3_600_000;
const WEEK = 168 * HOUR;
const NOW = Date.parse("2026-12-15T12:00:00Z");
const iso = (at: number) => new Date(at).toISOString();

type PlanQuota = NonNullable<AccountView["quota"]>;

function quota(
  windows: { minutes: number; usedPercent: number; resetAt?: number }[],
  observedAt = NOW,
): PlanQuota {
  return {
    observedAt: iso(observedAt),
    windows: windows.map((w) => ({
      minutes: w.minutes,
      usedPercent: w.usedPercent,
      ...(w.resetAt === undefined ? {} : { resetAt: iso(w.resetAt) }),
    })),
  };
}

/** The forecast of a reading's first window, now. */
const first = (q: PlanQuota) => forecastWindow(q, q.windows[0] as PlanQuota["windows"][number], NOW);

function account(id: string, label: string, q: PlanQuota): AccountView {
  return {
    id,
    provider: "anthropic",
    label,
    kind: "oauth",
    order: 0,
    createdAt: iso(NOW),
    shared: false,
    quota: q,
  };
}

test("a window half gone at 47% ends the week at 94%, tight, with the even pace at half", () => {
  const q = quota([{ minutes: 10_080, usedPercent: 47, resetAt: NOW + WEEK / 2 }]);
  const f = first(q);
  expect(f.projected).toBeCloseTo(94);
  expect(f.pace).toBeCloseTo(50);
  expect(f.risk).toBe("tight");
  expect(f.fullAt).toBeUndefined();
});

test("a 5-hour window at 40% after one hour runs out 2.5 hours in", () => {
  const reset = NOW + 4 * HOUR;
  const q = quota([{ minutes: 300, usedPercent: 40, resetAt: reset }]);
  const f = first(q);
  expect(f.risk).toBe("out");
  expect(f.projected).toBeCloseTo(200);
  expect(f.fullAt).toBe(reset - 5 * HOUR + 2.5 * HOUR);
});

test("a stale reading projects from when it was read, not from now", () => {
  const observed = NOW - 2 * HOUR;
  const q = quota([{ minutes: 10_080, usedPercent: 25, resetAt: observed + WEEK / 2 }], observed);
  const f = first(q);
  expect(f.stale).toBe(true);
  expect(f.projected).toBeCloseTo(50);
  expect(f.risk).toBe("fine");
});

test("used up, started over, too early and without a reset", () => {
  const [full, over, early, open] = [
    quota([{ minutes: 300, usedPercent: 100, resetAt: NOW + HOUR }]),
    quota([{ minutes: 300, usedPercent: 90, resetAt: NOW - HOUR }]),
    quota([{ minutes: 10_080, usedPercent: 3, resetAt: NOW + WEEK - HOUR }]),
    quota([{ minutes: 10_080, usedPercent: 85 }]),
  ].map((q) => first(q));
  expect(full).toMatchObject({ risk: "out", fullAt: NOW });
  expect(over?.risk).toBe("unknown");
  // One hour of a week says too little: no forecast, and 3% is fine.
  expect(early?.risk).toBe("fine");
  expect(early?.projected).toBeUndefined();
  expect(open?.risk).toBe("tight");
  expect(open?.pace).toBeUndefined();
  expect(open?.projected).toBeUndefined();
});

test("the most urgent window is the one running out first, across accounts", () => {
  const work = account(
    "w",
    "Work",
    quota([
      { minutes: 300, usedPercent: 10, resetAt: NOW + 4 * HOUR },
      { minutes: 10_080, usedPercent: 47, resetAt: NOW + WEEK / 2 },
    ]),
  );
  const personal = account(
    "p",
    "Personal",
    quota([{ minutes: 300, usedPercent: 40, resetAt: NOW + 4 * HOUR }]),
  );
  const later = account("l", "Later", quota([{ minutes: 300, usedPercent: 30, resetAt: NOW + 4 * HOUR }]));
  const top = mostUrgent([work, later, personal], NOW);
  expect(top?.account.id).toBe("p");
  expect(mostUrgent([work], NOW)?.forecast.minutes).toBe(10_080);
  expect(mostUrgent([account("n", "None", quota([]))], NOW)).toBeUndefined();
});

test("the headline and the status line read as the owner says them", () => {
  const personal = account(
    "p",
    "Personal",
    quota([{ minutes: 10_080, usedPercent: 47, resetAt: NOW + WEEK / 2 }]),
  );
  const f = first(personal.quota as PlanQuota);
  expect(planLabel(personal)).toBe("Claude (Personal)");
  expect(planLabel(account("c", "Claude Max", quota([])))).toBe("Claude Max");
  setLanguage("tr");
  try {
    expect(forecastLine(planLabel(personal), f, NOW)).toBe("Claude (Personal) haftayı %94 ile bitirecek");
    expect(urgentLine(personal, f, NOW)).toStartWith("Claude %47 · ");
  } finally {
    setLanguage("en");
  }
  expect(forecastLine("Claude", f, NOW)).toBe("Claude will finish the week at 94%");
});

test("periods: today, the week from Monday, the month and its linear end", () => {
  const day = (d: string, tokens: number, billedUsd = 0) => ({ day: d, tokens, billedUsd, estimatedUsd: 0 });
  const days = [
    day("2026-11-30", 1000, 1),
    day("2026-12-01", 100, 1),
    day("2026-12-13", 10, 1),
    day("2026-12-14", 20, 1),
    day("2026-12-15", 30, 1),
  ];
  // Tuesday 15 December at noon: the week began on Monday the 14th; 14.5 days of the month have passed.
  const now = new Date(2026, 11, 15, 12);
  const sums = periods(days, now);
  expect(sums.today.tokens).toBe(30);
  expect(sums.week.tokens).toBe(50);
  expect(sums.month).toEqual({ tokens: 160, billedUsd: 4, estimatedUsd: 0 });
  expect(sums.monthEnd?.billedUsd).toBeCloseTo((4 * 31) / 14.5);
  expect(periods(days, new Date(2026, 11, 1, 6)).monthEnd).toBeUndefined();
  expect(perDay(days)).toEqual({ tokens: 232, billedUsd: 1, estimatedUsd: 0 });
});
