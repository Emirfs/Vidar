/**
 * Spend: what the model calls of every engine cost, by day and by engine, model, account and folder,
 * with money spent (billed) and API-price estimates (subscriptions, other engines' logs) kept apart.
 * Daily budgets live here too.
 */
import type { Budget, BudgetView, LedgerRow, LedgerSource, WorkspaceState } from "@cockpit/protocol";
import { useEffect, useMemo, useState } from "react";
import { locale, msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { folderLabel, formatTokens, useAction } from "./ui.tsx";

const RANGES = [7, 30, 90] as const;
type Range = (typeof RANGES)[number];

const GROUPS = {
  source: msg("Engine"),
  model: msg("Model"),
  account: msg("Account"),
  folder: msg("Folder"),
} as const;
type Group = keyof typeof GROUPS;

export const SOURCE_LABEL: Record<LedgerSource, string> = {
  cockpit: msg("cockpit agent"),
  chat: msg("Chats"),
  memory: msg("Memory selection"),
  consult: msg("Consultations answered"),
  "claude-code": "Claude Code",
  omp: "omp",
};

/** `YYYY-MM-DD` of a local day. */
const dayOf = (at: Date) => at.toLocaleDateString("sv");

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

function BudgetForm() {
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
    () => setDaily("5"),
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
        {t("Add budget")}
      </button>
      {save.error && <span className="inline-error">{save.error}</span>}
    </form>
  );
}

export function SpendPage() {
  const { workspace, ledger, request } = useStore();
  const [range, setRange] = useState<Range>(30);
  const [group, setGroup] = useState<Group>("source");
  const today = dayOf(new Date());
  const from = dayOf(new Date(Date.now() - (range - 1) * 86_400_000));
  const spendToday = workspace?.spendToday;

  // Asks again whenever today's spend moves, so the page follows new calls and log imports.
  const moved = `${spendToday?.billedUsd}:${spendToday?.estimatedUsd}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` is the refresh trigger.
  useEffect(() => {
    void request({ type: "ledger_query", from, to: today });
  }, [request, from, today, moved]);

  const report = ledger && ledger.from === from && ledger.to === today ? ledger : undefined;
  const sums = useMemo(() => summarize(report?.rows ?? [], group), [report, group]);
  const totals = sums.reduce(
    (t, s) => ({
      billed: t.billed + s.billed,
      estimated: t.estimated + s.estimated,
      unpriced: t.unpriced + s.unpriced,
    }),
    { billed: 0, estimated: 0, unpriced: 0 },
  );
  const peak = Math.max(0.000001, ...(report?.days ?? []).map((d) => d.billedUsd + d.estimatedUsd));
  const budgets = workspace?.budgets ?? [];

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Spend")}</h1>
          <p className="title-line">
            {t("{billed} billed and ≈{estimated} estimated today.", {
              billed: money(spendToday?.billedUsd ?? 0),
              estimated: money(spendToday?.estimatedUsd ?? 0),
            })}
          </p>
        </div>
        <div className="segmented" role="radiogroup" aria-label={t("Days shown")}>
          {RANGES.map((r) => (
            <label key={r} className="segment">
              <input type="radio" name="spend-range" checked={range === r} onChange={() => setRange(r)} />
              {t("{count} days", { count: r })}
            </label>
          ))}
        </div>
      </div>

      <section className="panel" aria-labelledby="days-title">
        <div className="panel-head">
          <h2 className="panel-title" id="days-title">
            {t("Last {range} days", { range })}
          </h2>
          <span className="panel-note">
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
          {(report?.days ?? []).map((d, index, days) => (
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
              </div>
              <span className="spend-label">
                {index % Math.ceil(days.length / 15) === 0 ? d.day.slice(8) : ""}
              </span>
            </div>
          ))}
        </div>
        <p className="field-hint">
          <span className="legend legend-billed" /> {t("Billed: API-key calls, money spent.")}{" "}
          <span className="legend legend-estimated" />{" "}
          {t("Estimated: what subscription calls and other engines' logs would cost at API prices.")}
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
          {t(
            "Claude Code and omp are read from their own session logs{time}; runs cockpit starts with them are counted there.",
            {
              time: report?.importedAt
                ? t(", last at {time}", { time: new Date(report.importedAt).toLocaleTimeString(locale()) })
                : "",
            },
          )}
        </p>
      </section>

      <section className="panel" aria-labelledby="budgets-title">
        <div className="panel-head">
          <h2 className="panel-title" id="budgets-title">
            {t("Daily budgets")}
          </h2>
          <span className="pill">{budgets.length}</span>
        </div>
        {budgets.length > 0 && (
          <ul className="budget-list">
            {budgets.map((view) => (
              <BudgetRow key={view.budget.id} view={view} />
            ))}
          </ul>
        )}
        <BudgetForm />
        <p className="field-hint">
          {t(
            "Budgets count billed dollars of the local day. They warn from 80%; stopping and switching apply to cockpit's own agent and chats. Claude Code and omp are only counted.",
          )}
        </p>
      </section>
    </div>
  );
}
