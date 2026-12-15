/**
 * Usage: where each subscription's plan windows are heading, the tokens and money of today, this week and
 * this month, a strip of the last 90 days, what the model calls cost by day and by engine, model, account
 * and folder (money spent and API-price estimates kept apart), and the daily budgets.
 */
import type {
  AccountView,
  Budget,
  BudgetView,
  LedgerReport,
  LedgerRow,
  LedgerSource,
  WorkspaceState,
} from "@vidar/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { locale, msg, percent, t } from "./i18n.tsx";
import {
  forecastAccount,
  forecastLine,
  forecastWindow,
  moreUrgent,
  planLabel,
  type WindowForecast,
  whenLabel,
  windowLabel,
} from "./quota.ts";
import { useStore } from "./store.tsx";
import { folderLabel, formatTokens, useAction } from "./ui.tsx";
import { dayOf, type PeriodSum, perDay, periods } from "./usagePeriods.ts";

const RANGES = [7, 30, 90] as const;
type Range = (typeof RANGES)[number];
/** The activity strip always shows this many days. */
const STRIP_DAYS = 90;

const GROUPS = {
  model: msg("Model"),
  source: msg("Engine"),
  account: msg("Account"),
  folder: msg("Folder"),
} as const;
type Group = keyof typeof GROUPS;

export const SOURCE_LABEL: Record<LedgerSource, string> = {
  vidar: msg("Vidar agent"),
  chat: msg("Chats"),
  memory: msg("Memory selection"),
  consult: msg("Consultations answered"),
  "claude-code": "Claude Code",
  omp: "omp",
};

export function money(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}

function rowKey(row: LedgerRow, group: Group): string {
  switch (group) {
    case "source":
      return row.source;
    case "model":
      return row.provider ? `${row.provider}/${row.model}` : row.model;
    case "account":
      return row.accountId ?? "";
    case "folder":
      return row.cwd ?? "";
  }
}

function keyLabel(key: string, group: Group, workspace: WorkspaceState | undefined): string {
  switch (group) {
    case "source":
      return t(SOURCE_LABEL[key as LedgerSource] ?? key);
    case "model":
      return key;
    case "account":
      if (!key) return t("No account (other engines)");
      return workspace?.accounts.find((a) => a.id === key)?.label ?? t("Removed account");
    case "folder":
      return key ? folderLabel(key, workspace?.homeDir) : t("No folder (chats)");
  }
}

interface Sum {
  key: string;
  calls: number;
  input: number;
  output: number;
  cache: number;
  billed: number;
  estimated: number;
  unpriced: number;
}

function summarize(rows: readonly LedgerRow[], group: Group): Sum[] {
  const sums = new Map<string, Sum>();
  for (const row of rows) {
    const key = rowKey(row, group);
    const sum = sums.get(key) ?? {
      key,
      calls: 0,
      input: 0,
      output: 0,
      cache: 0,
      billed: 0,
      estimated: 0,
      unpriced: 0,
    };
    sum.calls += row.calls;
    sum.input += row.inputTokens;
    sum.output += row.outputTokens;
    sum.cache += row.cacheReadTokens + row.cacheWriteTokens;
    sum.billed += row.billedUsd;
    sum.estimated += row.estimatedUsd;
    sum.unpriced += row.unpricedCalls;
    sums.set(key, sum);
  }
  return [...sums.values()].sort(
    (a, b) => b.billed + b.estimated - (a.billed + a.estimated) || b.calls - a.calls,
  );
}

export function budgetScopeLabel(budget: Budget, workspace: WorkspaceState | undefined): string {
  switch (budget.scope.kind) {
    case "total":
      return t("All spend");
    case "provider": {
      const { provider } = budget.scope;
      return workspace?.providers.find((p) => p.id === provider)?.name ?? provider;
    }
    case "account": {
      const { accountId } = budget.scope;
      return workspace?.accounts.find((a) => a.id === accountId)?.label ?? t("Removed account");
    }
    case "user": {
      const { userId } = budget.scope;
      return workspace?.team.users.find((u) => u.id === userId)?.name ?? t("Removed person");
    }
  }
}

