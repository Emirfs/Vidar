/**
 * A conversation's tabs in the right panel, per window: which ones the user closed, and which file the
 * Changes tab has open. A closed tab stays closed until its content changes (a new file, a new version, a
 * new plan) or something in the thread asks for it again (a file chip, an artifact card).
 */
import { useSyncExternalStore } from "react";
import { showPanelTab } from "./RightPanel.tsx";

/** The conversation's tabs besides Home. */
export type ConversationTab = "changes" | "doc" | "plan";

interface TabsState {
  /** A closed tab and what it showed when it was closed. */
  closed: ReadonlyMap<ConversationTab, string>;
  /** The file the Changes tab has open. */
  file?: string;
}

const EMPTY: TabsState = { closed: new Map() };
const states = new Map<string, TabsState>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function update(conversation: string, next: (state: TabsState) => TabsState): void {
  states.set(conversation, next(states.get(conversation) ?? EMPTY));
  for (const listener of listeners) listener();
}

export function useConversationTabs(conversation: string): TabsState {
  return useSyncExternalStore(subscribe, () => states.get(conversation) ?? EMPTY);
}

/** Closes a tab while it shows `content` (its signature). */
export function closeConversationTab(conversation: string, tab: ConversationTab, content: string): void {
  update(conversation, (state) => ({ ...state, closed: new Map(state.closed).set(tab, content) }));
}

/** Opens a file in the Changes tab, or folds it again with `undefined`. */
export function pickChangedFile(conversation: string, file: string | undefined): void {
  update(conversation, ({ closed }) => (file === undefined ? { closed } : { closed, file }));
}

/** Opens the panel on a conversation's tab, the Changes tab on `file` when given. */
export function openConversationTab(conversation: string, tab: ConversationTab, file?: string): void {
  update(conversation, (state) => {
    const closed = new Map(state.closed);
    closed.delete(tab);
    return { ...state, closed, ...(file === undefined ? {} : { file }) };
  });
  showPanelTab(tab);
}
