/**
 * The plan logins' weeks and the ledger behind them, shared by Home's usage bars and the Usage page: the
 * subscriptions with a weekly window, the ledger hour by hour since the oldest of their weeks began (and at
 * least the last seven days), which of its calls went to which plan, and each week's forecast at the recent
 * pace (`paceForecast`).
 */
import type { AccountView, LedgerReport, LedgerRow } from "@vidar/protocol";
import { useEffect } from "react";
import { forecastWindow, type PaceForecast, paceForecast, type WindowForecast } from "./quota.ts";
import { useStore } from "./store.tsx";

export const WEEK_MINUTES = 10_080;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = WEEK_MINUTES * 60_000;

type PlanQuota = NonNullable<AccountView["quota"]>;

/** A subscription login with a weekly window, before the ledger is read. */
export interface PlanLogin {
  account: AccountView;
  quota: PlanQuota;
  /** When the current week began; undefined when its reset is unknown or has passed. */
  start?: number;
}

export interface Plan extends PlanLogin {
  week: PaceForecast;
  short?: WindowForecast;
  models: { model: string; forecast: WindowForecast }[];
  /** The ledger's calls on this login this week, oldest hour first. */
  rows: LedgerRow[];
}

/** Each provider's colour family on the page: Claude's orange, ChatGPT's blue. */
export const TONE: Record<string, string> = { anthropic: "claude", openai: "codex" };

export function planLogins(accounts: readonly AccountView[], now: number): PlanLogin[] {
  const logins: PlanLogin[] = [];
  for (const account of accounts) {
    const quota = account.quota;
    const week = quota?.windows.find((w) => w.minutes === WEEK_MINUTES);
    if (account.kind !== "oauth" || !quota || !week) continue;
    const reset = week.resetAt ? Date.parse(week.resetAt) : undefined;
    logins.push({
      account,
      quota,
      ...(reset !== undefined && reset > now ? { start: reset - WEEK_MS } : {}),
    });
  }
  // Claude first, then ChatGPT; each provider's logins in their rotation order.
  return logins.sort(
    (a, b) =>
      (TONE[a.account.provider] ?? "~").localeCompare(TONE[b.account.provider] ?? "~") ||
      a.account.order - b.account.order,
  );
}

/** What a group of calls weighs against a plan: its API-price cost, else its new tokens in millions. */
export function weightOf(row: LedgerRow): number {
  const cost = row.billedUsd + row.estimatedUsd;
  return cost > 0 ? cost : (row.inputTokens + row.outputTokens + row.cacheWriteTokens) / 1e6;
}

/**
 * Whether the calls went to this login. Calls read from other engines' logs name no login: they are the
 * login's only when it is its provider's one.
 */
export function onLogin(row: LedgerRow, account: AccountView, sole: boolean): boolean {
  return row.provider === account.provider && (row.accountId === account.id || (sole && !row.accountId));
}

/** The logins with their week's calls and forecasts. Without the ledger every week runs at its mean pace. */
export function plansOf(logins: readonly PlanLogin[], report: LedgerReport | undefined, now: number): Plan[] {
  return logins.map((login) => {
    const { account, quota, start } = login;
    const sole = logins.filter((l) => l.account.provider === account.provider).length === 1;
    const rows =
      start === undefined || !report
        ? []
        : report.rows.filter((r) => Date.parse(r.hour) + HOUR_MS > start && onLogin(r, account, sole));
    const since = Date.parse(quota.observedAt) - DAY_MS;
    let total = 0;
    let recent = 0;
    for (const row of rows) {
      const weight = weightOf(row);
      total += weight;
      if (Date.parse(row.hour) + HOUR_MS > since) recent += weight;
    }
    const weekWindow = quota.windows.find((w) => w.minutes === WEEK_MINUTES) as PlanQuota["windows"][number];
    const short = quota.windows.find((w) => w.minutes < WEEK_MINUTES);
    return {
      ...login,
      rows,
      week: paceForecast(quota, weekWindow, total > 0 ? recent / total : undefined, now),
      ...(short ? { short: forecastWindow(quota, short, now) } : {}),
      models: (quota.modelWindows ?? []).map((w) => ({
        model: w.model,
        forecast: forecastWindow(quota, w, now),
      })),
    };
  });
}

/** Start of the hour, as the service starts its report. */
function hourOf(at: number): string {
  const date = new Date(at);
  date.setUTCMinutes(0, 0, 0);
  return date.toISOString();
}

/**
 * The ledger since the oldest shown week began, and at least since the start of the local day six days ago,
 * asked for again with each new plan reading and each new call. Home and the Usage page ask from the same
 * hour, so the one report the store keeps serves both. `always`: ask even with no plan login.
 */
export function useWeekLedger(
  logins: readonly PlanLogin[],
  now: number,
  always = false,
): LedgerReport | undefined {
  const { ledger, request, workspace } = useStore();
  const weekAgo = new Date(now);
  weekAgo.setHours(0, 0, 0, 0);
  weekAgo.setDate(weekAgo.getDate() - 6);
  const from = hourOf(Math.min(weekAgo.getTime(), ...logins.map((l) => l.start ?? Number.POSITIVE_INFINITY)));
  const read = logins
    .map((l) => l.quota.observedAt)
    .sort()
    .at(-1);
  const spend = workspace?.spendToday;
  const moved = `${spend?.billedUsd}:${spend?.estimatedUsd}`;
  const asking = always || logins.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: asks again when a reading or a call lands.
  useEffect(() => {
    if (asking) void request({ type: "ledger_query", from });
  }, [request, from, read, moved, asking]);
  return ledger?.from === from ? ledger : undefined;
}