const ACTION_LABEL: Record<Budget["action"], string> = {
  alert: msg("Only warn"),
  block: msg("Stop calls until midnight"),
  fallback: msg("Switch to another model"),
};

/**
 * Ledger reports by `from:to`, each asked for again whenever `moved` changes. The store keeps only the last
 * report, so the ranges are asked one after another: the next only once the previous one has arrived.
 */
function useReports(keys: readonly string[], moved: string): (key: string) => LedgerReport | undefined {
  const { ledger, request } = useStore();
  // A report left from an earlier visit is asked for again rather than trusted.
  const initial = useRef(ledger);
  const askedFor = useRef(new Map<string, string>());
  const [inFlight, setInFlight] = useState<string>();
  const [reports, setReports] = useState<ReadonlyMap<string, { report: LedgerReport; moved?: string }>>(
    new Map(),
  );
  useEffect(() => {
    if (!ledger || ledger === initial.current) return;
    const key = `${ledger.from}:${ledger.to}`;
    setInFlight((current) => (current === key ? undefined : current));
    setReports((map) => new Map(map).set(key, { report: ledger, moved: askedFor.current.get(key) }));
  }, [ledger]);
  const next = keys.find((key) => reports.get(key)?.moved !== moved);
  useEffect(() => {
    if (!next || inFlight !== undefined) return;
    setInFlight(next);
    askedFor.current.set(next, moved);
    const [from = "", to = ""] = next.split(":");
    void request({ type: "ledger_query", from, to }).then((ack) => {
      if (!ack.ok) setInFlight((current) => (current === next ? undefined : current));
    });
  }, [next, moved, inFlight, request]);
  return (key) => reports.get(key)?.report;
}

/** A plan's face: two eyes on a soft tile in the colour of its most urgent window; closed when used up. */
function PlanFace({ forecast }: { forecast: WindowForecast }) {
  return (
    <span
      className="usage-face"
      data-risk={forecast.risk}
      data-full={forecast.used >= 100 || undefined}
      aria-hidden="true"
    />
  );
}

function WindowBar({ forecast, now, name }: { forecast: WindowForecast; now: number; name?: string }) {
  // A window that started over after the reading holds nothing known yet.
  const used = forecast.risk === "unknown" ? 0 : Math.min(100, forecast.used);
  const ahead = forecast.projected === undefined ? 0 : Math.min(100, forecast.projected) - used;
  return (
    <div className="usage-window" data-risk={forecast.risk}>
      <span className="usage-window-name">{name ?? windowLabel(forecast.minutes)}</span>
      <div className="usage-bar" aria-hidden="true">
        <span className="usage-used" style={{ width: `${used}%` }} />
        {ahead > 0 && <span className="usage-ahead" style={{ left: `${used}%`, width: `${ahead}%` }} />}
        {forecast.pace !== undefined && (
          <span
            className="usage-pace"
            style={{ left: `${forecast.pace}%` }}
            title={t("An even pace would be at {percent} now", {
              percent: percent(Math.round(forecast.pace)),
            })}
          />
        )}
      </div>
      <span className="usage-window-note num">
        {forecast.risk === "unknown"
          ? "–"
          : `${forecast.stale ? "~" : ""}${percent(Math.round(forecast.used))}`}
        {" · "}
        {forecast.resetAt === undefined
          ? t("reset unknown")
          : forecast.resetAt > now
            ? t("resets {when}", { when: whenLabel(forecast.resetAt, now) })
            : t("started over")}
      </span>
    </div>
  );
}

function PlanCard({ account, now }: { account: AccountView; now: number }) {
  const quota = account.quota;
  const forecasts = forecastAccount(quota, now);
  const top = [...forecasts].sort(moreUrgent)[0];
  if (!top || !quota) return null;
  const estimate = top.projected !== undefined && top.used < 100;
  return (
    <li className="usage-plan" data-risk={top.risk}>
      <div className="usage-plan-head">
        <PlanFace forecast={top} />
        <strong className="usage-plan-line">{forecastLine(planLabel(account), top, now)}</strong>
        {estimate && <span className="pill">{t("estimate")}</span>}
        {forecasts.some((f) => f.stale) && (
          <span className="usage-meta">
            {t("as of {time}", {
              time: whenLabel(Date.parse(quota.observedAt), now),
            })}
          </span>
        )}
      </div>
      {forecasts.map((f) => (
        <WindowBar key={f.minutes} forecast={f} now={now} />
      ))}
      {(quota.modelWindows ?? []).map((w) => (
        <WindowBar
          key={w.model}
          forecast={forecastWindow(quota, w, now)}
          now={now}
          name={`${windowLabel(w.minutes)} · ${w.model}`}
        />
      ))}
    </li>
  );
}

