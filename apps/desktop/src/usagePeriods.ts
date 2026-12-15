/** Tokens and money of the ledger's days, added up by today, this week, this month and per day. */
import type { LedgerDay } from "@vidar/protocol";

export interface PeriodSum {
  tokens: number;
  billedUsd: number;
  estimatedUsd: number;
}

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` of a local day. */
export const dayOf = (at: Date): string => at.toLocaleDateString("sv");

function sum(days: readonly LedgerDay[]): PeriodSum {
  const total = { tokens: 0, billedUsd: 0, estimatedUsd: 0 };
  for (const d of days) {
    total.tokens += d.tokens;
    total.billedUsd += d.billedUsd;
    total.estimatedUsd += d.estimatedUsd;
  }
  return total;
}

export interface Periods {
  today: PeriodSum;
  /** Since Monday. */
  week: PeriodSum;
  /** Since the 1st. */
  month: PeriodSum;
  /**
   * The month's total at its end if use goes on at the mean rate since the 1st (linear); undefined during
   * the month's first day, when one day's rate says too little.
   */
  monthEnd?: PeriodSum;
}

/** Sums of `days` (oldest first, any range that reaches back to the 1st and to Monday) as of `now`. */
export function periods(days: readonly LedgerDay[], now: Date): Periods {
  const today = dayOf(now);
  const monday = dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7)));
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const month = sum(days.filter((d) => d.day >= dayOf(first) && d.day <= today));
  const elapsed = (now.getTime() - first.getTime()) / DAY_MS;
  const length = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const scale = length / elapsed;
  return {
    today: sum(days.filter((d) => d.day === today)),
    week: sum(days.filter((d) => d.day >= monday && d.day <= today)),
    month,
    ...(elapsed >= 1
      ? {
          monthEnd: {
            tokens: Math.round(month.tokens * scale),
            billedUsd: month.billedUsd * scale,
            estimatedUsd: month.estimatedUsd * scale,
          },
        }
      : {}),
  };
}

/** The mean of `days` per day, counting the days without use. */
export function perDay(days: readonly LedgerDay[]): PeriodSum {
  const total = sum(days);
  const count = Math.max(1, days.length);
  return {
    tokens: Math.round(total.tokens / count),
    billedUsd: total.billedUsd / count,
    estimatedUsd: total.estimatedUsd / count,
  };
}
