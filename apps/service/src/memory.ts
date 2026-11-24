/**
 * The agent's persistent memory (F10), one list per user in `ui_state`. The agent reaches it through the
 * harness's `memory` tool (`MemoryAccess`); the user sees and deletes it in Settings › Workspace. Facts are
 * matched by their words: a fact nearly identical to one already kept updates it, and recall ranks by how
 * many of the query's words (and tags) a fact shares, newest first among equals.
 */
import { randomUUID } from "node:crypto";
import { MEMORY_LIMITS, type MemoryAccess, type MemoryItem } from "@cockpit/harness";
import { MemoryView } from "@cockpit/protocol";
import type { ServiceDatabase } from "./db.ts";
import { RequestError } from "./runs.ts";

/** Per user; the fact changed longest ago is dropped first. */
export const MAX_MEMORIES = 500;
/** How many go out in each state frame: the full list would make every frame up to a megabyte. */
export const MEMORIES_IN_STATE = 200;
/** Word-set similarity (Jaccard) from which a new fact replaces an old one instead of joining it. */
const SAME_FACT = 0.9;
/** A query word that names a tag counts this many times a word in the text. */
const TAG_WEIGHT = 2;

const keyOf = (userId: string) => `memories:${userId}`;

/** Lowercased words with a light plural fold ("projects" = "project"), so wording changes still match. */
export function words(text: string): Set<string> {
  const result = new Set<string>();
  for (const raw of text
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 2) continue;
    result.add(raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw);
  }
  return result;
}

/** Jaccard: shared words over all words. Texts without words match nothing; `retain` compares those as text. */
export function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared);
}

/** Short lowercase words: spaces become dashes, anything but letters, digits and dashes is dropped. */
export function cleanTags(tags: readonly string[]): string[] {
  const result: string[] = [];
  for (const tag of tags) {
    const clean = tag
      .trim()
      .toLocaleLowerCase("en")
      .replace(/\s+/g, "-")
      .replace(/[^\p{L}\p{N}-]/gu, "")
      .slice(0, MEMORY_LIMITS.tagChars);
    if (clean !== "" && !result.includes(clean)) result.push(clean);
  }
  return result.slice(0, MEMORY_LIMITS.tags);
}

const toItem = ({ id, text, tags, updatedAt }: MemoryView): MemoryItem => ({
  id,
  text,
  tags: [...tags],
  updatedAt,
});

export class Memories {
  readonly #db: ServiceDatabase;
  readonly #changed: (userId: string) => void;
  readonly #now: () => number;
  /** Newest change first. */
  readonly #users = new Map<string, MemoryView[]>();

  constructor(db: ServiceDatabase, changed: (userId: string) => void, now: () => number = Date.now) {
    this.#db = db;
    this.#changed = changed;
    this.#now = now;
  }

  /** The newest `MEMORIES_IN_STATE` facts the user's agent remembers, for the Settings list. */
  views(userId: string): MemoryView[] {
    return this.#of(userId)
      .slice(0, MEMORIES_IN_STATE)
      .map((item) => ({ ...item, tags: [...item.tags] }));
  }

  /**
   * The memory of whoever owns a session now, looked up on every call: a session handed over to the owner
   * when its user leaves the team must not write the deleted list back. Once the session's chat or run is
   * gone, every call fails and the model is told why.
   */
  accessFor(ownerOf: () => string | undefined): MemoryAccess {
    const owner = () => {
      const userId = ownerOf();
      if (userId === undefined) throw new Error("This conversation no longer exists.");
      return userId;
    };
    return {
      recall: async (query, limit) => this.recall(owner(), query, limit),
      retain: async (text, tags) => this.retain(owner(), text, tags),
      forget: async (id) => {
        this.#remove(owner(), id);
      },
      all: async () => this.#of(owner()).map(toItem),
    };
  }

  /** The best matches for `query`; the newest facts when it has no words. Facts sharing nothing are left out. */
  recall(userId: string, query: string, limit: number): MemoryItem[] {
    const items = this.#of(userId);
    const wanted = words(query);
    if (wanted.size === 0) return items.slice(0, limit).map(toItem);
    return (
      items
        .map((item, index) => {
          const text = words(item.text);
          const tags = new Set(item.tags.flatMap((tag) => [...words(tag)]));
          let score = 0;
          for (const word of wanted) score += (text.has(word) ? 1 : 0) + (tags.has(word) ? TAG_WEIGHT : 0);
          return { item, index, score };
        })
        .filter((ranked) => ranked.score > 0)
        // The list is newest first, so the original index breaks ties by recency.
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, limit)
        .map((ranked) => toItem(ranked.item))
    );
  }

  /** Stores a fact, or updates the nearly identical one already kept (its tags join the new ones). */
  retain(userId: string, text: string, tags: readonly string[]): MemoryItem {
    const clean = text.trim().replace(/\s+/g, " ").slice(0, MEMORY_LIMITS.textChars);
    if (clean === "") throw new RequestError("A memory needs some text.");
    const items = this.#of(userId);
    const at = new Date(this.#now()).toISOString();
    const fresh = words(clean);
    const index = items.findIndex(
      (item) =>
        item.text.toLocaleLowerCase("en") === clean.toLocaleLowerCase("en") ||
        similarity(words(item.text), fresh) >= SAME_FACT,
    );
    let item: MemoryView;
    if (index >= 0) {
      const old = items[index] as MemoryView;
      items.splice(index, 1);
      item = { ...old, text: clean, tags: cleanTags([...tags, ...old.tags]), updatedAt: at };
    } else {
      const taken = new Set(items.map((existing) => existing.id));
      let id: string;
      do id = `m-${randomUUID().slice(0, 8)}`;
      while (taken.has(id));
      item = { id, text: clean, tags: cleanTags(tags), createdAt: at, updatedAt: at };
    }
    items.unshift(item);
    items.splice(MAX_MEMORIES);
    this.#save(userId, items);
    return toItem(item);
  }

  /** The user's own `memory_delete`: the id is looked up in their list only. */
  delete(userId: string, memoryId: string): void {
    if (!this.#remove(userId, memoryId)) throw new RequestError("This memory no longer exists.");
  }

  clear(userId: string): void {
    if (this.#of(userId).length === 0) return;
    this.#save(userId, []);
  }

  /** A user removed from the team takes their memories with them. */
  forgetUser(userId: string): void {
    this.#users.delete(userId);
    this.#db.deleteUiValue(keyOf(userId));
  }

  #remove(userId: string, memoryId: string): boolean {
    const items = this.#of(userId);
    const index = items.findIndex((item) => item.id === memoryId);
    if (index < 0) return false;
    items.splice(index, 1);
    this.#save(userId, items);
    return true;
  }

  #save(userId: string, items: MemoryView[]): void {
    this.#users.set(userId, items);
    if (items.length === 0) this.#db.deleteUiValue(keyOf(userId));
    else this.#db.setUiValue(keyOf(userId), items);
    this.#changed(userId);
  }

  #of(userId: string): MemoryView[] {
    let items = this.#users.get(userId);
    if (!items) {
      const stored = MemoryView.array().safeParse(this.#db.getUiValue(keyOf(userId)));
      items = stored.success ? stored.data : [];
      this.#users.set(userId, items);
    }
    return items;
  }
}
