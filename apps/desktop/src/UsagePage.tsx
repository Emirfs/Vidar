/**
 * Usage: where each plan login's week is heading and what it went to. Per subscription a headline at the
 * recent pace (`paceForecast`) with the margin to an even pace, the 5-hour window and the reset; the week's
 * bar split by bot in their colours, with "now" (where an even pace would be) and the hatched part the pace
 * adds; a cumulative chart of the week per plan, stacked by bot, with the even pace dashed, the forecast and
 * weekends shaded; a table of the week by bot (chats without a bot are "Direct") with each one's share of
 * every plan, its tokens and what the work would cost at API prices; and, folded, each plan's windows (Opus
 * too), models, tokens and where the numbers come from, the plan notifications and the daily budgets.
 * Hovering a bot lights it up everywhere; clicking it opens its week in the right panel. The pane's header
 * carries the page's name and how fresh the plan readings are (`UsageFreshness`). A subscription login whose
 * plan use cannot be read (ChatGPT's) is listed apart with what Vidar used through it (`UnreadPlan`). Styled in
 * `styles/usage.css`.
 */
import type {
  AccountView,
  BotView,
  LedgerReport,
  LedgerRow,
  LedgerSource,
  PaneView,
  WorkspaceState,
} from "@vidar/protocol";
import { type CSSProperties, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { ROLE_LABEL } from "./BotSetup.tsx";
import { Budgets, money } from "./Budgets.tsx";
import { botHue, Face, moodOf } from "./Face.tsx";
import { locale, msg, percent, t } from "./i18n.tsx";
import { EVENT_LABEL } from "./NotifySettings.tsx";
import { PaneFocusContext, useNav } from "./nav.tsx";
import type { NoticeEvent } from "./notices.ts";
import { loadNotifySettings, requestNotifyPermission, saveNotifySettings } from "./notify.ts";
import { publishPanelViews, showPanelView } from "./panelViews.ts";
import { type PaceForecast, planName, whenLabel } from "./quota.ts";
import { useStore } from "./store.tsx";
import { resetLine, value } from "./UsageBars.tsx";
import { formatTokens, timeAgo, useAction, useNow } from "./ui.tsx";
import {
  DAY_MS,
  HOUR_MS,
  onLogin,
  type Plan,
  planLogins,
  plansOf,
  TONE,
  useWeekLedger,
  WEEK_MINUTES,
  weightOf,
} from "./usagePlans.ts";

const WEEK_MS = WEEK_MINUTES * 60_000;
/** Chats and runs with no bot behind them, and other engines' logs: the owner's own work. */
const DIRECT = "direct";
/** A bar part this wide (percent) or wider shows its name and share; from `NAMED_FROM` its name alone. */
const SHARE_FROM = 9;
const NAMED_FROM = 7;
/** The right panel's costliest conversations. */
const TOP_SESSIONS = 5;
const PANEL_TAB = "usage/who";
const PLAN_EVENTS: readonly NoticeEvent[] = ["planHigh", "planWindow", "planPace"];

const SOURCE_NAME: Record<LedgerSource, string> = {
  vidar: msg("Vidar agent"),
  chat: msg("Chats"),
  memory: msg("Memory selection"),
  consult: msg("Consultations answered"),
  "claude-code": "Claude Code",
  omp: "omp",
};

/** Who did the work: a bot, or the owner directly. */
interface Who {
  key: string;
  name: string;
  /** What the bot does; for the owner, their own chats. */
  what: string;
  color: string;
  bot?: BotView;
  hue?: number;
}

/** One who's week: what it used, of which plan, and the rows behind it. */
interface WhoWeek {
  who: Who;
  tokens: number;
  usd: number;
  /** Percent of each plan's week, by account id. */
  shares: Map<string, number>;
  rows: LedgerRow[];
}

interface PlanView {
  plan: Plan;
  /** Who used the week, biggest first, each as percent of the whole limit. */
  parts: { who: Who; width: number }[];
  /** Hours from the week's start to the reading. */
  hours: number;
  /** Each part's use, cumulative, in percent of the limit, hour by hour from the start. */
  series: { who: Who; points: number[] }[];
}

interface UsageView {
  plans: PlanView[];
  week: WhoWeek[];
  /** Bots that did nothing this week. */
  idle: Who[];
}

const tokensOf = (row: LedgerRow) => row.inputTokens + row.outputTokens + row.cacheWriteTokens;

function whoOf(key: string, workspace: WorkspaceState | undefined): Who {
  const bot = key === DIRECT ? undefined : workspace?.bots.find((b) => b.id === key);
  if (!bot)
    return {
      key,
      name: key === DIRECT ? t("Direct") : t("Removed bot"),
      what: key === DIRECT ? t("your chats and other tools") : "",
      color: "var(--us-direct)",
    };
  const hue = botHue(bot, workspace?.devices.list ?? []);
  return { key, name: bot.name, what: t(ROLE_LABEL[bot.role]), color: `oklch(0.76 0.11 ${hue})`, bot, hue };
}

function usageView(
  plans: readonly Plan[],
  report: LedgerReport | undefined,
  workspace: WorkspaceState | undefined,
  now: number,
): UsageView {
  const whos = new Map<string, Who>();
  const who = (key: string) => {
    const found = whos.get(key) ?? whoOf(key, workspace);
    whos.set(key, found);
    return found;
  };

  const planViews = plans.map((plan): PlanView => {
    const observed = Date.parse(plan.quota.observedAt);
    const start = plan.start ?? observed;
    const hours = Math.max(1, (observed - start) / HOUR_MS);
    const steps = Math.ceil(hours);
    const weights = new Map<string, number[]>();
    let total = 0;
    for (const row of plan.rows) {
      const key = row.botId ?? DIRECT;
      const at = Math.min(steps, Math.max(1, Math.floor((Date.parse(row.hour) - start) / HOUR_MS) + 1));
      const series = weights.get(key) ?? new Array<number>(steps + 1).fill(0);
      weights.set(key, series);
      const weight = weightOf(row);
      series[at] = (series[at] ?? 0) + weight;
      total += weight;
    }
    const used = plan.week.risk === "unknown" ? 0 : Math.min(100, plan.week.used);
    const scale = total > 0 ? used / total : 0;
    const series = [...weights]
      .map(([key, hourly]) => {
        let sum = 0;
        const points = hourly.map((w) => {
          sum += w;
          return sum * scale;
        });
        return { who: who(key), points };
      })
      .sort((a, b) => (b.points.at(-1) ?? 0) - (a.points.at(-1) ?? 0));
    return {
      plan,
      parts: series.map((s) => ({ who: s.who, width: s.points.at(-1) ?? 0 })),
      hours,
      series,
    };
  });

  // Each call counts once: in its plan's week, or, on no plan (an API key, a local model), in the last 7 days.
  const sums = new Map<string, WhoWeek>();
  const weekAgo = now - WEEK_MS;
  const sole = (plan: Plan) => plans.filter((p) => p.account.provider === plan.account.provider).length === 1;
  const planTotals = new Map(plans.map((p) => [p.account.id, p.rows.reduce((s, r) => s + weightOf(r), 0)]));
  for (const row of report?.rows ?? []) {
    const plan = plans.find((p) => onLogin(row, p.account, sole(p)));
    const hourEnd = Date.parse(row.hour) + HOUR_MS;
    if (plan ? plan.start === undefined || hourEnd <= plan.start : hourEnd <= weekAgo) continue;
    const key = row.botId ?? DIRECT;
    const sum: WhoWeek = sums.get(key) ?? { who: who(key), tokens: 0, usd: 0, shares: new Map(), rows: [] };
    sums.set(key, sum);
    sum.tokens += tokensOf(row);
    sum.usd += row.billedUsd + row.estimatedUsd;
    sum.rows.push(row);
    const total = plan ? (planTotals.get(plan.account.id) ?? 0) : 0;
    if (plan && total > 0 && plan.week.risk !== "unknown") {
      const share = (weightOf(row) / total) * Math.min(100, plan.week.used);
      sum.shares.set(plan.account.id, (sum.shares.get(plan.account.id) ?? 0) + share);
    }
  }
  const week = [...sums.values()].sort((a, b) => b.usd - a.usd || b.tokens - a.tokens);
  const idle = (workspace?.bots ?? []).filter((b) => !sums.has(b.id)).map((b) => who(b.id));
  return { plans: planViews, week, idle };
}

/** A day ahead in a word or two: today, tomorrow, the weekday this week, else the date. */
function dayLabel(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return t("today");
  today.setDate(today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return t("tomorrow");
  if (at - now < 6 * DAY_MS) return date.toLocaleDateString(locale(), { weekday: "long" });
  return date.toLocaleDateString(locale(), { day: "numeric", month: "long" });
}

/** `text` (marked with `msg`) translated, with `vars[key]` set in emphasis. */
function emphasized(text: string, vars: Record<string, string>, key: string): ReactNode {
  const [before, after] = t(text, { ...vars, [key]: "\u0001" }).split("\u0001");
  return (
    <>
      {before}
      <em>{vars[key]}</em>
      {after}
    </>
  );
}

const round = (share: number) => percent(Math.round(share));

/** Dollars at a glance: whole from $10 on, cents below. */
const dollars = (usd: number) => (usd >= 10 ? `$${Math.round(usd).toLocaleString("en-US")}` : money(usd));

function headline(week: PaceForecast, now: number): ReactNode {
  if (week.risk === "unknown") return t("Started over; the new week is being read");
  if (week.used >= 100)
    return week.resetAt !== undefined
      ? t("Used up · resets {when}", { when: whenLabel(week.resetAt, now) })
      : t("Used up");
  if (week.projected === undefined || week.resetAt === undefined) return t("Too early to tell the pace");
  if (week.fullAt !== undefined)
    return emphasized(msg("At this pace it runs out {when}"), { when: whenLabel(week.fullAt, now) }, "when");
  const day = dayLabel(week.resetAt, now);
  return week.risk === "tight"
    ? emphasized(msg("At this pace {day} {percent}"), { day, percent: round(week.projected) }, "percent")
    : emphasized(msg("Easy · {day} {percent}"), { day, percent: `~${round(week.projected)}` }, "percent");
}

/** The pace and what the rest of the week allows a day. */
function subline(week: PaceForecast, observed: number): ReactNode {
  if (week.perDay === undefined || week.resetAt === undefined || week.used >= 100) return null;
  const pace =
    week.recent !== undefined
      ? emphasized(msg("{percent} went in the last 24 hours"), { percent: round(week.recent) }, "percent")
      : emphasized(msg("About {percent} a day"), { percent: `~${round(week.perDay)}` }, "percent");
  const allowed = (100 - week.used) / Math.max(1 / 24, (week.resetAt - observed) / DAY_MS);
  const room =
    week.risk !== "fine"
      ? t("at most {percent} a day", { percent: round(allowed) })
      : allowed >= 3 * week.perDay
        ? t("plenty to spare")
        : t("room for {percent} a day", { percent: round(allowed) });
  return (
    <>
      {pace} · {room}
    </>
  );
}

const TONE_OF = { fine: "ok", tight: "warn", out: "over", unknown: "unknown" } as const;

function PlanName({ account }: { account: AccountView }) {
  const name = planName(account);
  const label = account.label;
  return (
    <span className="us-plan-name">
      <i className="us-logo" data-tone={TONE[account.provider] ?? "other"} aria-hidden="true" />
      {name}
      {!label.toLowerCase().includes(name.toLowerCase()) && <b>{label}</b>}
    </span>
  );
}

/** The local days of the week under a bar or a chart: each at its middle, today named. */
function Ticks({ start, now }: { start: number; now: number }) {
  const ticks: { at: number; label: string; today: boolean }[] = [];
  const day = new Date(start);
  day.setHours(24, 0, 0, 0);
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: "short" });
  for (; day.getTime() < start + WEEK_MS; day.setDate(day.getDate() + 1)) {
    const middle = day.getTime() + DAY_MS / 2;
    const x = ((middle - start) / WEEK_MS) * 100;
    if (x > 97) continue;
    const today = new Date(now).toDateString() === day.toDateString();
    ticks.push({ at: x, label: today ? t("today") : weekday.format(day), today });
  }
  return (
    <div className="us-ticks" aria-hidden="true">
      {ticks.map((tick) => (
        <span key={tick.at} data-today={tick.today || undefined} style={{ left: `${tick.at}%` }}>
          {tick.label}
        </span>
      ))}
    </div>
  );
}

