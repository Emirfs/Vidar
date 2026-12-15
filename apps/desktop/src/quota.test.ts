import { expect, test } from "bun:test";
import type { AccountView } from "@vidar/protocol";
import { setLanguage } from "./i18n.tsx";
import { forecastLine, forecastWindow, mostUrgent, paceForecast, planLabel, urgentLine } from "./quota.ts";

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

test("the week's forecast follows the last 24 hours, and the mean pace on its first day", () => {
  // Four days in, 40% used, a quarter of it in the last day: 10% a day for the three days left.
  const week = quota([{ minutes: 10_080, usedPercent: 40, resetAt: NOW + 72 * HOUR }]);
  const window = week.windows[0] as PlanQuota["windows"][number];
  const recent = paceForecast(week, window, 0.25, NOW);
  expect(recent).toMatchObject({ recent: 10, perDay: 10, risk: "fine" });
  expect(recent.projected).toBeCloseTo(70);
  expect(recent.fullAt).toBeUndefined();
  // A busier last day runs out before the reset: 20% a day reaches 100% in three days.
  const busy = paceForecast(week, window, 0.5, NOW);
  expect(busy.risk).toBe("out");
  expect(busy.fullAt).toBe(NOW + 72 * HOUR);
  // Without the ledger's word, the mean since the reset: 40% in four days.
  const mean = paceForecast(week, window, undefined, NOW);
  expect(mean.recent).toBeUndefined();
  expect(mean.perDay).toBeCloseTo(10);
  expect(mean.projected).toBeCloseTo(70);

  // Twelve hours into the week the last day is the whole week: its mean pace, whatever the ledger says.
  const young = quota([{ minutes: 10_080, usedPercent: 5, resetAt: NOW + WEEK - 12 * HOUR }]);
  const early = paceForecast(young, young.windows[0] as PlanQuota["windows"][number], 0.9, NOW);
  expect(early.recent).toBeUndefined();
  expect(early.perDay).toBeCloseTo(10);
  expect(early.projected).toBeCloseTo(70);
});
