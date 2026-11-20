import { createContext, useContext } from "react";

export type View =
  | { page: "overview" }
  | { page: "runs" }
  | { page: "run"; runId: string }
  | { page: "projects" };

export interface Nav {
  view: View;
  go(view: View): void;
  /** Opens the new-run dialog, optionally with a project preselected. */
  newRun(projectId?: string): void;
}

export const NavContext = createContext<Nav | undefined>(undefined);

export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error("useNav outside <NavContext>");
  return nav;
}
