/**
 * The notebook: one user's private Markdown notes. Only the author reads them; they never enter
 * workspace broadcasts, prompts or team memory. Saves are revision-checked: a stale revision is refused
 * with the saved note, never overwritten.
 */
import { z } from "zod";

export const NOTE_TITLE_CHARS = 200;
export const NOTE_TEXT_CHARS = 200_000;

export const Note = z.object({
  id: z.string(),
  title: z.string().max(NOTE_TITLE_CHARS),
  text: z.string().max(NOTE_TEXT_CHARS),
  /** 1 for a new note; each save adds one. */
  revision: z.number().int().positive(),
  pinned: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Note = z.infer<typeof Note>;

/** A note in the list: its title, the start of its text, and when it changed. */
export const NoteSummary = Note.omit({ text: true }).extend({ excerpt: z.string() });
export type NoteSummary = z.infer<typeof NoteSummary>;

/**
 * A note that matches a search: the words around the first match in its text, `mark` the matching word's
 * place in `snippet` (start, end). Matched only by its title, `snippet` is the start of the text, unmarked.
 */
export const NoteHit = z.object({
  noteId: z.string(),
  snippet: z.string(),
  mark: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]).optional(),
});
export type NoteHit = z.infer<typeof NoteHit>;

/** A save: `noteId` omitted creates a note (revision 0); otherwise `revision` is the one the edit started from. */
export const NoteSave = z.object({
  noteId: z.string().optional(),
  revision: z.number().int().nonnegative(),
  title: z.string().max(NOTE_TITLE_CHARS),
  text: z.string().max(NOTE_TEXT_CHARS),
});
export type NoteSave = z.infer<typeof NoteSave>;
