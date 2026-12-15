/**
 * A pane's way back, like a browser's: the views it showed before this one, each with how far it was
 * scrolled, per window and per pane (kept in memory, not in the layout). Any change of view in a pane counts
 * (a link, a place, a drop), except leaving an empty new chat; going back restores the scroll once the
 * page has grown tall enough again. A step inside a page (an open Jira issue) is registered by the page
 * itself with `usePaneBack` (`nav.tsx`) and is undone first. Each pane puts what its Back does now in
 * `paneBacks`, for the `back` shortcut of the focused pane.
 */
import type { PaneView } from "@vidar/protocol";
import { useSyncExternalStore } from "react";

interface Entry {
  view: PaneView;
  /** The view as JSON: two views are the same page when these match. */
  key: string;
  /** How far the pane's page was scrolled when it was left. */
  scroll: number;
}

/** How many steps back a pane keeps. */
const MAX_BACK = 30;
/** How long a restored scroll waits for the page to grow tall enough (it may still be loading). */
const RESTORE_FOR_MS = 3000;

/** What each pane shows now. */
const shown = new Map<string, Entry>();
/** Each pane's way back, the latest last. */
const stacks = new Map<string, Entry[]>();
/** Panes going back: their next view is not pushed, and gets this scroll. */
const returning = new Map<string, number>();
const listeners = new Set<() => void>();

/** What each pane's Back does now; a pane with nothing to go back to is not listed. */
export const paneBacks = new Map<string, () => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * A pane shows `view`: the view it showed before goes on its way back. Returns the scroll to restore when
 * the pane came back to this view.
 */
export function noteView(paneId: string, view: PaneView, key: string): number | undefined {
  const before = shown.get(paneId);
  if (before?.key === key) return undefined;
  const scroll = returning.get(paneId);
  returning.delete(paneId);
  if (before && scroll === undefined && before.view.page !== "new") {
    const stack = stacks.get(paneId) ?? [];
    stacks.set(paneId, [...stack, before].slice(-MAX_BACK));
    for (const listener of listeners) listener();
  }
  shown.set(paneId, { view, key, scroll: 0 });
  return scroll;
}

/** How far the pane's page is scrolled now. */
export function noteScroll(paneId: string, scroll: number): void {
  const now = shown.get(paneId);
  if (now) now.scroll = scroll;
}

/** Takes the last step off a pane's way back: the view to show again. */
export function popView(paneId: string): PaneView | undefined {
  const stack = stacks.get(paneId);
  const entry = stack?.at(-1);
  if (!stack || !entry) return undefined;
  stacks.set(paneId, stack.slice(0, -1));
  returning.set(paneId, entry.scroll);
  for (const listener of listeners) listener();
  return entry.view;
}

export function useCanGoBack(paneId: string): boolean {
  return useSyncExternalStore(subscribe, () => (stacks.get(paneId)?.length ?? 0) > 0);
}

/** Scrolls `scroller` to `top` as soon as its page is tall enough, giving up after a few seconds. */
export function restoreScroll(scroller: HTMLElement, top: number): void {
  const until = performance.now() + RESTORE_FOR_MS;
  const step = () => {
    scroller.scrollTop = top;
    if (Math.abs(scroller.scrollTop - top) > 1 && performance.now() < until) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
