import type { AccountView } from "@vidar/protocol";
import { locale, percent, t } from "./i18n.tsx";

type PlanQuota = NonNullable<AccountView["quota"]>;
type QuotaWindow = PlanQuota["windows"][number];

/** A snapshot older than this, or a window past its reset, no longer tells the current usage. */
const STALE_MS = 15 * 60_000;

export function isStale(quota: PlanQuota, window: QuotaWindow, now: number): boolean {
  return (
    now - Date.parse(quota.observedAt) >= STALE_MS ||
    (window.resetAt !== undefined && Date.parse(window.resetAt) <= now)
  );
}

export function windowLabel(minutes: number): string {
  if (minutes === 10_080) return t("Weekly");
  return minutes % 60 === 0 ? t("{hours}-hour", { hours: minutes / 60 }) : t("{minutes}-minute", { minutes });
}

function shortLabel(minutes: number): string {
  if (minutes === 10_080) return t("wk");
  return minutes % 60 === 0 ? t("{hours}h", { hours: minutes / 60 }) : t("{minutes}m", { minutes });
}

/** `5h 40% · wk 62%`, shortest window first; `~` marks a stale number. Undefined without windows. */
export function quotaSummary(quota: PlanQuota | undefined, now: number): string | undefined {
  if (!quota || quota.windows.length === 0) return undefined;
  return [...quota.windows]
    .sort((a, b) => a.minutes - b.minutes)
    .map(
      (w) =>
        `${shortLabel(w.minutes)} ${isStale(quota, w, now) ? "~" : ""}${percent(Math.round(w.usedPercent))}`,
    )
    .join(" · ");
}

/** One line per window with its reset time, for a tooltip. */
export function quotaDetail(quota: PlanQuota, now: number): string {
  return [...quota.windows]
    .sort((a, b) => a.minutes - b.minutes)
    .map(
      (w) =>
        `${t("{window}: {percent}% used", { window: windowLabel(w.minutes), percent: Number(w.usedPercent.toFixed(2)) })}${isStale(quota, w, now) ? t(" (stale)") : ""}, ` +
        (w.resetAt
          ? t("resets {when}", { when: new Date(w.resetAt).toLocaleString(locale()) })
          : t("reset unknown")),
    )
    .join("\n");
}
