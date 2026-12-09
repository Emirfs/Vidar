import type { AccountView, PaneView, Schedule, Task } from "@vidar/protocol";
import { createContext, useContext } from "react";

/** Modifier keys of the click that opened something: Ctrl/⌘ opens a new tab, Shift splits to the right. */
export interface OpenModifiers {
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

/** Where to open a view: this pane, a new tab, or a new pane to the right of or below this one. */
export type Placement = "here" | "tab" | "right" | "down";

export const placementOf = (how: OpenModifiers | Placement = "here"): Placement =>
  typeof how === "string" ? how : how.ctrlKey || how.metaKey ? "tab" : how.shiftKey ? "right" : "here";

/** Navigation as seen from inside one pane. Every pane gets its own. */
export interface Nav {
  /** What this pane shows. */
  view: PaneView;
  /** Shows a view in this pane. */
  go(view: PaneView): void;
  /**
   * Opens a view where asked: a placement, or the click's modifiers (Ctrl/⌘ a new tab, Shift a pane to
   * the right). A conversation already open elsewhere is focused instead of opened twice.
   */
  open(view: PaneView, how?: OpenModifiers | Placement): void;
  /** Opens the views in a new tab, as a grid of equal panes (the device wall, ADR 0035). */
  openGrid(views: PaneView[]): void;
  /** Opens the new-run dialog, optionally in a given folder (else the last one used). */
  newRun(cwd?: string): void;
  /** Opens the add-account dialog. */
  addAccount(): void;
  /** Opens the login flow again for a subscription account whose login expired. */
  reloginAccount(account: AccountView): void;
  /** Puts a chat's title into edit mode in the conversation list. */
  renameChat(chatId: string): void;
  /** Opens the schedule dialog: a new schedule, or the given one to edit. */
  editSchedule(schedule?: Schedule): void;
  /** Opens the task dialog: a new task (optionally in a column), or the given one to edit. */
  editTask(task?: Task, status?: Task["status"]): void;
}

export const NavContext = createContext<Nav | undefined>(undefined);

/**
 * How a pane sits on screen. `shared`: beside other panes of its tab (a device wall); a lone pane, a zoomed
 * one and the phone's one-at-a-time pane are not. `zoom` fills the tab with this pane, or gives the room back.
 */
export interface PaneFrame {
  shared: boolean;
  zoom(): void;
}

export const PaneFrameContext = createContext<PaneFrame>({ shared: false, zoom: () => {} });

export function usePaneFrame(): PaneFrame {
  return useContext(PaneFrameContext);
}

export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error("useNav outside <NavContext>");
  return nav;
}
