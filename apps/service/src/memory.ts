/**
 * The agent's persistent memory (F10, cards since ADR 0028): one set of cards per user in `memory_items`
 * (full-text indexed, the memory page's store too). The agent reaches it through the harness's `memory`
 * tool (`MemoryAccess`); the user sees and deletes it in Settings › Workspace and on the memory page. Cards
 * are matched by their words: a card nearly identical to one already kept updates it, and recall ranks by
 * how many of the query's words (and tags) a card shares, then by use, newest first among equals. Each card
 * a session's recall or `get` hands its agent is counted for who asked (`memory_recalls`): its bot, or
 * `direct` for the user's own chats and runs; the memory page shows their faces on the card.
 */
import { randomUUID } from "node:crypto";
import type { MemoryAccess, MemoryCard, MemoryFilter, MemoryItem } from "@vidar/harness";
import {
  DIRECT_RECALL,
  type MemoryChange,
  type MemoryDraft,
  MemoryEntry,
  type MemoryKind,
  type MemoryOrigin,
  type MemoryRecall,
  MemoryView,
  memoryOrigin,
} from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import { RequestError } from "./runs.ts";

/** Word-set similarity (Jaccard) from which a new fact replaces an old one instead of joining it. */
const SAME_FACT = 0.9;
/** A query word that names a tag counts this many times a word in the text. */
const TAG_WEIGHT = 2;

/** Where the agent's facts were kept before ADR 0028; read once and moved into `memory_items`. */
const keyOf = (userId: string) => `memories:${userId}`;
/** The fixed block's budget: what every new session reads about the user before anything else. */
export const PINNED_CHARS = 2_000;
const TITLE_CHARS = 80;

/**
 * Text as it is compared: lowercase, accents dropped, Turkish dotted and dotless i the same, so "IŞIK",
 * "ışık" and "isik" match and "İstanbul" stays one word ("en" lowercasing split it at a combining dot).
 */
export function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/ı/g, "i");
}

/** Lowercased, folded words with a light plural fold ("projects" = "project"), so wording changes still match. */
export function words(text: string): Set<string> {
  const result = new Set<string>();
  for (const raw of fold(text).split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 2) continue;
    result.add(raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw);
  }
  return result;
}

/** Shortest common start that counts as the same word: "proje" finds "projeyi", "projede" (Turkish suffixes). */
const STEM_CHARS = 4;

/** Whether a card's words contain `word`, or a word one of them starts (from `STEM_CHARS` letters on). */
function hasWord(card: ReadonlySet<string>, word: string): boolean {
  if (card.has(word)) return true;
  for (const other of card) {
    const [short, long] = other.length < word.length ? [other, word] : [word, other];
    if (short.length >= STEM_CHARS && long.startsWith(short)) return true;
  }
  return false;
}

/**
 * Text that looks like a password, token or key. Memory never keeps it, whoever writes it: the agent, the
 * distiller, an import or the user's own memory page.
 */
const SECRET =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})|(?:password|passwd|parola|şifre|token|secret|api[_ -]?key)\s*[:=]\s*\S+/i;

export function looksSecret(...texts: readonly (string | undefined)[]): boolean {
  return texts.some((text) => text !== undefined && SECRET.test(text));
}

/** Jaccard: shared words over all words. Texts without words match nothing; `retain` compares those as text. */
export function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared);
}

/** What `MemoryEntry` allows: a card past these would be stored but never read back. */
export const MEMORY_TEXT_CHARS = 4_000;
const MEMORY_TAGS = 20;

/** Short lowercase words: spaces become dashes, anything but letters, digits and dashes is dropped. */
export function cleanTags(tags: readonly string[]): string[] {
  const result: string[] = [];
  for (const tag of tags) {
    const clean = tag
      .trim()
      .toLocaleLowerCase("en")
      .replace(/\s+/g, "-")
      .replace(/[^\p{L}\p{N}-]/gu, "");
    if (clean !== "" && !result.includes(clean)) result.push(clean);
  }
  return result;
}

const titleOf = (text: string): string => {
  const first = text.split(/(?<=[.!?])\s|\n/, 1)[0] ?? text;
  return (first.length > TITLE_CHARS ? `${first.slice(0, TITLE_CHARS - 1)}…` : first).trim() || "Memory";
};