interface Lit {
  hot?: string;
  pick: (key: string) => void;
}

/** Attributes of an element that stands for a who: lit while it is hovered anywhere. */
const whoProps = (key: string, lit: Lit) => ({ "data-who": key, "data-on": lit.hot === key || undefined });

function PlanCard({ view, lit, now }: { view: PlanView; lit: Lit; now: number }) {
  const { plan, parts } = view;
  const { week, short } = plan;
  const observed = Date.parse(plan.quota.observedAt);
  const known = week.risk !== "unknown";
  const used = known ? Math.min(100, week.used) : 0;
  const ahead = known && week.projected !== undefined ? Math.max(0, Math.min(100, week.projected) - used) : 0;
  const margin = known && week.pace !== undefined ? Math.round(week.pace - week.used) : undefined;
  const reset = known ? resetLine(week, now) : undefined;
  const shortHot = short !== undefined && short.fullAt !== undefined && short.used < 100;
  return (
    <section className="us-plan" data-tone={TONE_OF[week.risk]} aria-label={planName(plan.account)}>
      <div className="us-plan-head">
        <PlanName account={plan.account} />
        <h2>{headline(week, now)}</h2>
        <p>{subline(week, observed)}</p>
      </div>
      <div className="us-plan-week">
        <div className="us-plan-top">
          <b className="us-pct num">{value(week)}</b>
          {margin !== undefined && (
            <span className="us-chip">
              {margin >= 0
                ? t("{points} points to spare", { points: margin })
                : t("{points} points ahead of even pace", { points: -margin })}
            </span>
          )}
          {short && (
            <span
              className="us-five num"
              data-hot={shortHot || undefined}
              title={resetLine(short, now) ?? undefined}
            >
              {t("{hours} hours", { hours: Math.round(short.minutes / 60) })}
              <span className="us-mini" aria-hidden="true">
                <i style={{ width: `${short.risk === "unknown" ? 0 : Math.min(100, short.used)}%` }} />
              </span>
              <em>{value(short)}</em>
              {shortHot && short.fullAt !== undefined ? (
                <span className="us-five-warn">
                  · {t("runs out {when}", { when: whenLabel(short.fullAt, now) })}
                </span>
              ) : (
                short.resetAt !== undefined &&
                short.resetAt > now && <span>· {whenLabel(short.resetAt, now)}</span>
              )}
            </span>
          )}
          {reset && <span className="us-reset">{reset}</span>}
        </div>
        <div
          className="us-bar"
          role="img"
          aria-label={t("{used} used, {pace} of the week gone by", {
            used: value(week),
            pace: week.pace === undefined ? "–" : round(week.pace),
          })}
        >
          {parts.length > 0 ? (
            parts.map(({ who, width }) => (
              <button
                key={who.key}
                type="button"
                className="us-seg"
                {...whoProps(who.key, lit)}
                style={{ width: `${width}%`, "--us-c": who.color } as CSSProperties}
                title={`${who.name} · ${round(width)}`}
                onClick={() => lit.pick(who.key)}
              >
                {width >= SHARE_FROM ? (
                  <>
                    {who.name} <span className="num">{Math.round(width)}</span>
                  </>
                ) : width >= NAMED_FROM ? (
                  who.name
                ) : null}
              </button>
            ))
          ) : (
            <i className="us-seg us-seg-plain" style={{ width: `${used}%` }} />
          )}
          {ahead > 0 && (
            <i
              className="us-ahead"
              style={{ width: `${ahead}%` }}
              title={t("At this pace {percent}", { percent: round(week.projected ?? 0) })}
            />
          )}
          {week.pace !== undefined && (
            <i
              className="us-now"
              style={{ left: `${week.pace}%` }}
              title={t("Now: past this line the use is ahead of an even pace")}
            />
          )}
        </div>
        {plan.start !== undefined && <Ticks start={plan.start} now={now} />}
      </div>
    </section>
  );
}

