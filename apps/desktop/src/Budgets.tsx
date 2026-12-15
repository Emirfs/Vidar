/**
 * Daily budgets (ADR 0008) for billed spend, the money API-key calls cost: each with today's spend, a form
 * to add one, and what happens at 100%. The Usage page shows them under Details.
 */
import type { Budget, BudgetView, WorkspaceState } from "@vidar/protocol";
import { useState } from "react";
import { locale, msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

export function money(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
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

export function Budgets({ budgets }: { budgets: readonly BudgetView[] }) {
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
