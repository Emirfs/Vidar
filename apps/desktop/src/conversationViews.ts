/**
 * A conversation's views in the right panel (`ConversationPanel.tsx`): their ids, how the thread opens one
 * (a file chip, an artifact card, the plan line), and which file the changes have open, per window.
 */
import { useSyncExternalStore } from "react";
import { showPanelView } from "./panelViews.ts";

/** Changes (the files its agent changed), the document (its artifacts) and the flow (its plan's tool calls). */
export type ConversationView = "changes" | "doc" | "flow";

/** A view's id in the panel; `conversation` is `chat:<id>` or `run:<id>`. */
export const conversationViewId = (conversation: string, view: ConversationView): string =>
  `${conversation}/${view}`;

/** The file each conversation's changes have open. */
const files = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useChangedFile(conversation: string): string | undefined {
  return useSyncExternalStore(subscribe, () => files.get(conversation));
}

/** Opens a file in the changes, or folds it again with `undefined`. */
export function pickChangedFile(conversation: string, file: string | undefined): void {
  if (file === undefined) files.delete(conversation);
  else files.set(conversation, file);
  for (const listener of listeners) listener();
}

/** Opens the panel on one of a conversation's views, the changes on `file` when given. */
export function openConversationView(conversation: string, view: ConversationView, file?: string): void {
  if (file !== undefined) pickChangedFile(conversation, file);
  showPanelView(conversationViewId(conversation, view));
}