const X = (hours: number) => (hours / 168) * 1000;
const Y = (share: number) => 100 - share;

function PlanChart({ view, lit, now }: { view: PlanView; lit: Lit; now: number }) {
  const { plan, series, hours } = view;
  const { week } = plan;
  const start = plan.start;
  const known = week.risk !== "unknown";
  const used = known ? Math.min(100, week.used) : 0;
  const shapes = useMemo(() => {
    if (start === undefined) return undefined;
    const steps = series[0]?.points.length ?? 0;
    const at = (i: number) => X(Math.min(i, hours)).toFixed(1);
    let base = new Array<number>(steps).fill(0);
    const areas = series.map(({ who, points }) => {
      const top = points.map((p, i) => (base[i] ?? 0) + p);
      const upper = top.map((v, i) => `${i ? "L" : "M"}${at(i)},${Y(v).toFixed(2)}`).join("");
      const lower = base
        .map((v, i) => [i, v] as const)
        .reverse()
        .map(([i, v]) => `L${at(i)},${Y(v).toFixed(2)}`)
        .join("");
      base = top;
      return { who, d: `${upper}${lower}Z` };
    });
    const line = base.map((v, i) => `${i ? "L" : "M"}${at(i)},${Y(v).toFixed(2)}`).join("");
    const bands: { x: number; width: number }[] = [];
    const day = new Date(start);
    day.setHours(0, 0, 0, 0);
    for (; day.getTime() < start + WEEK_MS; day.setDate(day.getDate() + 1)) {
      if (day.getDay() !== 0 && day.getDay() !== 6) continue;
      const from = Math.max(0, (day.getTime() - start) / HOUR_MS);
      const next = new Date(day);
      next.setDate(next.getDate() + 1);
      const to = Math.min(168, (next.getTime() - start) / HOUR_MS);
      if (to > from) bands.push({ x: X(from), width: X(to) - X(from) });
    }
    return { areas, line, bands };
  }, [series, hours, start]);
  if (start === undefined || !shapes) return null;
  const reset = start + WEEK_MS;
  const projected = week.projected;
  const end = projected === undefined ? undefined : Math.min(100, projected);
  const endAt = week.fullAt !== undefined ? Math.min(reset, week.fullAt) : reset;
  const tone = TONE_OF[week.risk];
  return (
    <section className="us-chart" data-tone={tone} aria-label={planName(plan.account)}>
      <div className="us-chart-head">
        <PlanName account={plan.account} />
        <span className="us-chart-note num">
          {projected === undefined
            ? value(week)
            : t("{used} · at this pace {percent}", { used: value(week), percent: round(projected) })}
        </span>
      </div>
      <div className="us-plot">
        <span className="us-y" style={{ top: 0 }}>
          {percent(100)}
        </span>
        <span className="us-y" style={{ top: "50%" }}>
          {percent(50)}
        </span>
        <span className="us-y" style={{ top: "100%" }}>
          0
        </span>
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
          {shapes.bands.map((band) => (
            <rect key={band.x} className="us-weekend" x={band.x} y="0" width={band.width} height="100" />
          ))}
          <path className="us-grid" d="M0,50H1000M0,0H1000" />
          <path className="us-axis" d="M0,100H1000" />
          <path className="us-even" d="M0,100L1000,0" />
          {shapes.areas.map(({ who, d }) => (
            <path key={who.key} className="us-area" {...whoProps(who.key, lit)} d={d} fill={who.color} />
          ))}
          {shapes.line && <path className="us-line" d={shapes.line} />}
          {end !== undefined && (
            <path
              className="us-forecast"
              d={`M${X(hours)},${Y(used)}L${X((endAt - start) / HOUR_MS)},${Y(end)}`}
            />
          )}
          <path className="us-today" d={`M${X((now - start) / HOUR_MS)},0V100`} />
        </svg>
        {projected !== undefined && end !== undefined && (
          <span
            className="us-tag"
            style={{ left: `${((endAt - start) / WEEK_MS) * 100}%`, top: `${100 - end}%` }}
          >
            {week.fullAt !== undefined
              ? t("runs out {when}", { when: dayLabel(week.fullAt, now) })
              : t("at this pace {percent}", { percent: round(projected) })}
          </span>
        )}
        <span className="us-tag us-tag-even" style={{ left: "36%", top: "64%" }}>
          {t("even pace")}
        </span>
        <Ticks start={start} now={now} />
      </div>
    </section>
  );
}

