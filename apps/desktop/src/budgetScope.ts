/** What a daily budget covers, in words: all spend, a provider, an account or a person. */
import type { Budget, WorkspaceState } from "@vidar/protocol";
import { t } from "./i18n.tsx";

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
