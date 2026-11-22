/** Budget arithmetic: which budgets a call falls under, and how full they are. Days are local days. */
import type { Budget, BudgetView } from "@cockpit/protocol";

/** From this share of the daily limit a budget shows a warning. */
export const WARN_AT = 0.8;

/** `YYYY-MM-DD` of a moment in the local time zone. */
export function localDay(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** The next local midnight after `at`: when daily budgets start over. */
export function nextMidnight(at: Date): Date {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1);
}

export function budgetState(spentUsd: number, dailyUsd: number): BudgetView["state"] {
  if (spentUsd >= dailyUsd) return "reached";
  return spentUsd >= dailyUsd * WARN_AT ? "warning" : "ok";
}

/** Who and what a call goes through: provider, account, and the user whose run or chat made it. */
export interface CallScope {
  provider?: string;
  accountId?: string;
  userId?: string;
}

/** True when a call through this provider and account, made for this user, counts against the budget. */
export function budgetCovers(budget: Budget, call: CallScope): boolean {
  switch (budget.scope.kind) {
    case "total":
      return true;
    case "provider":
      return call.provider === budget.scope.provider;
    case "account":
      return call.accountId === budget.scope.accountId;
    case "user":
      return call.userId === budget.scope.userId;
  }
}

/** Today's billed spend a budget has seen. */
export interface SpendByScope {
  total: number;
  byProvider: ReadonlyMap<string, number>;
  byAccount: ReadonlyMap<string, number>;
  byUser: ReadonlyMap<string, number>;
}

export function spentFor(budget: Budget, spend: SpendByScope): number {
  switch (budget.scope.kind) {
    case "total":
      return spend.total;
    case "provider":
      return spend.byProvider.get(budget.scope.provider) ?? 0;
    case "account":
      return spend.byAccount.get(budget.scope.accountId) ?? 0;
    case "user":
      return spend.byUser.get(budget.scope.userId) ?? 0;
  }
}

export function budgetViews(budgets: readonly Budget[], spend: SpendByScope): BudgetView[] {
  return budgets.map((budget) => {
    const spentUsd = spentFor(budget, spend);
    return { budget, spentUsd, state: budgetState(spentUsd, budget.dailyUsd) };
  });
}

/**
 * What a call must do given full budgets: go on, go to another model, or stop. A block beats a fallback;
 * a fallback whose model is itself over a blocking budget is the caller's next check.
 */
export type BudgetDecision =
  | { kind: "go" }
  | { kind: "fallback"; model: string; budget: Budget }
  | { kind: "block"; budget: Budget };

export function decide(views: readonly BudgetView[], call: CallScope): BudgetDecision {
  const reached = views.filter((v) => v.state === "reached" && budgetCovers(v.budget, call));
  const block = reached.find((v) => v.budget.action === "block");
  if (block) return { kind: "block", budget: block.budget };
  const fallback = reached.find((v) => v.budget.action === "fallback" && v.budget.fallbackModel);
  if (fallback?.budget.fallbackModel)
    return { kind: "fallback", model: fallback.budget.fallbackModel, budget: fallback.budget };
  return { kind: "go" };
}