function WhoFace({ who, size }: { who: Who; size: "small" | "medium" | "large" }) {
  return (
    <Face
      {...(who.hue === undefined ? {} : { hue: who.hue })}
      mood={who.bot ? moodOf(who.bot.state) : "awake"}
      seed={who.key}
      size={size}
    />
  );
}

function Table({ view, plans, lit }: { view: UsageView; plans: readonly Plan[]; lit: Lit }) {
  const max = Math.max(1, ...view.week.map((w) => w.tokens));
  const total = view.week.reduce((sum, w) => ({ tokens: sum.tokens + w.tokens, usd: sum.usd + w.usd }), {
    tokens: 0,
    usd: 0,
  });
  return (
    <div className="us-table">
      <div className="us-row us-row-head" aria-hidden="true">
        <span>{t("Bot")}</span>
        <span className="us-share">{t("Plan share")}</span>
        <span className="us-n">{t("Tokens")}</span>
        <span className="us-usd" title={t("Subscriptions charge nothing per token")}>
          {t("At API prices ≈")}
        </span>
      </div>
      {view.week.length === 0 && <p className="us-empty">{t("No model calls this week.")}</p>}
      {view.week.map((w) => (
        <button
          key={w.who.key}
          type="button"
          className="us-row"
          {...whoProps(w.who.key, lit)}
          onClick={() => lit.pick(w.who.key)}
        >
          <span className="us-who">
            <WhoFace who={w.who} size="small" />
            <b>{w.who.name}</b>
            <span>{w.who.what}</span>
          </span>
          <span className="us-share">
            <span className="us-sbar" aria-hidden="true">
              <i style={{ width: `${(w.tokens / max) * 100}%`, background: w.who.color }} />
            </span>
            <span className="us-pc">
              {plans
                .filter((p) => (w.shares.get(p.account.id) ?? 0) >= 0.5)
                .map((p) => (
                  <em key={p.account.id}>
                    <i
                      className="us-logo"
                      data-tone={TONE[p.account.provider] ?? "other"}
                      aria-hidden="true"
                    />
                    {p.account.label} {round(w.shares.get(p.account.id) ?? 0)}
                  </em>
                ))}
            </span>
          </span>
          <span className="us-n num">{formatTokens(w.tokens)}</span>
          <span className="us-usd num">{dollars(w.usd)}</span>
        </button>
      ))}
      {view.idle.map((who) => (
        <div key={who.key} className="us-row" data-off="">
          <span className="us-who">
            <WhoFace who={who} size="small" />
            <b>{who.name}</b>
            <span>
              {who.bot && !who.bot.enabled
                ? t("off · did not work this week")
                : who.bot?.paused
                  ? t("paused · did not work this week")
                  : t("did not work this week")}
            </span>
          </span>
          <span className="us-share" />
          <span className="us-n">—</span>
          <span className="us-usd">—</span>
        </div>
      ))}
      {view.week.length > 0 && (
        <div className="us-row us-row-total">
          <span className="us-who">
            <b>{t("Total")}</b>
          </span>
          <span className="us-share" />
          <span className="us-n num">{formatTokens(total.tokens)}</span>
          <span className="us-usd num">{dollars(total.usd)}</span>
        </div>
      )}
      <p className="us-note">
        <span className="us-tip" aria-hidden="true">
          i
        </span>
        {t(
          "Subscriptions charge nothing per token. “At API prices ≈” is what the same work would cost at API list prices, an estimate of what the plan's fee bought; calls with an API key are money spent.",
        )}
      </p>
    </div>
  );
}