function PlanLimits({ accounts, now }: { accounts: readonly AccountView[]; now: number }) {
  const reported = accounts.filter((a) => (a.quota?.windows.length ?? 0) > 0);
  const subscriptions = accounts.filter(
    (a) => a.kind === "oauth" && (a.provider === "anthropic" || a.provider === "openai"),
  );
  if (reported.length === 0)
    return subscriptions.length === 0 ? null : (
      <p className="usage-meta">{t("Plan limits show within minutes of signing in to a subscription.")}</p>
    );
  const order = reported
    .map((account) => ({ account, top: [...forecastAccount(account.quota, now)].sort(moreUrgent)[0] }))
    .sort((a, b) => (a.top && b.top ? moreUrgent(a.top, b.top) : 0));
  return (
    <ul className="usage-plans" aria-label={t("Plan limits")}>
      {order.map(({ account }) => (
        <PlanCard key={account.id} account={account} now={now} />
      ))}
    </ul>
  );
}

function Stat({ label, sum, note }: { label: string; sum: PeriodSum; note?: string }) {
  return (
    <div className="usage-stat">
      <span className="usage-meta">{label}</span>
      <strong className="num">{t("{tokens} tokens", { tokens: formatTokens(sum.tokens) })}</strong>
      <span className="usage-meta num" title={t("Billed · estimated at API prices")}>
        {money(sum.billedUsd)} · ≈{money(sum.estimatedUsd)}
      </span>
      {note && <span className="usage-meta num">{note}</span>}
    </div>
  );
}

function ActivityStrip({ report }: { report: LedgerReport | undefined }) {
  const days = report?.days ?? [];
  const peak = Math.max(1, ...days.map((d) => d.tokens));
  const total = days.reduce((n, d) => n + d.tokens, 0);
  const busiest = days.reduce<(typeof days)[number] | undefined>(
    (best, d) => (d.tokens > (best?.tokens ?? 0) ? d : best),
    undefined,
  );
  const dateOf = (day: string) =>
    new Date(`${day}T12:00:00`).toLocaleDateString(locale(), { day: "numeric", month: "short" });
  return (
    <section className="panel" aria-labelledby="activity-title">
      <div className="panel-head">
        <h2 className="panel-title" id="activity-title">
          {t("Last {range} days", { range: STRIP_DAYS })}
        </h2>
        <span className="panel-note num">
          {busiest
            ? t("{tokens} tokens · busiest {day}", { tokens: formatTokens(total), day: dateOf(busiest.day) })
            : t("No model calls in these days.")}
        </span>
      </div>
      <div
        className="usage-strip"
        role="img"
        aria-label={t("Tokens per day over the last {range} days", { range: STRIP_DAYS })}
      >
        {days.map((d) => (
          <span
            key={d.day}
            className="usage-strip-day"
            data-first={d.day.endsWith("-01") || undefined}
            title={t("{day}: {tokens} tokens, {billed} billed, ≈{estimated} estimated", {
              day: dateOf(d.day),
              tokens: formatTokens(d.tokens),
              billed: money(d.billedUsd),
              estimated: money(d.estimatedUsd),
            })}
          >
            <span style={{ height: d.tokens > 0 ? `${Math.max(4, (d.tokens / peak) * 100)}%` : 0 }} />
          </span>
        ))}
      </div>
      <div className="usage-strip-months usage-meta" aria-hidden="true">
        {days.map((d, index) =>
          d.day.endsWith("-01") || index === 0 ? (
            <span key={d.day} style={{ left: `${(index / Math.max(1, days.length)) * 100}%` }}>
              {new Date(`${d.day}T12:00:00`).toLocaleDateString(locale(), { month: "short" })}
            </span>
          ) : null,
        )}
      </div>
    </section>
  );
}

