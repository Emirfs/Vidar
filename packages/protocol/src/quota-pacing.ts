import type { AccountView } from "./index.ts";

/** Only a pacing estimate: assume consumption continues at the mean rate since this window opened. */
export function weeklyPace(
  quota: AccountView["quota"],
  now: number,
): { reason: string } | { used: number; projected: number; daysLeft: number } {
  const week = quota?.windows.find((w) => w.minutes === 10_080);
  if (!quota || !week?.resetAt) return { reason: "The weekly window or its reset is unknown." };
  const observed = Date.parse(quota.observedAt),
    reset = Date.parse(week.resetAt);
  if (now < observed || now - observed >= 900_000 || now >= reset)
    return { reason: "The last weekly quota is stale." };
  const day = 86_400_000;
  const elapsed = 7 - (reset - observed) / day;
  if (elapsed < 1 || elapsed > 7)
    return { reason: "Less than one complete day in the reported weekly window, or inconsistent reset." };
  return {
    used: week.usedPercent,
    projected: (week.usedPercent * 7) / elapsed,
    daysLeft: (reset - now) / day,
  };
}

/** A guarded job never treats an unknown or reset balance as fresh capacity. */
export function quotaHold(quota: AccountView["quota"], reserve: number, now: number): string | undefined {
  const pace = weeklyPace(quota, now);
  if ("reason" in pace) return pace.reason;
  if (pace.used >= 100 - reserve) return `Weekly reserve reached (${reserve}% retained).`;
  if (pace.projected >= 100 - reserve)
    return `Current pace projects ${Math.round(pace.projected)}% use before reset; retaining ${reserve}%.`;
  const short = quota?.windows.filter((w) => w.minutes <= 300);
  if (!short?.length || short.some((w) => !w.resetAt || Date.parse(w.resetAt) <= now))
    return "The short window or its next reset is unknown.";
  if (short.some((w) => w.usedPercent >= 100)) return "The reported short window is exhausted.";
  return undefined;
}

/**
 * When the provider said an exhausted short (≤ 5 h) window resets: the latest such reset still ahead, so a
 * retry is aimed after every exhausted window. Undefined when none is exhausted or the reset is unknown.
 */
export function shortWindowReset(quota: AccountView["quota"], now: number): number | undefined {
  const resets = (quota?.windows ?? [])
    .filter((w) => w.minutes <= 300 && w.usedPercent >= 100 && w.resetAt && Date.parse(w.resetAt) > now)
    .map((w) => Date.parse(w.resetAt as string));
  return resets.length ? Math.max(...resets) : undefined;
}