function Meter({ label, share }: { label: string; share: number | undefined }) {
  return (
    <div className="us-kv">
      {label}
      <span className="us-mini" aria-hidden="true">
        <i style={{ width: `${Math.min(100, share ?? 0)}%` }} />
      </span>
      <b className="num">{share === undefined ? "–" : round(share)}</b>
    </div>
  );
}

function Pair({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="us-kv">
      {label}
      <b className="num">{children}</b>
    </div>
  );
}

function PlanDetails({ plan, now }: { plan: Plan; now: number }) {
  const { short, week, models, rows } = plan;
  const byModel = new Map<string, number>();
  let total = 0;
  const sums = { input: 0, output: 0, cache: 0, calls: 0 };
  for (const row of rows) {
    const weight = weightOf(row);
    byModel.set(row.model, (byModel.get(row.model) ?? 0) + weight);
    total += weight;
    sums.input += row.inputTokens;
    sums.output += row.outputTokens;
    sums.cache += row.cacheReadTokens;
    sums.calls += row.calls;
  }
  const shown = (f: typeof week) => (f.risk === "unknown" ? undefined : f.used);
  return (
    <section className="us-card">
      <div className="us-card-head">
        <PlanName account={plan.account} />
      </div>
      {short && (
        <Meter label={t("{hours} hours", { hours: Math.round(short.minutes / 60) })} share={shown(short)} />
      )}
      <Meter label={t("Weekly · all models")} share={shown(week)} />
      {models.map(({ model, forecast }) => (
        <Meter key={model} label={t("Weekly · {model}", { model })} share={shown(forecast)} />
      ))}
      {byModel.size > 0 && (
        <>
          <hr />
          {[...byModel]
            .sort((a, b) => b[1] - a[1])
            .map(([model, weight]) => (
              <Pair key={model} label={model}>
                {round((weight / total) * 100)}
              </Pair>
            ))}
          <hr />
          <Pair label={t("Input / output")}>
            {formatTokens(sums.input)} / {formatTokens(sums.output)}
          </Pair>
          <Pair label={t("Read from the cache")}>{formatTokens(sums.cache)}</Pair>
          <Pair label={t("Calls")}>{sums.calls.toLocaleString(locale())}</Pair>
        </>
      )}
      <p className="us-src">
        <i className="us-dot" aria-hidden="true" />
        {t("From the {plan} account · {time}", {
          plan: planName(plan.account),
          time: new Date(plan.quota.observedAt).toLocaleTimeString(locale(), {
            hour: "2-digit",
            minute: "2-digit",
          }),
        })}
        {now - Date.parse(plan.quota.observedAt) > 15 * 60_000 && ` · ${timeAgo(plan.quota.observedAt, now)}`}
      </p>
    </section>
  );
}