function BudgetRow({ view }: { view: BudgetView }) {
  const { workspace, request } = useStore();
  const remove = useAction(() => request({ type: "budget_remove", budgetId: view.budget.id }));
  const share = Math.min(1, view.spentUsd / view.budget.dailyUsd);
  return (
    <li className="budget-row" data-state={view.state}>
      <div className="budget-main">
        <strong>{budgetScopeLabel(view.budget, workspace)}</strong>
        <span className="muted">
          {t("{spent} of {limit} today · {action}", {
            spent: money(view.spentUsd),
            limit: money(view.budget.dailyUsd),
            action:
              view.budget.action === "fallback"
                ? t("then {model}", { model: view.budget.fallbackModel ?? "" })
                : t(ACTION_LABEL[view.budget.action]).toLocaleLowerCase(locale()),
          })}
        </span>
      </div>
      <div className="budget-bar" aria-hidden="true">
        <span style={{ width: `${share * 100}%` }} />
      </div>
      {view.state !== "ok" && (
        <span className={view.state === "reached" ? "pill pill-negative" : "pill pill-warning"}>
          {view.state === "reached" ? t("Reached") : t("Over 80%")}
        </span>
      )}
      <button
        type="button"
        className="link-button"
        disabled={remove.busy}
        onClick={() => void remove.trigger()}
      >
        {t("Remove")}
      </button>
      {remove.error && <span className="inline-error">{remove.error}</span>}
    </li>
  );
}

