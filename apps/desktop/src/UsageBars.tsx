/**
 * Where each subscription's week is heading, one row per plan login (Claude, ChatGPT) with a weekly window:
 * the use so far, coloured by the folders it went to (Vidar's ledger, when it can tell this login's use
 * apart), the hatched part the mean pace since the reset adds by the next one (`forecastWindow`), a tick
 * where an even pace would be by now, the reset time, and the 5-hour window and model windows (Opus) under
 * it. A window past its reset shows as started over, never its old use. Home shows the rows at the foot of
 * its board and, compact, at the foot of the side panel, each on its own solid sheet. Styled in
 * `styles/usage-bars.css`.
 */
import type { AccountView, LedgerReport, LedgerRow } from "@vidar/protocol";
import { useEffect, useState } from "react";
import { locale, percent, t } from "./i18n.tsx";
import { forecastWindow, planLabel, type WindowForecast, whenLabel, windowLabel } from "./quota.ts";
import { useStore } from "./store.tsx";
import { folderLabel, timeAgo, useAction, useNow } from "./ui.tsx";
import { dayOf } from "./usagePeriods.ts";

const WEEK_MINUTES = 10_080;
const WEEK_MS = WEEK_MINUTES * 60_000;
const DAY_MS = 86_400_000;
/** Folders shown as parts of their own; the rest share one. */
const PARTS = 4;
/** A part this wide (percent of the bar) or wider has its name written in it on the board. */
const NAMED_FROM = 16;

type Variant = "panel" | "board";

interface Part {
  key: string;
  label: string;
  /** Percent of the whole bar: the part's share of the week's use times the use. */
  width: number;
}

interface Plan {
  account: AccountView;
  quota: NonNullable<AccountView["quota"]>;
  week: WindowForecast;
  short?: WindowForecast;
  models: { model: string; forecast: WindowForecast }[];
}

const TONE: Record<string, string> = { anthropic: "claude", openai: "codex" };

function plansOf(accounts: readonly AccountView[], now: number): Plan[] {
  const plans: Plan[] = [];
  for (const account of accounts) {
    const quota = account.quota;
    const week = quota?.windows.find((w) => w.minutes === WEEK_MINUTES);
    if (account.kind !== "oauth" || !quota || !week) continue;
    const short = quota.windows.find((w) => w.minutes < WEEK_MINUTES);
    plans.push({
      account,
      quota,
      week: forecastWindow(quota, week, now),
      ...(short ? { short: forecastWindow(quota, short, now) } : {}),
      models: (quota.modelWindows ?? []).map((w) => ({
        model: w.model,
        forecast: forecastWindow(quota, w, now),
      })),
    });
  }
  // Claude first, then ChatGPT; each provider's logins in their rotation order.
  return plans.sort(
    (a, b) =>
      (TONE[a.account.provider] ?? "~").localeCompare(TONE[b.account.provider] ?? "~") ||
      a.account.order - b.account.order,
  );
}

/** Where the week's use went, by folder, as parts of the bar. Empty when the ledger cannot tell. */
function partsOf(plan: Plan, rows: readonly LedgerRow[], sole: boolean, homeDir: string | undefined): Part[] {
  const used = plan.week.risk === "unknown" ? 0 : Math.min(100, plan.week.used);
  if (used <= 0) return [];
  // Calls read from other engines' logs name no login: they are this plan's only when it is its provider's one.
  const mine = rows.filter(
    (r) =>
      r.provider === plan.account.provider && (r.accountId === plan.account.id || (sole && !r.accountId)),
  );
  const weights = new Map<string, number>();
  for (const row of mine) {
    const cost = row.billedUsd + row.estimatedUsd;
    const weight = cost > 0 ? cost : (row.inputTokens + row.outputTokens + row.cacheWriteTokens) / 1e6;
    weights.set(row.cwd ?? "", (weights.get(row.cwd ?? "") ?? 0) + weight);
  }
  const total = [...weights.values()].reduce((sum, w) => sum + w, 0);
  if (total <= 0) return [];
  const sorted = [...weights].sort((a, b) => b[1] - a[1]);
  const parts = sorted.slice(0, PARTS).map(([cwd, weight]) => ({
    key: cwd,
    label: cwd ? folderLabel(cwd, homeDir).split(/[\\/]/).filter(Boolean).at(-1) || "~" : t("Chats"),
    width: (weight / total) * used,
  }));
  const rest = sorted.slice(PARTS).reduce((sum, [, weight]) => sum + weight, 0);
  if (rest > 0) parts.push({ key: "\0other", label: t("Other"), width: (rest / total) * used });
  return parts;
}