/** The plan notifications: the same switches as Settings › Notifications, on this device. */
function TellMe() {
  const [settings, setSettings] = useState(loadNotifySettings);
  return (
    <section className="us-card">
      <div className="us-card-head">
        <b>{t("Tell me")}</b>
      </div>
      {PLAN_EVENTS.map((event) => (
        <label key={event} className="us-switch">
          {t(EVENT_LABEL[event])}
          <input
            type="checkbox"
            checked={settings.events[event]}
            onChange={(input) => {
              const next = { ...settings, events: { ...settings.events, [event]: input.target.checked } };
              saveNotifySettings(next);
              setSettings(next);
              if (input.target.checked) void requestNotifyPermission();
            }}
          />
        </label>
      ))}
      <p className="us-src">
        {settings.enabled
          ? t("Desktop notifications on this device, while Vidar is in the background.")
          : t("Notifications are off on this device; Settings › Notifications turns them on.")}
      </p>
    </section>
  );
}

function Details({ plans, now }: { plans: readonly Plan[]; now: number }) {
  const { workspace } = useStore();
  return (
    <details className="us-more">
      <summary>
        {t("Details")}
        <span>{t("windows, models, where the numbers come from, budgets")}</span>
      </summary>
      {plans.length > 0 && (
        <div className="us-cards">
          {plans.map((plan) => (
            <PlanDetails key={plan.account.id} plan={plan} now={now} />
          ))}
        </div>
      )}
      <div className="us-cards us-cards-2">
        <section className="us-card">
          <div className="us-card-head">
            <b>{t("Where the numbers come from")}</b>
          </div>
          <p>
            {t(
              "The percentages are read from Claude's own meter; Vidar does not work them out. Tokens and dollars come from Vidar's own ledger, which also reads Claude Code's and omp's logs.",
            )}
          </p>
          <p>
            {t(
              "The forecast carries the last 24 hours' pace on to the reset; in a week's first day, the pace since it began. The ledger tells how much of the week's use was in the last 24 hours.",
            )}
          </p>
        </section>
        <TellMe />
      </div>
      <Budgets budgets={workspace?.budgets ?? []} />
    </details>
  );
}

