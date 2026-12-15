/**
 * Search over the notebook: every note's title and whole text, folded the way memory folds words (case,
 * accents, Turkish dotted and dotless i), in the FTS5 table `note_search`. SQLite's own tokenizer leaves
 * "ı" apart from "i", so the table holds folded copies written here, not by triggers; a trigger only drops
 * a note's row when the note goes (also when its user is removed). A hit names the note and the words
 * around the first match in its text.
 */
import type { Database } from "bun:sqlite";
import type { NoteHit } from "@vidar/protocol";
import { fold } from "./memory.ts";

/** Migration 56: the search table, filled with the notes already written. */
export function NOTE_SEARCH_MIGRATION(db: Database): void {
  db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS note_search USING fts5(title, text);
    CREATE TRIGGER IF NOT EXISTS note_search_gone AFTER DELETE ON notes BEGIN
      DELETE FROM note_search WHERE rowid = old.rowid;
    END;
    DELETE FROM note_search;`);
  const index = db.query("INSERT INTO note_search (rowid, title, text) VALUES (?, ?, ?)");
  for (const note of db.query<NoteText, []>("SELECT rowid, title, text FROM notes").all())
    index.run(note.rowid, fold(note.title), fold(note.text));
}

interface NoteText {
  rowid: number;
  title: string;
  text: string;
}

/** The longest list excerpt and snippet, in characters. */
const EXCERPT_CHARS = 160;
/** How much of the text a snippet shows before the match. */
const BEFORE_CHARS = 30;
/** The most notes one search answers with. */
const HITS = 100;

/** The start of a note's text without Markdown's marks, for the list. */
export function excerptOf(text: string): string {
  return text
    .replace(/^\s*(?:#{1,6}|[-*+>]|\d+\.)\s+/gm, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, EXCERPT_CHARS);
}

/** The folded words of a search, up to 12; each matches the start of a word. */
export function searchWords(query: string): string[] {
  return [...new Set(fold(query).match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, 12);
}

/**
 * `text` folded, with where each folded character came from. Folding usually keeps the length (one letter
 * stays one letter); only then can the two be read side by side without a map.
 */
function foldedWithOrigin(text: string): { folded: string; origin?: number[] } {
  const folded = fold(text);
  if (folded.length === text.length) return { folded };
  const origin: number[] = [];
  let built = "";
  for (let at = 0; at < text.length; ) {
    const char = String.fromCodePoint(text.codePointAt(at) as number);
    const part = fold(char);
    for (let i = 0; i < part.length; i++) origin.push(at);
    built += part;
    at += char.length;
  }
  origin.push(text.length);
  return { folded: built, origin };
}

const LETTER = /[\p{L}\p{N}]/u;

/**
 * The words around the first place in `text` where one of `words` starts a word, with that word's place
 * in the snippet; undefined when the text has none (the note matched by its title).
 */
export function snippetOf(
  text: string,
  words: readonly string[],
): Pick<NoteHit, "snippet" | "mark"> | undefined {
  const { folded, origin } = foldedWithOrigin(text);
  let start = -1;
  for (const word of words) {
    for (let at = folded.indexOf(word); at !== -1; at = folded.indexOf(word, at + 1)) {
      if (at > 0 && LETTER.test(folded[at - 1] as string)) continue;
      if (start === -1 || at < start) start = at;
      break;
    }
  }
  if (start === -1) return undefined;
  let end = start;
  while (end < folded.length && LETTER.test(folded[end] as string)) end++;
  const from = origin ? (origin[start] as number) : start;
  const to = origin ? (origin[end] as number) : end;
  // Begin at a word boundary a little before the match, end where the snippet is full.
  let head = Math.max(0, from - BEFORE_CHARS);
  if (head > 0) {
    const space = text.slice(head, from).search(/\s/);
    if (space !== -1) head += space + 1;
  }
  const flat = (part: string) => part.replace(/\s+/g, " ");
  const before = `${head > 0 ? "…" : ""}${flat(text.slice(head, from)).trimStart()}`;
  const match = flat(text.slice(from, to));
  const room = Math.max(0, EXCERPT_CHARS - before.length - match.length);
  const tail = Math.min(text.length, to + room);
  const after = `${flat(text.slice(to, tail)).trimEnd()}${tail < text.length ? "…" : ""}`;
  return { snippet: before + match + after, mark: [before.length, before.length + match.length] };
}

export interface NoteSearch {
  /** Writes a note's folded title and text into the index, replacing what it held. */
  index(noteId: string): void;
  /** The user's notes whose title or text has every word of `query`, pinned first, then the most recent. */
  search(userId: string, query: string): NoteHit[];
}

export function noteSearch(db: Database): NoteSearch {
  const read = db.query<NoteText, [string]>("SELECT rowid, title, text FROM notes WHERE id = ?");
  const drop = db.query("DELETE FROM note_search WHERE rowid = ?");
  const write = db.query("INSERT INTO note_search (rowid, title, text) VALUES (?, ?, ?)");
  const find = db.query<{ id: string; text: string }, [string, string]>(
    `SELECT n.id, n.text FROM notes n JOIN note_search s ON s.rowid = n.rowid
     WHERE n.user_id = ? AND note_search MATCH ? ORDER BY n.pinned DESC, n.updated_at DESC LIMIT ${HITS}`,
  );
  return {
    index: (noteId) => {
      const note = read.get(noteId);
      if (!note) return;
      drop.run(note.rowid);
      write.run(note.rowid, fold(note.title), fold(note.text));
    },
    search: (userId, query) => {
      const words = searchWords(query);
      if (words.length === 0) return [];
      return find.all(userId, words.map((word) => `"${word}"*`).join(" ")).map((note) => ({
        noteId: note.id,
        ...(snippetOf(note.text, words) ?? { snippet: excerptOf(note.text) }),
      }));
    },
  };
}
