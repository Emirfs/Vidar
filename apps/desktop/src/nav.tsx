import type { AccountView } from "@cockpit/protocol";
import { createContext, useContext } from "react";

export type View =
  | { page: "overview" }
  | { page: "runs" }
  | { page: "run"; runId: string }
  | { page: "projects" }
  | { page: "accounts" };

export interface Nav {
  view: View;
  go(view: View): void;
  /** Opens the new-run dialog, optionally with a project preselected. */
  newRun(projectId?: string): void;
  /** Opens the add-account dialog. */
  addAccount(): void;
  /** Opens the login flow again for a subscription account whose login expired. */
  reloginAccount(account: AccountView): void;
}

export const NavContext = createContext<Nav | undefined>(undefined);

export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error("useNav outside <NavContext>");
  return nav;
}