/** One who's week for the right panel: its tokens and dollars by day, its costliest conversations. */
function WhoPanel({ week, report, now }: { week: WhoWeek; report: LedgerReport | undefined; now: number }) {
  const { request } = useStore();
  const { open, openGrid } = useNav();
  const { who } = week;
  const bot = who.bot;
  const pause = useAction((paused: boolean) => request({ type: "bot_set", botId: bot?.id ?? "", paused }));
  const days = useMemo(() => {
    const first = new Date(now);
    first.setHours(0, 0, 0, 0);
    first.setDate(first.getDate() - 6);
    const list = Array.from({ length: 7 }, (_, i) => {
      const day = new Date(first);
      day.setDate(day.getDate() + i);
      return { day, tokens: 0, usd: 0 };
    });
    for (const row of report?.rows ?? []) {
      if ((row.botId ?? DIRECT) !== who.key) continue;
      const at = new Date(row.hour);
      const entry = list.find((d, i) => {
        const next = list[i + 1]?.day;
        return at >= d.day && (!next || at < next);
      });
      if (!entry) continue;
      entry.tokens += tokensOf(row);
      entry.usd += row.billedUsd + row.estimatedUsd;
    }
    return list;
  }, [report, who.key, now]);
  const sessions = useMemo(() => {
    const titles = new Map((report?.sessions ?? []).map((s) => [s.id, s]));
    const groups = new Map<string, { label: string; view?: PaneView; tokens: number; usd: number }>();
    for (const row of week.rows) {
      const key = row.sessionId ?? `source:${row.source}`;
      const session = row.sessionId ? titles.get(row.sessionId) : undefined;
      let group = groups.get(key);
      if (!group) {
        group = {
          label: session?.title ?? (row.sessionId ? t("Removed conversation") : t(SOURCE_NAME[row.source])),
          ...(session
            ? {
                view:
                  session.kind === "chat"
                    ? { page: "chat", chatId: session.id }
                    : { page: "run", runId: session.id },
              }
            : {}),
          tokens: 0,
          usd: 0,
        };
        groups.set(key, group);
      }
      group.tokens += tokensOf(row);
      group.usd += row.billedUsd + row.estimatedUsd;
    }
    return [...groups.values()].sort((a, b) => b.usd - a.usd || b.tokens - a.tokens).slice(0, TOP_SESSIONS);
  }, [report, week.rows]);
  const views = sessions.flatMap((s) => (s.view ? [s.view] : []));
  const byUsd = days.some((d) => d.usd > 0);
  const peak = Math.max(1e-9, ...days.map((d) => (byUsd ? d.usd : d.tokens)));
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: "short" });
  const today = new Date(now).toDateString();
  return (
    <div className="us-panel">
      <div className="us-panel-head">
        <WhoFace who={who} size="large" />
        <div>
          <b>{who.name}</b>
          <span>{who.what}</span>
        </div>
      </div>
      <div className="us-big">
        <div>
          <b className="num">{formatTokens(week.tokens)}</b>
          <span>{t("tokens this week")}</span>
        </div>
        <div>
          <b className="num">{dollars(week.usd)}</b>
          <span>{t("At API prices ≈")}</span>
        </div>
      </div>
      <div className="us-panel-label">{t("By day")}</div>
      <div className="us-days">
        {days.map((d) => (
          <div
            key={d.day.getTime()}
            data-today={d.day.toDateString() === today || undefined}
            title={`${formatTokens(d.tokens)} · ${money(d.usd)}`}
          >
            <i style={{ height: `${((byUsd ? d.usd : d.tokens) / peak) * 70}%`, background: who.color }} />
            {d.day.toDateString() === today ? t("today") : weekday.format(d.day)}
          </div>
        ))}
      </div>
      <div className="us-panel-label">{t("Costliest conversations")}</div>
      {sessions.length === 0 ? (
        <p className="us-empty">{t("No model calls this week.")}</p>
      ) : (
        <div className="us-sessions">
          {sessions.map((s) => (
            <button
              key={s.label + s.tokens}
              type="button"
              disabled={!s.view}
              onClick={(event) => s.view && open(s.view, event)}
            >
              <span className="us-session-title">{s.label}</span>
              <span className="num">
                {formatTokens(s.tokens)}
                <b>{dollars(s.usd)}</b>
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="us-panel-actions">
        {views.length > 0 && (
          <button
            type="button"
            className="button button-secondary"
            onClick={() => (views.length === 1 ? open(views[0] as PaneView) : openGrid(views))}
          >
            {t("Open the conversations")}
          </button>
        )}
        {bot?.enabled && (
          <button
            type="button"
            className="button button-secondary"
            disabled={pause.busy}
            onClick={() => void pause.trigger(!bot.paused)}
          >
            {bot.paused ? t("Resume") : t("Pause")}
          </button>
        )}
      </div>
      {pause.error && <p className="inline-error">{pause.error}</p>}
    </div>
  );
}

/**
 * How fresh the plan readings are, the oldest's age, and ↻ to read them now (`quota_refresh`). The Usage
 * pane's header carries it beside the page's name.
 */
export function UsageFreshness() {
  const { workspace, request } = useStore();
  const now = useNow(60_000);
  const refresh = useAction(() => request({ type: "quota_refresh" }));
  const oldest = planLogins(workspace?.accounts ?? [], now)
    .map((l) => l.quota.observedAt)
    .sort()[0];
  if (!oldest) return null;
  return (
    <span className="us-fresh" data-stale={now - Date.parse(oldest) > 15 * 60_000 || undefined}>
      <i className="us-dot" aria-hidden="true" />
      <span className="us-fresh-long">{t("updated {ago}", { ago: timeAgo(oldest, now) })}</span>
      <span className="us-fresh-short">{timeAgo(oldest, now)}</span>
      <button
        type="button"
        className="icon-button"
        onClick={() => void refresh.trigger()}
        disabled={refresh.busy}
        data-busy={refresh.busy || undefined}
        title={t("Read the plan limits now")}
        aria-label={t("Read the plan limits now")}
      >
        ↻
      </button>
    </span>
  );
}

/** Where a ChatGPT plan's use can be seen, since apps signed in with ChatGPT cannot read it. */
const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

/**
 * A subscription login with no weekly reading: OpenAI gives none to apps signed in with ChatGPT
 * (`packages/llm/src/usage.ts`), and a Claude login may not have been read yet. Shows what Vidar itself used
 * through it in the last seven days, and when the provider has stopped it for now, when Vidar tries again.
 */
function UnreadPlan({
  account,
  rows,
  now,
}: {
  account: AccountView;
  rows: readonly LedgerRow[];
  now: number;
}) {
  let calls = 0;
  let tokens = 0;
  let usd = 0;
  for (const row of rows) {
    calls += row.calls;
    tokens += row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    usd += row.billedUsd + row.estimatedUsd;
  }
  const limited = account.limitedUntil ? Date.parse(account.limitedUntil) : undefined;
  return (
    <section className="us-plan" data-tone="unknown" aria-label={planName(account)}>
      <div className="us-plan-head">
        <PlanName account={account} />
        {account.provider === "anthropic" ? (
          <>
            <h2>{t("Its limits are not read yet")}</h2>
            <p>{t("Press ↻ to read them now.")}</p>
          </>
        ) : (
          <>
            <h2>{t("Its plan limits cannot be read")}</h2>
            <p>
              {account.provider === "openai" ? (
                <>
                  {t("OpenAI shares no plan usage with apps that sign in with ChatGPT.")}{" "}
                  <a href={CHATGPT_USAGE_URL} target="_blank" rel="noreferrer">
                    {t("See it on chatgpt.com")}
                  </a>
                </>
              ) : (
                t("The provider shares no plan usage with Vidar.")
              )}
            </p>
          </>
        )}
      </div>
      <div className="us-plan-week">
        <div className="us-plan-top">
          <span className="us-chip">
            {calls === 0
              ? t("No calls through Vidar in the last 7 days")
              : t("Through Vidar in the last 7 days: {calls} calls, {tokens} tokens, {usd} at API prices", {
                  calls,
                  tokens: formatTokens(tokens),
                  usd: dollars(usd),
                })}
          </span>
          {limited !== undefined && limited > now && (
            <span className="us-reset">
              {t("Stopped by its limit; tried again {when}", { when: whenLabel(limited, now) })}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

export function UsagePage() {
  const { workspace } = useStore();
  const focused = useContext(PaneFocusContext);
  // The pace marks and the reset times move by the minute.
  const now = useNow(60_000);
  const accounts = workspace?.accounts;
  const logins = useMemo(() => planLogins(accounts ?? [], now), [accounts, now]);
  const report = useWeekLedger(logins, now, true);
  const plans = useMemo(() => plansOf(logins, report, now), [logins, report, now]);
  const view = useMemo(() => usageView(plans, report, workspace, now), [plans, report, workspace, now]);
  const unread = useMemo(() => {
    const read = new Set(logins.map((l) => l.account.id));
    const all = accounts ?? [];
    const since = now - 7 * DAY_MS;
    return all
      .filter((a) => a.kind === "oauth" && !a.needsLogin && !read.has(a.id))
      .map((account) => {
        const sole = all.filter((a) => a.provider === account.provider).length === 1;
        const rows = (report?.rows ?? []).filter(
          (r) => Date.parse(r.hour) + HOUR_MS > since && onLogin(r, account, sole),
        );
        return { account, rows };
      });
  }, [logins, accounts, report, now]);
  const [hot, setHot] = useState<string>();
  const [picked, setPicked] = useState<string>();
  const lit: Lit = {
    hot,
    pick: (key) => {
      setPicked(key);
      showPanelView(PANEL_TAB);
    },
  };

  const pickedWeek = view.week.find((w) => w.who.key === picked);
  const tabs = useMemo(
    () =>
      pickedWeek
        ? [
            {
              id: PANEL_TAB,
              label: pickedWeek.who.name,
              body: <WhoPanel week={pickedWeek} report={report} now={now} />,
              onClose: () => setPicked(undefined),
            },
          ]
        : [],
    [pickedWeek, report, now],
  );
  useEffect(() => (focused ? publishPanelViews("usage", tabs) : undefined), [focused, tabs]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hovering only lights a bot up; its parts are buttons.
    <div
      className="us"
      data-hot={hot ? "" : undefined}
      onMouseOver={(event) => {
        const el = (event.target as Element).closest<HTMLElement>("[data-who]:not([data-off])");
        setHot(el?.dataset.who);
      }}
      onMouseLeave={() => setHot(undefined)}
      onFocus={(event) => setHot((event.target as Element).closest<HTMLElement>("[data-who]")?.dataset.who)}
    >
      {view.plans.length > 0 ? (
        <>
          <h2 className="us-section">
            <b>{t("This week")}</b>
            {t("fill: used · white line: now · hatched: at this pace")}
          </h2>
          <div className="us-plans">
            {view.plans.map((p) => (
              <PlanCard key={p.plan.account.id} view={p} lit={lit} now={now} />
            ))}
          </div>

          <h2 className="us-section">
            <b>{t("Through the week")}</b>
            {t("filled: used · dashed: even pace · coloured dashes: at this pace")}
          </h2>
          <div className="us-charts">
            {view.plans.map((p) => (
              <PlanChart key={p.plan.account.id} view={p} lit={lit} now={now} />
            ))}
          </div>
        </>
      ) : (
        unread.length === 0 && (
          <p className="us-empty">{t("No subscription with a weekly limit is signed in.")}</p>
        )
      )}

      {unread.length > 0 && (
        <>
          <h2 className="us-section">
            <b>{t("Plans Vidar cannot read")}</b>
          </h2>
          <div className="us-plans">
            {unread.map(({ account, rows }) => (
              <UnreadPlan key={account.id} account={account} rows={rows} now={now} />
            ))}
          </div>
        </>
      )}

      <h2 className="us-section">
        <b>{t("Where this week went")}</b>
        {view.plans.length > 1 && t("all plans together")}
      </h2>
      <Table view={view} plans={plans} lit={lit} />

      <Details plans={plans} now={now} />
    </div>
  );
}
