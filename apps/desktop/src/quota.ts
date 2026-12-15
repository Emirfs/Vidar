import type { AccountView } from "@vidar/protocol";
import { locale, percent, t } from "./i18n.tsx";

type PlanQuota = NonNullable<AccountView["quota"]>;
type QuotaWindow = PlanQuota["windows"][number];

/** A snapshot older than this, or a window past its reset, no longer tells the current usage. */
const STALE_MS = 15 * 60_000;

/** The window reset after the reading: its stored use is the old window's, and says nothing of the new one. */
export function startedOver(window: QuotaWindow, now: number): boolean {
  return window.resetAt !== undefined && Date.parse(window.resetAt) <= now;
}

export function isStale(quota: PlanQuota, window: QuotaWindow, now: number): boolean {
  return now - Date.parse(quota.observedAt) >= STALE_MS || startedOver(window, now);
}

export function windowLabel(minutes: number): string {
  if (minutes === 10_080) return t("Weekly");
  return minutes % 60 === 0 ? t("{hours}-hour", { hours: minutes / 60 }) : t("{minutes}-minute", { minutes });
}

function shortLabel(minutes: number): string {
  if (minutes === 10_080) return t("wk");
  return minutes % 60 === 0 ? t("{hours}h", { hours: minutes / 60 }) : t("{minutes}m", { minutes });
}

/**
 * `5h 40% · wk 62%`, shortest window first; `~` marks a stale number, `–` a window that started over since.
 * Undefined without windows.
 */
export function quotaSummary(quota: PlanQuota | undefined, now: number): string | undefined {
  if (!quota || quota.windows.length === 0) return undefined;
  return [...quota.windows]
    .sort((a, b) => a.minutes - b.minutes)
    .map((w) =>
      startedOver(w, now)
        ? `${shortLabel(w.minutes)} –`
        : `${shortLabel(w.minutes)} ${isStale(quota, w, now) ? "~" : ""}${percent(Math.round(w.usedPercent))}`,
    )
    .join(" · ");
}

/** From this share of a window, used or forecast, it reads as tight. */
export const TIGHT_AT = 80;
/** Before this share of a window has passed, one reading says too little about the pace to forecast. */
const MIN_ELAPSED = 1 / 20;

/**
 * - `fine`: the forecast stays under {@link TIGHT_AT}.
 * - `tight`: it ends between that and 100%.
 * - `out`: it is used up, or will be before the reset.
 * - `unknown`: the window started over after the last reading; nothing is known of it yet.
 */
export type WindowRisk = "fine" | "tight" | "out" | "unknown";

export interface WindowForecast {
  minutes: number;
  /** Percent used at the last reading. */
  used: number;
  stale: boolean;
  resetAt?: number;
  /** Percent of the window gone by now: where an even pace would have the use. Needs the reset. */
  pace?: number;
  /**
   * Percent used at the reset if use goes on at the mean rate since the window opened (linear). Undefined
   * without a reset, after it, or while too little of the window has passed.
   */
  projected?: number;
  /** When that rate reaches 100%, if before the reset; the reading's time when already used up. */
  fullAt?: number;
  risk: WindowRisk;
}

const riskOf = (share: number): WindowRisk => (share >= 100 ? "out" : share >= TIGHT_AT ? "tight" : "fine");

/**
 * A plan window's forecast: the use at the last reading spread evenly over the time the window has been
 * open, carried on to its reset. A window lasts `minutes` and ends at `resetAt`, so it opened `minutes`
 * before it.
 */
export function forecastWindow(quota: PlanQuota, window: QuotaWindow, now: number): WindowForecast {
  const used = window.usedPercent;
  const base = { minutes: window.minutes, used, stale: isStale(quota, window, now) };
  if (!window.resetAt) return { ...base, risk: riskOf(used) };
  const reset = Date.parse(window.resetAt);
  if (reset <= now) return { ...base, resetAt: reset, risk: "unknown" };
  const length = window.minutes * 60_000;
  const start = reset - length;
  const observed = Date.parse(quota.observedAt);
  const pace = Math.min(100, Math.max(0, ((now - start) / length) * 100));
  const withReset = { ...base, resetAt: reset, pace };
  if (used >= 100) return { ...withReset, fullAt: observed, risk: "out" };
  const elapsed = Math.min(length, observed - start);
  if (elapsed < length * MIN_ELAPSED) return { ...withReset, risk: riskOf(used) };
  const projected = (used * length) / elapsed;
  if (projected < 100) return { ...withReset, projected, risk: riskOf(projected) };
  return { ...withReset, projected, fullAt: start + (elapsed * 100) / used, risk: "out" };
}

const DAY_MS = 86_400_000;

export interface PaceForecast extends WindowForecast {
  /** Percent the window used in the last 24 hours, when the ledger tells it. */
  recent?: number;
  /** Percent per day the forecast carries on at. */
  perDay?: number;
}

/**
 * A window's forecast at the recent pace: the last 24 hours' use carried on to the reset. That use is the
 * window's use times `recentShare`, the part of the window's calls in the ledger made in those 24 hours.
 * During the window's first day, or when the ledger cannot tell (`recentShare` undefined), the pace is the
 * mean since the window opened (`forecastWindow`).
 */