const toItem = (entry: MemoryEntry): MemoryItem => ({
  id: entry.id,
  text: entry.text,
  tags: [...(entry.tags ?? [])],
  updatedAt: entry.updatedAt,
  title: entry.title,
  ...(entry.kind ? { kind: entry.kind } : {}),
  ...(entry.pinned ? { pinned: true } : {}),
  source: entry.source,
  ...(entry.uses ? { uses: entry.uses } : {}),
});

const toView = (entry: MemoryEntry): MemoryView => ({
  id: entry.id,
  text: entry.text,
  tags: [...(entry.tags ?? [])],
  createdAt: entry.createdAt ?? entry.updatedAt,
  updatedAt: entry.updatedAt,
  ...(entry.kind ? { kind: entry.kind } : {}),
  ...(entry.pinned ? { pinned: true } : {}),
  source: entry.source,
  ...(entry.uses ? { uses: entry.uses } : {}),
  ...(entry.supersededBy ? { supersededBy: entry.supersededBy } : {}),
  ...(entry.distilled ? { distilled: true } : {}),
});

const parseEntry = (json: string | undefined): MemoryEntry | undefined => {
  if (json === undefined) return undefined;
  try {
    const parsed = MemoryEntry.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/** Live cards: those no newer card replaced. */
const live = (entry: MemoryEntry): boolean => entry.supersededBy === undefined;

/** A card a conversation in `projectId` reads: the project's own and the general (unscoped) ones. */
const inScope = (entry: MemoryEntry, projectId: string | undefined): boolean =>
  entry.projectId === undefined || entry.projectId === projectId;

export class Memories {
  readonly #db: ServiceDatabase;
  readonly #changed: (userId: string) => void;
  readonly #now: () => number;

  constructor(db: ServiceDatabase, changed: (userId: string) => void, now: () => number = Date.now) {
    this.#db = db;
    this.#changed = changed;
    this.#now = now;
  }

  /** Every card the user's agent remembers, newest change first, for the Settings list. */
  views(userId: string): MemoryView[] {
    return this.#of(userId).map(toView);
  }

  /**
   * The memory of whoever owns a session now, looked up on every call: a session handed over to the owner
   * when its user leaves the team must not write the deleted list back. Once the session's chat or run is
   * gone, every call fails and the model is told why. `source` names the session on the cards it writes;
   * `projectOf` gives the registered project the session works in, whose preferences join the fixed block;
   * `recallerOf` who the cards recall and `get` return are counted for (a bot's id, else `direct`). The
   * fixed block is not a recall: every session reads it.
   */
  accessFor(
    ownerOf: () => string | undefined,
    source = "agent",
    projectOf: () => string | undefined = () => undefined,
    recallerOf: () => string = () => DIRECT_RECALL,
  ): MemoryAccess {
    const owner = () => {
      const userId = ownerOf();
      if (userId === undefined) throw new Error("This conversation no longer exists.");
      return userId;
    };
    return {
      recall: async (query, limit, filter) => {
        const userId = owner();
        const found = this.recall(userId, query, limit, filter);
        this.recalled(
          userId,
          found.map((item) => item.id),
          recallerOf(),
        );
        return found;
      },
      retain: async (text, tags, card) => this.retain(owner(), text, tags, { ...card, source }),
      forget: async (id) => {
        this.#remove(owner(), id);
      },
      all: async () => this.#of(owner()).filter(live).map(toItem),
      get: async (ids) => {
        const userId = owner();
        const found = this.get(userId, ids);
        this.recalled(
          userId,
          found.map((item) => item.id),
          recallerOf(),
        );
        return found;
      },
      pinned: async () => this.pinned(owner(), projectOf()),
    };
  }

  /** The best matches for `query`; the newest cards when it has no words. Cards sharing nothing are left out. */
  recall(userId: string, query: string, limit: number, filter: MemoryFilter = {}): MemoryItem[] {
    const tag = filter.tag === undefined ? undefined : cleanTags([filter.tag])[0];
    const items = this.#of(userId).filter(
      (entry) =>
        live(entry) &&
        (filter.kind === undefined || entry.kind === filter.kind) &&
        (tag === undefined || (entry.tags ?? []).includes(tag)) &&
        (filter.since === undefined || entry.updatedAt >= filter.since),
    );
    const wanted = words(query);
    if (wanted.size === 0) return items.slice(0, limit).map(toItem);
    return (
      items
        .map((item, index) => {
          const text = words(`${item.title} ${item.text}`);
          const tags = new Set((item.tags ?? []).flatMap((t) => [...words(t)]));
          let score = 0;
          for (const word of wanted)
            score += (hasWord(text, word) ? 1 : 0) + (hasWord(tags, word) ? TAG_WEIGHT : 0);
          return { item, index, score };
        })
        .filter((ranked) => ranked.score > 0)
        // The list is newest first, so the original index breaks ties by recency; cards in use come first.
        .sort((a, b) => b.score - a.score || (b.item.uses ?? 0) - (a.item.uses ?? 0) || a.index - b.index)
        .slice(0, limit)
        .map((ranked) => toItem(ranked.item))
    );
  }

  /** Counts one recall of each card in `ids` (the user's own; others count nothing) by `by`, now. */
  recalled(userId: string, ids: readonly string[], by: string): void {
    if (ids.length > 0) this.#db.recordMemoryRecalls(userId, ids, by, new Date(this.#now()).toISOString());
  }

  /** Who recalled the user's cards in `ids`, the latest first per card; a forgotten card has none. */
  recalls(userId: string, ids: readonly string[]): MemoryRecall[] {
    return this.#db.memoryRecalls(userId, ids);
  }

  /** Whole cards by id, in the order asked; each one read counts as a use (what learning weighs, M3). */
  get(userId: string, ids: readonly string[]): MemoryItem[] {
    const entries = this.#of(userId);
    const found = ids.flatMap((id) => entries.filter((entry) => entry.id === id));
    for (const entry of found) this.#write(userId, { ...entry, uses: (entry.uses ?? 0) + 1 });
    if (found.length > 0) this.#changed(userId);
    return found.map((entry) => toItem({ ...entry, uses: (entry.uses ?? 0) + 1 }));
  }

  /**
   * The fixed block: pinned cards first, then preferences, newest first; another project's cards stay out
   * (ADR 0047), so a session reads the general ones and those of `projectId`. Whole within `PINNED_CHARS`;
   * the ones past it come as their title with a pointer to `get`, so none is left out without a word.
   */
  pinned(userId: string, projectId?: string): MemoryItem[] {
    const cards = this.#of(userId).filter(
      (entry) => live(entry) && inScope(entry, projectId) && (entry.pinned || entry.kind === "preference"),
    );
    cards.sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false));
    const kept: MemoryItem[] = [];
    let used = 0;
    for (const card of cards) {
      const whole = used + card.text.length <= PINNED_CHARS;
      const text = whole ? card.text : `${card.title} (longer card: read it with get)`;
      if (!whole && used + text.length > PINNED_CHARS * 1.5) break;
      used += text.length;
      kept.push(toItem({ ...card, text }));
    }
    return kept;
  }

  /**
   * Stores a card, or updates the nearly identical one already kept (its tags join the new ones). A card
   * with `projectId` belongs to that project; a nearly identical general card stays general.
   */
  retain(
    userId: string,
    text: string,
    tags: readonly string[],
    card: MemoryCard & { source?: string; distilled?: boolean; confidence?: number; projectId?: string } = {},
  ): MemoryItem {
    const clean = text.trim().replace(/\s+/g, " ");
    if (clean === "") throw new RequestError("A memory needs some text.");
    if (clean.length > MEMORY_TEXT_CHARS)
      throw new RequestError(
        `A memory holds at most ${MEMORY_TEXT_CHARS} characters (this one has ${clean.length}); keep one fact per card.`,
      );
    if (looksSecret(clean, card.title, ...tags))
      throw new RequestError("This looks like a password, token or key; memory never keeps those.");
    const items = this.#of(userId);
    const at = new Date(this.#now()).toISOString();
    const fresh = words(clean);
    const old = items.find(
      (item) =>
        live(item) &&
        (item.text.toLocaleLowerCase("en") === clean.toLocaleLowerCase("en") ||
          similarity(words(item.text), fresh) >= SAME_FACT),
    );
    const id = old?.id ?? this.#newId(items);
    const entry: MemoryEntry = {
      ...(old ?? {}),
      id,
      revision: old?.revision ?? 0,
      title: card.title?.trim().slice(0, 120) || titleOf(clean),
      text: clean,
      source: old?.source ?? card.source ?? "agent",
      ...(old === undefined && card.projectId !== undefined ? { projectId: card.projectId } : {}),
      // The newest tags first; a card keeps at most MEMORY_TAGS.
      tags: cleanTags([...tags, ...(old?.tags ?? [])]).slice(0, MEMORY_TAGS),
      ...((card.kind ?? old?.kind) ? { kind: card.kind ?? old?.kind } : {}),
      ...((card.pinned ?? old?.pinned) ? { pinned: true } : {}),
      ...(card.distilled ? { distilled: true } : {}),
      ...(card.confidence === undefined ? {} : { confidence: card.confidence }),
      createdAt: old?.createdAt ?? at,
      updatedAt: at,
    };
    const saved = this.#write(userId, entry);
    this.#log(userId, old ? "updated" : "created", id, old, saved);
    // A card that replaces another keeps the old one for the timeline, out of recall.
    const replaced =
      card.replaces === undefined ? undefined : items.find((item) => item.id === card.replaces);
    if (replaced && replaced.id !== id) {
      const after = this.#write(userId, { ...replaced, supersededBy: id });
      this.#log(userId, "replaced", replaced.id, replaced, after);
    }
    this.#changed(userId);
    return toItem(saved);
  }

  /**
   * The memory page's own edit: the draft as the user wrote it, at the revision they read, logged so it can
   * be undone like any change.
   */
  save(userId: string, draft: MemoryDraft): void {
    if (looksSecret(draft.text, draft.title, ...(draft.tags ?? [])))
      throw new RequestError("This looks like a password, token or key; memory never keeps those.");
    const before = this.#of(userId).find((entry) => entry.id === draft.id);
    if (!this.#db.saveMemory(userId, draft))
      throw new RequestError("Memory changed or is unavailable. Reload before editing.");
    const after = this.#of(userId).find((entry) => entry.id === draft.id);
    this.#log(userId, before ? "updated" : "created", draft.id, before, after);
    this.#changed(userId);
  }

  /** The memory page's forget, at the revision the user read. */
  forget(userId: string, memoryId: string, revision: number): void {
    const entry = this.#of(userId).find((item) => item.id === memoryId);
    if (entry === undefined || entry.revision !== revision || !this.#remove(userId, memoryId))
      throw new RequestError("Memory changed or is unavailable. Reload before forgetting.");
  }

  /**
   * The memory page's and `/recall`'s search: live cards (a project's own and the unscoped ones when a
   * project is given; only those from `origin` and of `kind` when given, a card without a kind being a
   * fact), matched as `recall` matches them, newest first when the query is empty.
   */
  search(
    userId: string,
    query: string,
    projectId?: string,
    limit = 30,
    origin?: MemoryOrigin,
    kind?: MemoryKind,
  ): MemoryEntry[] {
    const scoped = this.#of(userId).filter(
      (entry) =>
        live(entry) &&
        (projectId === undefined || inScope(entry, projectId)) &&
        (origin === undefined || memoryOrigin(entry.source) === origin) &&
        (kind === undefined || (entry.kind ?? "fact") === kind),
    );
    const wanted = words(query);
    if (wanted.size === 0) return query.trim() === "" ? scoped.slice(0, limit) : [];
    return scoped
      .map((entry, index) => {
        const text = words(`${entry.title} ${entry.text}`);
        const tags = new Set((entry.tags ?? []).flatMap((t) => [...words(t)]));
        let score = 0;
        for (const word of wanted)
          score += (hasWord(text, word) ? 1 : 0) + (hasWord(tags, word) ? TAG_WEIGHT : 0);
        return { entry, index, score };
      })
      .filter((ranked) => ranked.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, limit)
      .map((ranked) => ranked.entry);
  }

  /** The user's own `memory_delete`: the id is looked up in their list only. */
  delete(userId: string, memoryId: string): void {
    if (!this.#remove(userId, memoryId)) throw new RequestError("This memory no longer exists.");
  }

  clear(userId: string): void {
    if (this.#of(userId).length === 0) return;
    this.#db.clearMemory(userId);
    this.#db.clearMemoryChanges(userId);
    this.#changed(userId);
  }

  /** A user removed from the team takes their memories with them. */
  forgetUser(userId: string): void {
    this.#db.clearMemory(userId);
    this.#db.clearMemoryChanges(userId);
    this.#db.deleteUiValue(keyOf(userId));
  }

  /** The timeline (ADR 0028, M3): the user's latest memory changes, newest first. */
  changes(userId: string, limit = 40): MemoryChange[] {
    return this.#db.listMemoryChanges(userId, limit).map((change) => {
      const card = parseEntry(change.after ?? change.before);
      return {
        id: change.id,
        at: change.at,
        action: change.action,
        memoryId: change.memoryId,
        text: card?.text ?? "",
        ...(card?.source ? { source: card.source } : {}),
        ...(card?.distilled ? { distilled: true } : {}),
        ...(change.undone ? { undone: true } : {}),
      };
    });
  }

  /** Puts the card back as it was before one change: a creation is deleted, a deletion comes back. */
  undo(userId: string, changeId: string): void {
    const change = this.#db.listMemoryChanges(userId, 1_000).find((candidate) => candidate.id === changeId);
    if (change === undefined) throw new RequestError("This memory change no longer exists.");
    if (change.undone) throw new RequestError("This change was undone already.");
    const current = this.#of(userId).find((entry) => entry.id === change.memoryId);
    const before = parseEntry(change.before);
    if (before === undefined) {
      if (current) {
        this.#db.forgetMemory(userId, current.id, current.revision);
        this.#release(userId, current.id);
      }
    } else {
      const { revision: _r, updatedAt, ...card } = before;
      if (!this.#db.saveMemory(userId, { ...card, revision: current?.revision ?? 0 }, updatedAt))
        throw new RequestError("The memory changed meanwhile; try again.");
    }
    this.#db.markMemoryChangeUndone(userId, changeId);
    this.#changed(userId);
  }

  #log(
    userId: string,
    action: MemoryChange["action"],
    memoryId: string,
    before?: MemoryEntry,
    after?: MemoryEntry,
  ) {
    this.#db.addMemoryChange({
      id: `mc-${randomUUID().slice(0, 12)}`,
      userId,
      at: new Date(this.#now()).toISOString(),
      action,
      memoryId,
      ...(before ? { before: JSON.stringify(before) } : {}),
      ...(after ? { after: JSON.stringify(after) } : {}),
    });
  }

  #newId(items: readonly MemoryEntry[]): string {
    const taken = new Set(items.map((existing) => existing.id));
    let id: string;
    do id = `m-${randomUUID().slice(0, 8)}`;
    while (taken.has(id));
    return id;
  }

  /**
   * Saves one card at its next revision, changed at its `updatedAt`: a use or a supersede keeps the old
   * time, so it keeps its place in the newest-first order.
   */
  #write(userId: string, entry: MemoryEntry): MemoryEntry {
    const { revision, updatedAt, ...draft } = entry;
    if (!this.#db.saveMemory(userId, { ...draft, revision }, updatedAt))
      throw new RequestError("The memory changed meanwhile; try again.");
    return { ...entry, revision: revision + 1 };
  }

  #remove(userId: string, memoryId: string): boolean {
    const entry = this.#of(userId).find((item) => item.id === memoryId);
    if (entry === undefined) return false;
    const removed = this.#db.forgetMemory(userId, memoryId, entry.revision);
    if (removed) {
      this.#log(userId, "deleted", memoryId, entry);
      this.#release(userId, memoryId);
      this.#changed(userId);
    }
    return removed;
  }

  /** Cards a removed card had replaced are live again: otherwise they would stay hidden for good. */
  #release(userId: string, memoryId: string): void {
    for (const entry of this.#of(userId)) {
      if (entry.supersededBy !== memoryId) continue;
      const { supersededBy: _replacedBy, ...card } = entry;
      const after = this.#write(userId, card);
      this.#log(userId, "updated", entry.id, entry, after);
    }
  }

  /** The user's cards, newest change first; facts kept before ADR 0028 move into `memory_items` once. */
  #of(userId: string): MemoryEntry[] {
    const old = this.#db.getUiValue(keyOf(userId));
    if (old !== undefined) {
      const stored = MemoryView.array().safeParse(old);
      for (const view of stored.success ? [...stored.data].reverse() : []) {
        this.#db.saveMemory(
          userId,
          {
            id: view.id,
            revision: 0,
            title: titleOf(view.text),
            text: view.text.slice(0, MEMORY_TEXT_CHARS),
            source: "agent",
            tags: cleanTags(view.tags ?? []).slice(0, MEMORY_TAGS),
            createdAt: view.createdAt,
          },
          view.updatedAt,
        );
      }
      this.#db.deleteUiValue(keyOf(userId));
    }
    return this.#db.allMemory(userId);
  }
}
