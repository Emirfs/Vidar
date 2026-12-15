/**
 * What the notes app (`NotesPage.tsx`) and its sidebar (`NotesNav.tsx`) share: the user's note list, which
 * note is open, and the counts the sidebar shows. The list lives outside React's tree because the two sit in
 * different parts of the window; both read it with `useNotes`. It is keyed by the service and the user, so
 * another login never sees the last one's notes.
 */
import type { Ack, MemoryView, NoteSummary, PaneView } from "@vidar/protocol";
import { memoryOrigin } from "@vidar/protocol";
import { useEffect, useSyncExternalStore } from "react";
import { t } from "./i18n.tsx";
import { SERVICE_URL } from "./pwa.ts";
import type { Request } from "./store.tsx";

const LAST_KEY = "vidar.notes.last";

export interface NotesSnapshot {
  scope: string;
  /** Pinned first, then the most recently changed, as the service orders them; undefined while loading. */
  notes?: readonly NoteSummary[];
  error?: string;
  /** The open note. */
  selected?: string;
}

let snapshot: NotesSnapshot = { scope: "" };
const listeners = new Set<() => void>();

function set(next: Partial<NotesSnapshot>): void {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The notebook's key: the service and the user (drafts and the last open note are kept under it). */
export const notesScope = (userId: string): string =>
  JSON.stringify(["vidar.notes", new URL(SERVICE_URL).origin, userId]);

/** Reads the list again; the open note stays. */
export async function reloadNotes(request: (r: Request) => Promise<Ack>): Promise<void> {
  const scope = snapshot.scope;
  const ack = await request({ type: "note_list" });
  if (scope !== snapshot.scope) return;
  if (ack.ok) set({ notes: ack.notes ?? [], error: undefined });
  else set({ error: ack.error ?? t("Could not load your notes.") });
}

/** Writes a new note and opens it; undefined when the service refused (the list says why). */
export async function createNote(
  request: (r: Request) => Promise<Ack>,
  title: string,
  text = "",
): Promise<string | undefined> {
  const ack = await request({ type: "note_save", revision: 0, title, text });
  if (!ack.ok || !ack.note) {
    set({ error: ack.error ?? t("Could not create a note.") });
    return undefined;
  }
  await reloadNotes(request);
  selectNote(ack.note.id);
  return ack.note.id;
}

/** Opens a note (undefined: none), remembered for the next visit. */
export function selectNote(noteId: string | undefined): void {
  if (noteId === snapshot.selected) return;
  set({ selected: noteId });
  try {
    if (noteId) localStorage.setItem(`${LAST_KEY}:${snapshot.scope}`, noteId);
  } catch {
    /* Remembering the last note is a convenience. */
  }
}

/** The note list of `scope`, loaded on first use. */
export function useNotes(scope: string, request: (r: Request) => Promise<Ack>): NotesSnapshot {
  const current = useSyncExternalStore(subscribe, () => snapshot);
  useEffect(() => {
    if (snapshot.scope === scope) return;
    let selected: string | undefined;
    try {
      selected = localStorage.getItem(`${LAST_KEY}:${scope}`) ?? undefined;
    } catch {
      selected = undefined;
    }
    set({ scope, notes: undefined, error: undefined, selected });
    void reloadNotes(request);
  }, [scope, request]);
  return current.scope === scope ? current : { scope };
}

/** The notes a filter of the sidebar shows (`PaneView` notebook's `filter`). */
export function notesIn(notes: readonly NoteSummary[], filter: string | undefined): NoteSummary[] {
  if (filter === "pinned") return notes.filter((note) => note.pinned);
  if (filter === "todo")
    return notes.filter((note) => note.tasks !== undefined && note.tasks[0] < note.tasks[1]);
  if (filter?.startsWith("tag:")) {
    const tag = filter.slice(4);
    return notes.filter((note) => note.tags.includes(tag));
  }
  return [...notes];
}

/** Every tag with how many notes carry it, the most used first. */
export function tagCounts(notes: readonly NoteSummary[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const note of notes) for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** The six colours tags take, by name, so a tag keeps its colour everywhere. */
export function tagColour(tag: string): string {
  let hash = 0;
  for (const char of tag) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return `var(--c${(hash % 6) + 1})`;
}

/** The memory filters of the sidebar, as `PaneView` memory's `filter`. */
export type MemoryFilter = "claude-code" | "decision" | "lesson" | "preference" | "project";

/** The live cards a memory filter shows; replaced cards are out of recall and out of the counts. */
export function cardsIn(memories: readonly MemoryView[], filter: string | undefined): MemoryView[] {
  const live = memories.filter((card) => card.supersededBy === undefined);
  if (filter === "claude-code") return live.filter((card) => memoryOrigin(card.source) === "claude-code");
  if (filter === undefined || filter === "graph" || filter === "pool") return live;
  return live.filter((card) => (card.kind ?? "fact") === filter);
}

/** Whether a view is the notes app: notes or memory. */
export const isNotesView = (view: PaneView): view is Extract<PaneView, { page: "notebook" | "memory" }> =>
  view.page === "notebook" || view.page === "memory";