export function paceForecast(
  quota: PlanQuota,
  window: QuotaWindow,
  recentShare: number | undefined,
  now: number,
): PaceForecast {
  const mean = forecastWindow(quota, window, now);
  if (mean.resetAt === undefined || mean.projected === undefined) return mean;
  const observed = Date.parse(quota.observedAt);
  const elapsed = observed - (mean.resetAt - window.minutes * 60_000);
  if (elapsed < DAY_MS || recentShare === undefined)
    return { ...mean, perDay: (mean.used * DAY_MS) / elapsed };
  const recent = mean.used * recentShare;
  const projected = mean.used + (recent * (mean.resetAt - observed)) / DAY_MS;
  const { fullAt: _, ...rest } = mean;
  return {
    ...rest,
    projected,
    ...(projected >= 100 ? { fullAt: observed + ((100 - mean.used) * DAY_MS) / recent } : {}),
    risk: riskOf(projected),
    recent,
    perDay: recent,
  };
}

/** Every window of an account, shortest first. Empty without a reading. */
export function forecastAccount(quota: PlanQuota | undefined, now: number): WindowForecast[] {
  if (!quota) return [];
  return quota.windows.map((w) => forecastWindow(quota, w, now)).sort((a, b) => a.minutes - b.minutes);
}

const RANK: Record<WindowRisk, number> = { out: 3, tight: 2, fine: 1, unknown: 0 };

/** Negative when `a` needs a look before `b`: the worse risk, then the earlier run-out, then the fuller. */
export function moreUrgent(a: WindowForecast, b: WindowForecast): number {
  return (
    RANK[b.risk] - RANK[a.risk] ||
    (a.fullAt ?? Number.POSITIVE_INFINITY) - (b.fullAt ?? Number.POSITIVE_INFINITY) ||
    (b.projected ?? b.used) - (a.projected ?? a.used)
  );
}

/** The window of these accounts that runs out first, with its account. Undefined when none reported one. */
export function mostUrgent(
  accounts: readonly AccountView[],
  now: number,
): { account: AccountView; forecast: WindowForecast } | undefined {
  let best: { account: AccountView; forecast: WindowForecast } | undefined;
  for (const account of accounts)
    for (const forecast of forecastAccount(account.quota, now))
      if (!best || moreUrgent(forecast, best.forecast) < 0) best = { account, forecast };
  return best;
}

/** The subscription's name: what the owner calls the plan, not the company. */
export function planName(account: AccountView): string {
  return account.provider === "anthropic"
    ? "Claude"
    : account.provider === "openai"
      ? "ChatGPT"
      : account.provider;
}

/** `Claude (Personal)`, or the label alone when it already names the plan. */
export function planLabel(account: AccountView): string {
  const plan = planName(account);
  return account.label.toLowerCase().includes(plan.toLowerCase())
    ? account.label
    : `${plan} (${account.label})`;
}

/** A moment ahead, as short as it reads: the time today, the weekday and time this week, else the date. */
export function whenLabel(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  if (Math.abs(at - now) < 6 * 86_400_000)
    return date.toLocaleString(locale(), { weekday: "long", hour: "2-digit", minute: "2-digit" });
  return date.toLocaleString(locale(), { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
}

/** `Claude 94% · Friday 14:00`: the plan, its use (`~` when stale) and the reset still ahead. */
export function urgentLine(account: AccountView, forecast: WindowForecast, now: number): string {
  const used = `${planName(account)} ${forecast.stale ? "~" : ""}${percent(Math.round(forecast.used))}`;
  return forecast.resetAt !== undefined && forecast.resetAt > now
    ? `${used} · ${whenLabel(forecast.resetAt, now)}`
    : used;
}

/** One sentence for a window: where it is heading, or why that is not known. */
export function forecastLine(name: string, forecast: WindowForecast, now: number): string {
  const window = windowLabel(forecast.minutes).toLocaleLowerCase(locale());
  const used = percent(Math.round(forecast.used));
  if (forecast.risk === "unknown")
    return t("{account}: the {window} window started over; its new use is not known yet", {
      account: name,
      window,
    });
  if (forecast.used >= 100)
    return forecast.resetAt
      ? t("{account}: the {window} limit is used up until {when}", {
          account: name,
          window,
          when: whenLabel(forecast.resetAt, now),
        })
      : t("{account}: the {window} limit is used up", { account: name, window });
  if (forecast.fullAt !== undefined)
    return t("{account} will use up the {window} limit around {when}", {
      account: name,
      window,
      when: whenLabel(forecast.fullAt, now),
    });
  if (forecast.projected !== undefined) {
    const end = percent(Math.round(forecast.projected));
    return forecast.minutes === 10_080
      ? t("{account} will finish the week at {percent}", { account: name, percent: end })
      : t("{account} will finish the {window} window at {percent}", { account: name, window, percent: end });
  }
  return forecast.resetAt
    ? t("{account}: {percent} of the {window} limit used, too early to tell", {
        account: name,
        window,
        percent: used,
      })
    : t("{account}: {percent} of the {window} limit used", { account: name, window, percent: used });
}
