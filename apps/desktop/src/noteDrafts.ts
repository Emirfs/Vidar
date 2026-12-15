/**
 * Unsaved notebook text, kept in the browser's local storage until the service has it: one draft per note,
 * keyed by the service, the user and the note, so closing the window or the app does not lose it. The
 * revision it started from tells, on the next open, whether the note was saved elsewhere meanwhile.
 */

export interface NoteDraft {
  revision: number;
  title: string;
  text: string;
}

/** `scope` names the service and the user (the notebook page's key). */
const keyOf = (scope: string, noteId: string) => `${scope}:draft:${noteId}`;

export function readDraft(storage: Storage, scope: string, noteId: string): NoteDraft | undefined {
  try {
    const raw = storage.getItem(keyOf(scope, noteId));
    const draft = raw ? (JSON.parse(raw) as Partial<NoteDraft>) : undefined;
    return draft &&
      typeof draft.revision === "number" &&
      typeof draft.title === "string" &&
      typeof draft.text === "string"
      ? { revision: draft.revision, title: draft.title, text: draft.text }
      : undefined;
  } catch {
    return undefined;
  }
}

/** False when the storage refuses it (full or blocked); the note still saves itself. */
export function writeDraft(storage: Storage, scope: string, noteId: string, draft: NoteDraft): boolean {
  try {
    storage.setItem(keyOf(scope, noteId), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

/** Forgets a note's draft once the service holds the text (saved, discarded or deleted). */
export function dropDraft(storage: Storage, scope: string, noteId: string): void {
  try {
    storage.removeItem(keyOf(scope, noteId));
  } catch {
    /* Nothing to recover from storage that cannot be read. */
  }
}
