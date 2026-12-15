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

/**
 * A note in the list: its title, the start of its prose, when it changed, its `#tags`, its checklist as
 * (ticked, all) when it has one, and whether it shows an image (`readNote`).
 */
export const NoteSummary = Note.omit({ text: true }).extend({
  excerpt: z.string(),
  tags: z.array(z.string()),
  tasks: z.tuple([z.number().int().nonnegative(), z.number().int().positive()]).optional(),
  image: z.literal(true).optional(),
});
export type NoteSummary = z.infer<typeof NoteSummary>;

/** The longest excerpt, in characters. */
export const NOTE_EXCERPT_CHARS = 160;

/**
 * A `#tag` in a note's text: after the start of a line, a space or an opening bracket, a letter first, so a
 * heading (`# Title`), an issue number (`PR #152`) or a colour (`#fff1`) is not one. Group 1 is the tag.
 */
export const NOTE_TAG = /(?<=^|[\s(])#(\p{L}[\p{L}\p{N}_\-/]*)/gu;
/** A checklist item: `- [ ] text` or `- [x] text`, also with `*` or `+`. Group 1 is the box's mark. */
export const NOTE_TASK = /^\s*[-*+] \[([ xX])\] /;
/** A fenced code block's opening or closing line. */
export const NOTE_FENCE = /^\s*(```|~~~)/;
/** An image on a line of its own: `![caption](address)`. */
export const NOTE_IMAGE = /^\s*!\[[^\]]*\]\([^)]*\)\s*$/;

/** What the list shows of a note's text: its excerpt, tags, checklist and whether it has an image. */
export function readNote(text: string): Omit<NoteSummary, keyof Note | "text"> {
  const tags = new Set<string>();
  let prose = "";
  let lastItem = false;
  let done = 0;
  let all = 0;
  let image = false;
  let fenced = false;
  for (const line of text.split("\n")) {
    if (NOTE_FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (NOTE_IMAGE.test(line)) {
      image = true;
      continue;
    }
    const bare = line.replace(/`[^`]*`/g, "");
    for (const match of bare.matchAll(NOTE_TAG)) tags.add(match[1] as string);
    const task = NOTE_TASK.exec(line);
    if (task) {
      all++;
      if (task[1] !== " ") done++;
    }
    if (/^\s*#{1,6}\s/.test(line) || prose.length > NOTE_EXCERPT_CHARS) continue;
    const item = /^\s*(?:[-*+]|\d+\.)\s/.test(line);
    const words = line
      .replace(NOTE_TASK, "")
      .replace(/^\s*(?:[-*+>]|\d+\.)\s+/, "")
      .replace(NOTE_TAG, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<\/?u>|[*`~]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
      .trim();
    if (!words) continue;
    // A list reads as one line: its items with commas, like Bear's preview.
    prose += prose ? (item && lastItem ? ", " : " ") + words : words;
    lastItem = item;
  }
  const excerpt = prose.replace(/\s+/g, " ").trim().slice(0, NOTE_EXCERPT_CHARS);
  return {
    excerpt,
    tags: [...tags],
    ...(all > 0 ? { tasks: [done, all] as [number, number] } : {}),
    ...(image ? { image: true as const } : {}),
  };
}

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