/** The ledger of the days the shown weeks span, asked for again with each new plan reading. */
function useWeekLedger(plans: readonly Plan[], now: number): LedgerReport | undefined {
  const { ledger, request } = useStore();
  const start = Math.min(
    now - WEEK_MS,
    ...plans.map((p) => (p.week.resetAt !== undefined ? p.week.resetAt - WEEK_MS : now - WEEK_MS)),
  );
  const from = dayOf(new Date(start));
  const to = dayOf(new Date(now));
  const read =
    plans
      .map((p) => p.quota.observedAt)
      .sort()
      .at(-1) ?? "";
  const [report, setReport] = useState<LedgerReport>();
  useEffect(() => {
    if (ledger && ledger.from === from && ledger.to === to) setReport(ledger);
  }, [ledger, from, to]);
  useEffect(() => {
    if (plans.length > 0 && read) void request({ type: "ledger_query", from, to });
  }, [request, from, to, read, plans.length]);
  return report && report.from === from && report.to === to ? report : undefined;
}

function value(forecast: WindowForecast): string {
  if (forecast.risk === "unknown") return "–";
  return `${forecast.stale ? "~" : ""}${percent(Math.round(forecast.used))}`;
}

function headline(forecast: WindowForecast, now: number): string {
  if (forecast.risk === "unknown") return t("Started over; the new week is being read");
  if (forecast.used >= 100)
    return forecast.resetAt !== undefined
      ? t("Used up · resets {when}", { when: whenLabel(forecast.resetAt, now) })
      : t("Used up");
  if (forecast.fullAt !== undefined)
    return t("At this pace it runs out {when}", { when: whenLabel(forecast.fullAt, now) });
  if (forecast.projected !== undefined)
    return t("At this pace the week ends at {percent}", { percent: percent(Math.round(forecast.projected)) });
  return t("Too early to tell the pace");
}

/** The headline in a few words, for the panel's line beside the plan's name. */
function brief(forecast: WindowForecast, now: number): string | undefined {
  if (forecast.risk === "unknown") return t("started over");
  if (forecast.used >= 100) return t("used up");
  if (forecast.fullAt !== undefined) return t("runs out {when}", { when: whenLabel(forecast.fullAt, now) });
  if (forecast.projected !== undefined)
    return t("at this pace {percent}", { percent: percent(Math.round(forecast.projected)) });
  return undefined;
}

function resetLine(forecast: WindowForecast, now: number): string | undefined {
  if (forecast.resetAt === undefined) return undefined;
  return forecast.resetAt > now
    ? t("resets {when}", { when: whenLabel(forecast.resetAt, now) })
    : t("started over");
}

/** The week's days under the bar, from the window's start; today is named. */
function Days({ forecast, now }: { forecast: WindowForecast; now: number }) {
  if (forecast.resetAt === undefined || forecast.resetAt <= now) return null;
  const start = forecast.resetAt - WEEK_MS;
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: "short" });
  return (
    <div className="ub-days" aria-hidden="true">
      {Array.from({ length: 7 }, (_, day) => {
        const from = start + day * DAY_MS;
        const today = now >= from && now < from + DAY_MS;
        return (
          <span key={from} data-today={today || undefined} style={{ left: `${((day + 0.5) / 7) * 100}%` }}>
            {today ? t("today") : weekday.format(new Date(from + DAY_MS / 2))}
          </span>
        );
      })}
    </div>
  );
}

