/**
 * What the memory page and Settings › Agent behaviour share: how many cards there are, said the same way in
 * both, which of the page's two views this browser last chose, and Settings' link straight to the page's
 * recent changes.
 */
import type { MemoryView } from "@vidar/protocol";
import { msg, plural, t } from "./i18n.tsx";

export type MemoryViewMode = "list" | "graph";

const VIEW_KEY = "vidar.memory.view";

/** The view this browser last chose; the list until one was. */
export function storedMemoryView(): MemoryViewMode {
  try {
    return localStorage.getItem(VIEW_KEY) === "graph" ? "graph" : "list";
  } catch {
    return "list";
  }
}

export function keepMemoryView(mode: MemoryViewMode): void {
  try {
    localStorage.setItem(VIEW_KEY, mode);
  } catch {
    // Not kept; the view stays chosen until the page closes.
  }
}

let unfoldChanges = false;

/** Settings' "Recent changes" link: the memory page opens next on its list, with the changes unfolded. */
export function openChangesNext(): void {
  unfoldChanges = true;
  keepMemoryView("list");
}

/** Whether the changes should open unfolded; asking clears it. */
export function takeUnfoldChanges(): boolean {
  const unfold = unfoldChanges;
  unfoldChanges = false;
  return unfold;
}

/**
 * The cards counted as everywhere says it: the ones in use (what recall searches), then the replaced ones,
 * kept for the timeline and the graph but out of recall. `WorkspaceState.memories` holds both.
 */
export function cardCount(memories: readonly MemoryView[]): string {
  const replaced = memories.filter((card) => card.supersededBy !== undefined).length;
  const inUse = plural(memories.length - replaced, "{count} card in use", "{count} cards in use");
  return replaced === 0 ? inUse : `${inUse} · ${t("{count} replaced, out of recall", { count: replaced })}`;
}

/** Each card kind's name on screen (`MemoryKind`), for the graph's legend and the cards' pills. */
export const KIND_LABELS = {
  fact: msg("Fact"),
  decision: msg("Decision"),
  preference: msg("Preference"),
  lesson: msg("Lesson"),
  project: msg("Project"),
  task: msg("Task"),
  log: msg("Log"),
} as const;

/** A card's kind in the user's language; a card without one is a fact. */
export function kindLabel(kind: string | undefined): string {
  const label = KIND_LABELS[(kind ?? "fact") as keyof typeof KIND_LABELS];
  return label === undefined ? (kind ?? "") : t(label);
}

/** Live cards, the ones `memory_list` searches. */
export const cardsInUse = (memories: readonly MemoryView[]): number =>
  memories.filter((card) => card.supersededBy === undefined).length;
