/**
 * What the notes app's memory and Settings › Agent behaviour share: how many cards there are, said the same
 * way in both, whether this browser keeps the app's Info panel open, and Settings' link straight to the
 * recent changes in that panel.
 */
import type { MemoryView } from "@vidar/protocol";
import { msg, plural, t } from "./i18n.tsx";

const INFO_KEY = "vidar.notes.info";

/** Whether the notes app's Info panel was left open; closed until it was opened. */
export function storedInfoOpen(): boolean {
  try {
    return localStorage.getItem(INFO_KEY) === "1";
  } catch {
    return false;
  }
}

export function keepInfoOpen(open: boolean): void {
  try {
    localStorage.setItem(INFO_KEY, open ? "1" : "0");
  } catch {
    // Not kept; the panel stays as it is until the app closes.
  }
}

let unfoldChanges = false;

/** Settings' "Recent changes" link: the memory opens next with its Info panel and the changes unfolded. */
export function openChangesNext(): void {
  unfoldChanges = true;
  keepInfoOpen(true);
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