function BudgetForm({ onSaved }: { onSaved: () => void }) {
  const { workspace, models, request } = useStore();
  const providers = (workspace?.providers ?? []).filter((p) =>
    workspace?.accounts.some((a) => a.provider === p.id),
  );
  const [scope, setScope] = useState("total");
  const [daily, setDaily] = useState("5");
  const [action, setAction] = useState<Budget["action"]>("alert");
  const [fallback, setFallback] = useState("");
  const save = useAction(
    (budget: Budget) => request({ type: "budget_set", budget }),
    () => {
      setDaily("5");
      onSaved();
    },
  );
  const amount = Number(daily);
  const valid = amount > 0 && (action !== "fallback" || fallback !== "");

  return (
    <form
      className="budget-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        const [kind, id = ""] = scope.split(":");
        void save.trigger({
          id: crypto.randomUUID(),
          scope:
            kind === "provider"
              ? { kind: "provider", provider: id }
              : kind === "account"
                ? { kind: "account", accountId: id }
                : kind === "user"
                  ? { kind: "user", userId: id }
                  : { kind: "total" },
          dailyUsd: amount,
          action,
          ...(action === "fallback" ? { fallbackModel: fallback } : {}),
        });
      }}
    >
      <label className="field">
        <span className="field-label">{t("Applies to")}</span>
        <select value={scope} onChange={(event) => setScope(event.target.value)}>
          <option value="total">{t("All spend")}</option>
          {providers.map((p) => (
            <option key={p.id} value={`provider:${p.id}`}>
              {p.name}
            </option>
          ))}
          {(workspace?.accounts ?? []).map((a) => (
            <option key={a.id} value={`account:${a.id}`}>
              {t("Account: {name}", { name: a.label })}
            </option>
          ))}
          {(workspace?.team.users ?? []).map((u) => (
            <option key={u.id} value={`user:${u.id}`}>
              {t("Person: {name}", { name: u.name })}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Dollars per day")}</span>
        <input
          type="number"
          min="0.01"
          step="0.01"
          value={daily}
          onChange={(event) => setDaily(event.target.value)}
        />
      </label>
      <label className="field">
        <span className="field-label">{t("When it is used up")}</span>
        <select value={action} onChange={(event) => setAction(event.target.value as Budget["action"])}>
          {(Object.keys(ACTION_LABEL) as Budget["action"][]).map((a) => (
            <option key={a} value={a}>
              {t(ACTION_LABEL[a])}
            </option>
          ))}
        </select>
      </label>
      {action === "fallback" && (
        <label className="field">
          <span className="field-label">{t("Model to switch to")}</span>
          <select value={fallback} onChange={(event) => setFallback(event.target.value)}>
            <option value="">{t("Pick a model")}</option>
            {models.map((m) => (
              <option key={m.ref} value={m.ref}>
                {m.name} ({m.provider})
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="submit" className="button button-primary" disabled={!valid || save.busy}>
        {t("Save")}
      </button>
      {save.error && <span className="inline-error">{save.error}</span>}
    </form>
  );
}

function Budgets({ budgets }: { budgets: readonly BudgetView[] }) {
  const [adding, setAdding] = useState(false);
  return (
    <section className="panel" aria-labelledby="budgets-title">
      <div className="panel-head">
        <h2 className="panel-title" id="budgets-title">
          {t("Daily budgets")}
        </h2>
        <button
          type="button"
          className="button button-secondary"
          aria-expanded={adding}
          onClick={() => setAdding((open) => !open)}
        >
          {adding ? t("Cancel") : t("Add budget")}
        </button>
      </div>
      {budgets.length > 0 && (
        <ul className="budget-list">
          {budgets.map((view) => (
            <BudgetRow key={view.budget.id} view={view} />
          ))}
        </ul>
      )}
      {adding && <BudgetForm onSaved={() => setAdding(false)} />}
      <p className="field-hint">
        {t(
          "Billed dollars of the day; a warning from 80%. Stopping and switching apply to Vidar's agent and chats.",
        )}
      </p>
    </section>
  );
}

export function SpendPage() {
  const { workspace } = useStore();
  const [range, setRange] = useState<Range>(30);
  const [group, setGroup] = useState<Group>("model");
  const now = new Date();
  const today = dayOf(now);
  const stripKey = `${dayOf(new Date(now.getTime() - (STRIP_DAYS - 1) * 86_400_000))}:${today}`;
  const rangeKey = `${dayOf(new Date(now.getTime() - (range - 1) * 86_400_000))}:${today}`;
  const spendToday = workspace?.spendToday;
  // Asks again whenever today's spend moves, so the page follows new calls and log imports.
  const moved = `${spendToday?.billedUsd}:${spendToday?.estimatedUsd}`;
  const report = useReports(stripKey === rangeKey ? [stripKey] : [stripKey, rangeKey], moved);
  const strip = report(stripKey);
  const ranged = report(rangeKey);

  const sums = useMemo(() => summarize(ranged?.rows ?? [], group), [ranged, group]);
  const totals = sums.reduce(
    (sum, s) => ({ billed: sum.billed + s.billed, estimated: sum.estimated + s.estimated }),
    { billed: 0, estimated: 0 },
  );
  const days = ranged?.days ?? [];
  const peak = Math.max(0.000001, ...days.map((d) => d.billedUsd + d.estimatedUsd));
  const average = perDay(days);
  const averageShare = (average.billedUsd + average.estimatedUsd) / peak;
  const sum = periods(strip?.days ?? [], now);
  const nowMs = now.getTime();

  return (
    <div className="canvas-inner usage-page">
      <div className="title-row">
        <h1>{t("Usage")}</h1>
        <div className="segmented" role="radiogroup" aria-label={t("Days shown")}>
          {RANGES.map((r) => (
            <label key={r} className="segment">
              <input type="radio" name="spend-range" checked={range === r} onChange={() => setRange(r)} />
              {t("{count} days", { count: r })}
            </label>
          ))}
        </div>
      </div>

      <PlanLimits accounts={workspace?.accounts ?? []} now={nowMs} />

      <section className="usage-stats" aria-label={t("Tokens and cost")}>
        <Stat label={t("Today")} sum={sum.today} />
        <Stat label={t("This week")} sum={sum.week} />
        <Stat
          label={t("This month")}
          sum={sum.month}
          {...(sum.monthEnd
            ? {
                note: t("Month end ≈{billed} · ≈{estimated} (estimate)", {
                  billed: money(sum.monthEnd.billedUsd),
                  estimated: money(sum.monthEnd.estimatedUsd),
                }),
              }
            : {})}
        />
        <Stat label={t("Per day, last {count} days", { count: range })} sum={average} />
      </section>

      <ActivityStrip report={strip} />

      <section className="panel" aria-labelledby="days-title">
        <div className="panel-head">
          <h2 className="panel-title" id="days-title">
            {t("Cost per day")}
          </h2>
          <span className="panel-note num">
            {t("{billed} billed · ≈{estimated} estimated", {
              billed: money(totals.billed),
              estimated: money(totals.estimated),
            })}
          </span>
        </div>
        <div
          className="spend-chart"
          role="img"
          aria-label={t("Spend per day over the last {range} days", { range })}
        >
          {days.map((d, index) => (
            <div
              key={d.day}
              className="spend-day"
              title={t("{day}: {billed} billed, ≈{estimated} estimated, {tokens} tokens", {
                day: d.day,
                billed: money(d.billedUsd),
                estimated: money(d.estimatedUsd),
                tokens: formatTokens(d.tokens),
              })}
            >
              <div className="spend-stack">
                <span className="spend-estimated" style={{ height: `${(d.estimatedUsd / peak) * 100}%` }} />
                <span className="spend-billed" style={{ height: `${(d.billedUsd / peak) * 100}%` }} />
                <span className="spend-average" style={{ bottom: `${averageShare * 100}%` }} />
              </div>
              <span className="spend-label">
                {index % Math.ceil(days.length / 10) === 0 ? d.day.slice(8) : ""}
              </span>
            </div>
          ))}
        </div>
        <p className="field-hint">
          <span className="legend legend-billed" /> {t("Billed: money spent")}{" "}
          <span className="legend legend-estimated" />{" "}
          {t("Estimated: subscriptions and other engines at API prices")}{" "}
          <span className="legend legend-average" />{" "}
          {t("Daily average: {billed} · ≈{estimated}", {
            billed: money(average.billedUsd),
            estimated: money(average.estimatedUsd),
          })}
        </p>
      </section>

      <section className="panel" aria-labelledby="breakdown-title">
        <div className="panel-head">
          <h2 className="panel-title" id="breakdown-title">
            {t("Breakdown")}
          </h2>
          <div className="segmented" role="radiogroup" aria-label={t("Group by")}>
            {(Object.keys(GROUPS) as Group[]).map((g) => (
              <label key={g} className="segment">
                <input type="radio" name="spend-group" checked={group === g} onChange={() => setGroup(g)} />
                {t(GROUPS[g])}
              </label>
            ))}
          </div>
        </div>
        {sums.length === 0 ? (
          <p className="muted empty-line">{t("No model calls in these days.")}</p>
        ) : (
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard to scroll it.
          <section className="table-scroll" aria-label={t("Spend by group")} tabIndex={0}>
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>{t(GROUPS[group])}</th>
                  <th>{t("Calls")}</th>
                  <th>{t("Input")}</th>
                  <th>{t("Output")}</th>
                  <th>{t("Cache")}</th>
                  <th>{t("Billed")}</th>
                  <th>{t("Estimated")}</th>
                </tr>
              </thead>
              <tbody>
                {sums.map((s) => (
                  <tr key={s.key}>
                    <td title={s.key}>{keyLabel(s.key, group, workspace)}</td>
                    <td>{s.calls}</td>
                    <td>{formatTokens(s.input)}</td>
                    <td>{formatTokens(s.output)}</td>
                    <td>{formatTokens(s.cache)}</td>
                    <td>{money(s.billed)}</td>
                    <td>
                      ≈{money(s.estimated)}
                      {s.unpriced > 0 && (
                        <span className="muted" title={t("Calls to models without a known price")}>
                          {" "}
                          {t("+{count} unpriced", { count: s.unpriced })}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        <p className="field-hint">
          {ranged?.importedAt
            ? t("Claude Code and omp are read from their own logs, last at {time}.", {
                time: new Date(ranged.importedAt).toLocaleTimeString(locale()),
              })
            : t("Claude Code and omp are read from their own logs.")}
        </p>
      </section>

      <Budgets budgets={workspace?.budgets ?? []} />
    </div>
  );
}
