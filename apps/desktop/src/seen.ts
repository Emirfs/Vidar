/**
 * When each conversation was last looked at, kept on this device: activity after that is news (a bold row in
 * the sidebar, a ✓ on its tab) until it is on screen again. One store for the whole window, so the list and
 * the tab strip agree; the shell marks what its panes show as seen.
 */
import type { ChatSummary, RunSummary } from "@vidar/protocol";
import { isBusy } from "@vidar/protocol";
import { useSyncExternalStore } from "react";

const SEEN_KEY = "vidar.seen";

export interface SeenState {
  /** Anything not looked at since before this client first ran counts as seen. */
  since: string;
  at: Record<string, string>;
}

function load(): SeenState {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null");
    if (stored && typeof stored === "object" && "since" in stored && "at" in stored)
      return stored as SeenState;
  } catch {}
  const fresh: SeenState = { since: new Date().toISOString(), at: {} };
  localStorage.setItem(SEEN_KEY, JSON.stringify(fresh));
  return fresh;
}

let state: SeenState | undefined;
const listeners = new Set<() => void>();

const current = (): SeenState => {
  state ??= load();
  return state;
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Marks a conversation seen up to its last change. */
export function markSeen(id: string, updatedAt: string): void {
  const before = current();
  if ((before.at[id] ?? before.since) >= updatedAt) return;
  state = { ...before, at: { ...before.at, [id]: updatedAt } };
  localStorage.setItem(SEEN_KEY, JSON.stringify(state));
  for (const listener of listeners) listener();
}

/**
 * Whether a conversation moved since it was last looked at. Work in progress is not news yet, and a run
 * waiting on you already says so with its own mark.
 */
export function isUnseen(seen: SeenState, kind: "chat" | "run", item: ChatSummary | RunSummary): boolean {
  const busy = kind === "run" ? isBusy(item.status as RunSummary["status"]) : item.status === "working";
  return !busy && item.updatedAt > (seen.at[item.id] ?? seen.since);
}

export function useSeen(): SeenState {
  return useSyncExternalStore(subscribe, current);
}