function PlanRow({
  plan,
  parts,
  variant,
  now,
}: {
  plan: Plan;
  parts: Part[];
  variant: Variant;
  now: number;
}) {
  const { week, short } = plan;
  const known = week.risk !== "unknown";
  const used = known ? Math.min(100, week.used) : 0;
  const ahead = known && week.projected !== undefined ? Math.max(0, Math.min(100, week.projected) - used) : 0;
  // Once past, the headline already says the week started over.
  const reset = known ? resetLine(week, now) : undefined;
  const line = headline(week, now);
  const note = variant === "panel" ? brief(week, now) : undefined;
  return (
    <section
      className="ub-plan"
      data-tone={TONE[plan.account.provider] ?? "other"}
      data-risk={week.risk}
      aria-label={planLabel(plan.account)}
      title={variant === "panel" ? line : undefined}
    >
      <div className="ub-head">
        <i className="ub-mark" aria-hidden="true" />
        <strong className="ub-name">{planLabel(plan.account)}</strong>
        {note && <span className="ub-brief">{note}</span>}
        {variant === "board" && reset && <span className="ub-reset">{reset}</span>}
        <em className="ub-value num">{value(week)}</em>
      </div>
      {variant === "board" && <p className="ub-line">{line}</p>}
      <div
        className="ub-track"
        role="img"
        aria-label={t("{used} used, {pace} of the week gone by", {
          used: value(week),
          pace: week.pace === undefined ? "–" : percent(Math.round(week.pace)),
        })}
      >
        {parts.length > 0 ? (
          parts.map((part, index) => (
            <i
              key={part.key}
              className="ub-part"
              data-part={index + 1}
              style={{ width: `${part.width}%` }}
              title={`${part.label} · ${percent(Math.round(part.width))}`}
            >
              {variant === "board" && part.width >= NAMED_FROM && (
                <span>
                  {part.label} <b className="num">{Math.round(part.width)}</b>
                </span>
              )}
            </i>
          ))
        ) : (
          <i className="ub-part" style={{ width: `${used}%` }} />
        )}
        {ahead > 0 && <i className="ub-ahead" style={{ width: `${ahead}%` }} />}
        {week.pace !== undefined && (
          <i
            className="ub-pace"
            style={{ left: `${week.pace}%` }}
            title={t("An even pace would be at {percent} now", { percent: percent(Math.round(week.pace)) })}
          />
        )}
      </div>
      {variant === "board" && <Days forecast={week} now={now} />}
      <div className="ub-foot num">
        {short && (
          <span
            className="ub-short"
            data-risk={short.risk}
            title={short.resetAt !== undefined ? resetLine(short, now) : undefined}
          >
            {short.minutes % 60 === 0
              ? t("{hours} hours", { hours: short.minutes / 60 })
              : windowLabel(short.minutes)}{" "}
            {variant === "board" && (
              <span className="ub-mini" aria-hidden="true">
                <i style={{ width: `${short.risk === "unknown" ? 0 : Math.min(100, short.used)}%` }} />
              </span>
            )}
            {value(short)}
            {variant === "board" && short.resetAt !== undefined && ` · ${resetLine(short, now)}`}
          </span>
        )}
        {plan.models.map(({ model, forecast }) => (
          <span key={model} className="ub-model" data-risk={forecast.risk}>
            {model} {value(forecast)}
          </span>
        ))}
        {variant === "panel" && reset && <span className="ub-reset">{reset}</span>}
      </div>
    </section>
  );
}

export function UsageBars({ variant }: { variant: Variant }) {
  const { workspace, request } = useStore();
  // The pace tick and the reset times move by the minute.
  const now = useNow(60_000);
  const plans = plansOf(workspace?.accounts ?? [], now);
  const report = useWeekLedger(plans, now);
  const refresh = useAction(() => request({ type: "quota_refresh" }));
  if (plans.length === 0) return null;
  const oldest = plans.map((p) => p.quota.observedAt).sort()[0] ?? "";
  return (
    <div className="ub" data-variant={variant}>
      <div className="ub-plans">
        {plans.map((plan) => (
          <PlanRow
            key={plan.account.id}
            plan={plan}
            parts={partsOf(
              plan,
              report?.rows ?? [],
              plans.filter((p) => p.account.provider === plan.account.provider).length === 1,
              workspace?.homeDir,
            )}
            variant={variant}
            now={now}
          />
        ))}
      </div>
      <div className="ub-status">
        <span className="ub-dot" data-stale={now - Date.parse(oldest) > 15 * 60_000 || undefined} />
        {t("updated {ago}", { ago: timeAgo(oldest, now) })}
        <button
          type="button"
          className="ub-refresh"
          onClick={() => void refresh.trigger()}
          disabled={refresh.busy}
          data-busy={refresh.busy || undefined}
          title={t("Read the plan limits now")}
          aria-label={t("Read the plan limits now")}
        >
          ↻
        </button>
      </div>
    </div>
  );
}
