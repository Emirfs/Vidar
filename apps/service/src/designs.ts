/**
 * Designs (ADR 0023): CAD models kept as SolidCraft's design JSON, one row per saved state (a design
 * revision). The CAD pane's live session loads the latest revision and saves each change back; the agent's
 * changes arrive the same way. A private design is its owner's alone (and their agents'); a shared one is
 * open to the whole team, and members may edit it. Only its owner changes the sharing or deletes it.
 */
import type { Database } from "bun:sqlite";
import type {
  BoardFacts,
  DesignAnchor,
  DesignComment,
  DesignDetail,
  DesignFacts,
  DesignKind,
  DesignRevisionView,
  DesignSharing,
  DesignSource,
  DesignSummary,
} from "@cockpit/protocol";
import { RequestError } from "./runs.ts";
import type { Actor } from "./team.ts";

export const DESIGNS_MIGRATION = `CREATE TABLE designs (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sharing TEXT NOT NULL CHECK (sharing IN ('private','team')),
  description TEXT NOT NULL DEFAULT '',
  chat_id TEXT,
  folder TEXT,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX designs_by_update ON designs(updated_at DESC);
CREATE TABLE design_revisions (
  design_id TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL,
  author TEXT NOT NULL,
  summary TEXT NOT NULL,
  facts TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (design_id, revision)
) WITHOUT ROWID;`;

/** Circuit boards (ADR 0027) are designs of their own kind; their revisions hold a board source. */
export const DESIGN_KIND_MIGRATION =
  "ALTER TABLE designs ADD COLUMN kind TEXT NOT NULL DEFAULT 'cad' CHECK (kind IN ('cad','board'));";

/** Comments pinned to designs (phase 3): each a JSON thread. */
export const DESIGN_COMMENTS_MIGRATION = `CREATE TABLE design_comments (
  id TEXT PRIMARY KEY,
  design_id TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  comment TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX design_comments_by_design ON design_comments(design_id, updated_at);`;

/**
 * The design cards recall searches (phase 4): one row per design, its name and the text `designCard` writes
 * from its description, what its latest revision measures and its open comments.
 */
export const DESIGN_SEARCH_MIGRATION =
  "CREATE VIRTUAL TABLE design_search USING fts5(design_id UNINDEXED, title, text);";

/** A comment as stored: names are looked up when it is shown, so a renamed person reads right. */
export interface CommentRecord {
  id: string;
  designId: string;
  revision: number;
  anchor: DesignAnchor;
  text: string;
  author: string;
  status: "open" | "resolved";
  resolution?: string;
  /** Who resolved it; `<userId>:agent` when their agent did. */
  resolvedBy?: string;
  replies: { author: string; agent: boolean; text: string; at: string }[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Hand edits by one person this close together fold into one revision (the earlier one is dropped), so the
 * history reads in steps instead of every pause in editing. Numbers never go back, so a stale save is
 * always caught.
 */
export const COALESCE_MS = 2 * 60_000;

export interface DesignRecord {
  id: string;
  kind: DesignKind;
  ownerUserId: string;
  name: string;
  sharing: DesignSharing;
  description: string;
  chatId?: string;
  folder?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface RevisionRecord {
  revision: number;
  text: string;
  source: DesignSource;
  author: string;
  summary: string;
  at: string;
  /** What this state measures (phase 4), when the pane that saved it said. */
  facts?: DesignFacts;
}

export interface DesignStore {
  insert(record: DesignRecord): void;
  get(id: string): DesignRecord | undefined;
  /** Every design, newest change first. */
  list(): DesignRecord[];
  update(record: DesignRecord): void;
  remove(id: string): void;
  /** Every revision, newest first, without their JSON. */
  revisions(id: string): Omit<RevisionRecord, "text" | "facts">[];
  revision(id: string, revision: number): RevisionRecord | undefined;
  addRevision(id: string, revision: RevisionRecord): void;
  removeRevision(id: string, revision: number): void;
  comments(designId: string): CommentRecord[];
  comment(id: string): CommentRecord | undefined;
  putComment(comment: CommentRecord): void;
  removeComment(id: string): void;
  /** Each design's open comments and when its comments last changed. */
  commentStats(): Map<string, { open: number; at: string }>;
  /** Puts a design's card in the search index, replacing the one before. */
  index(designId: string, title: string, text: string): void;
  unindex(designId: string): void;
  /** Design ids whose cards match an FTS5 query, best first. */
  search(match: string, limit: number): string[];
}

interface DesignRow {
  id: string;
  kind: DesignKind;
  owner_user_id: string;
  name: string;
  sharing: DesignSharing;
  description: string;
  chat_id: string | null;
  folder: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

const toRecord = (row: DesignRow): DesignRecord => ({
  id: row.id,
  kind: row.kind,
  ownerUserId: row.owner_user_id,
  name: row.name,
  sharing: row.sharing,
  description: row.description,
  ...(row.chat_id ? { chatId: row.chat_id } : {}),
  ...(row.folder ? { folder: row.folder } : {}),
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export function designStore(db: Database): DesignStore {
  const insert = db.query(
    `INSERT INTO designs (id, kind, owner_user_id, name, sharing, description, chat_id, folder, revision, created_at, updated_at)
     VALUES ($id, $kind, $owner, $name, $sharing, $description, $chat, $folder, $revision, $created, $updated)`,
  );
  const get = db.query<DesignRow, [string]>("SELECT * FROM designs WHERE id = ?");
  const list = db.query<DesignRow, []>("SELECT * FROM designs ORDER BY updated_at DESC, id");
  const update = db.query(
    `UPDATE designs SET name = $name, sharing = $sharing, description = $description, chat_id = $chat,
       folder = $folder, revision = $revision, updated_at = $updated WHERE id = $id`,
  );
  const remove = db.query("DELETE FROM designs WHERE id = ?");
  const revisions = db.query<
    { revision: number; source: DesignSource; author: string; summary: string; at: string },
    [string]
  >(
    "SELECT revision, source, author, summary, at FROM design_revisions WHERE design_id = ? ORDER BY revision DESC",
  );
  const revision = db.query<
    {
      revision: number;
      text: string;
      source: DesignSource;
      author: string;
      summary: string;
      at: string;
      facts: string | null;
    },
    [string, number]
  >(
    "SELECT revision, text, source, author, summary, at, facts FROM design_revisions WHERE design_id = ? AND revision = ?",
  );
  const addRevision = db.query(
    `INSERT INTO design_revisions (design_id, revision, text, source, author, summary, at, facts)
     VALUES ($design, $revision, $text, $source, $author, $summary, $at, $facts)`,
  );
  const unindex = db.query("DELETE FROM design_search WHERE design_id = ?");
  const index = db.query("INSERT INTO design_search (design_id, title, text) VALUES (?, ?, ?)");
  const search = db.query<{ design_id: string }, [string, number]>(
    "SELECT design_id FROM design_search WHERE design_search MATCH ? ORDER BY bm25(design_search, 0, 4, 1) LIMIT ?",
  );
  const removeRevision = db.query("DELETE FROM design_revisions WHERE design_id = ? AND revision = ?");
  const comments = db.query<{ comment: string }, [string]>(
    "SELECT comment FROM design_comments WHERE design_id = ? ORDER BY json_extract(comment, '$.createdAt'), id",
  );
  const comment = db.query<{ comment: string }, [string]>("SELECT comment FROM design_comments WHERE id = ?");
  const putComment = db.query(
    `INSERT INTO design_comments (id, design_id, comment, status, updated_at) VALUES ($id, $design, $comment, $status, $at)
     ON CONFLICT(id) DO UPDATE SET comment = excluded.comment, status = excluded.status, updated_at = excluded.updated_at`,
  );
  const removeComment = db.query("DELETE FROM design_comments WHERE id = ?");
  const commentStats = db.query<{ design_id: string; open: number; at: string }, []>(
    "SELECT design_id, sum(status = 'open') AS open, max(updated_at) AS at FROM design_comments GROUP BY design_id",
  );
  const params = (r: DesignRecord) => ({
    $id: r.id,
    $name: r.name,
    $sharing: r.sharing,
    $description: r.description,
    $chat: r.chatId ?? null,
    $folder: r.folder ?? null,
    $revision: r.revision,
    $updated: r.updatedAt,
  });
  return {
    insert: (r) => insert.run({ ...params(r), $kind: r.kind, $owner: r.ownerUserId, $created: r.createdAt }),
    get: (id) => {
      const row = get.get(id);
      return row ? toRecord(row) : undefined;
    },
    list: () => list.all().map(toRecord),
    update: (r) => update.run(params(r)),
    remove: (id) => remove.run(id),
    revisions: (id) => revisions.all(id),
    revision: (id, n) => {
      const row = revision.get(id, n);
      if (!row) return undefined;
      const { facts, ...rest } = row;
      return { ...rest, ...(facts ? { facts: JSON.parse(facts) as DesignFacts } : {}) };
    },
    addRevision: (id, r) =>
      addRevision.run({
        $design: id,
        $revision: r.revision,
        $text: r.text,
        $source: r.source,
        $author: r.author,
        $summary: r.summary,
        $at: r.at,
        $facts: r.facts ? JSON.stringify(r.facts) : null,
      }),
    removeRevision: (id, n) => removeRevision.run(id, n),
    comments: (id) => comments.all(id).map((row) => JSON.parse(row.comment) as CommentRecord),
    comment: (id) => {
      const row = comment.get(id);
      return row ? (JSON.parse(row.comment) as CommentRecord) : undefined;
    },
    putComment: (c) =>
      putComment.run({
        $id: c.id,
        $design: c.designId,
        $comment: JSON.stringify(c),
        $status: c.status,
        $at: c.updatedAt,
      }),
    removeComment: (id) => removeComment.run(id),
    commentStats: () =>
      new Map(commentStats.all().map((row) => [row.design_id, { open: row.open, at: row.at }])),
    index: (id, title, text) =>
      db.transaction(() => {
        unindex.run(id);
        index.run(id, title, text);
      })(),
    unindex: (id) => unindex.run(id),
    search: (match, limit) => search.all(match, limit).map((row) => row.design_id),
  };
}

const SUMMARY: Record<DesignSource, string> = {
  user: "Edited by hand",
  agent: "Changed by the agent",
  import: "Brought in from a file",
  restore: "Back to an earlier revision",
};

/** The save of a pane: written, or refused because the design moved on since `baseRevision`. */
export type SaveResult = { design: DesignDetail; conflict?: true };

/** What may happen to designs, decided per caller, and the views every list and pane show. */
export class Designs {
  readonly #store: DesignStore;
  readonly #name: (userId: string) => string;
  readonly #changed: () => void;
  readonly #now: () => Date;

  constructor(
    store: DesignStore,
    name: (userId: string) => string,
    changed: () => void,
    now = () => new Date(),
  ) {
    this.#store = store;
    this.#name = name;
    this.#changed = changed;
    this.#now = now;
  }

  /** A private design is its owner's alone; a shared one is the team's. */
  static canRead(actor: Pick<Actor, "userId">, design: DesignRecord): boolean {
    return design.ownerUserId === actor.userId || design.sharing === "team";
  }

  /** Viewers read; everyone else who may read a design may change it. */
  static canEdit(actor: Pick<Actor, "userId" | "role">, design: DesignRecord): boolean {
    return actor.role !== "viewer" && Designs.canRead(actor, design);
  }

  /** The designs `actor` may open, newest change first. */
  visibleTo(actor: Pick<Actor, "userId">): DesignSummary[] {
    const stats = this.#store.commentStats();
    return this.#store
      .list()
      .filter((d) => Designs.canRead(actor, d))
      .map((d) => this.#summary(d, stats));
  }

  /** The design if `actor` may read it; the same error whether it is missing or someone else's. */
  record(actor: Pick<Actor, "userId">, designId: string): DesignRecord {
    const design = this.#store.get(designId);
    if (!design || !Designs.canRead(actor, design)) throw new RequestError("This design no longer exists.");
    return design;
  }

  /** One design as lists show it, if `actor` may read it. */
  summary(actor: Pick<Actor, "userId">, designId: string): DesignSummary {
    return this.#summary(this.record(actor, designId));
  }

  create(
    actor: Pick<Actor, "userId">,
    input: { name: string; kind?: DesignKind; chatId?: string; folder?: string },
  ): string {
    const at = this.#now().toISOString();
    const id = crypto.randomUUID();
    this.#store.insert({
      id,
      kind: input.kind ?? "cad",
      ownerUserId: actor.userId,
      name: input.name.trim(),
      sharing: "private",
      description: "",
      ...(input.chatId ? { chatId: input.chatId } : {}),
      ...(input.folder ? { folder: input.folder } : {}),
      revision: 0,
      createdAt: at,
      updatedAt: at,
    });
    this.#index(id);
    this.#changed();
    return id;
  }

  read(actor: Pick<Actor, "userId">, designId: string, revision?: number): DesignDetail {
    return this.#detail(this.record(actor, designId), revision);
  }

  save(
    actor: Pick<Actor, "userId" | "role">,
    input: {
      designId: string;
      baseRevision: number;
      text: string;
      /** `import`: a file brought in as the first revision (phase 5); only the service saves those. */
      source: "user" | "agent" | "import";
      summary?: string;
      facts?: DesignFacts;
    },
  ): SaveResult {
    const design = this.#editable(actor, input.designId);
    if (input.baseRevision !== design.revision) return { design: this.#detail(design), conflict: true };
    const latest = design.revision > 0 ? this.#store.revision(design.id, design.revision) : undefined;
    if (latest?.text === input.text) return { design: this.#detail(design) };
    const at = this.#now();
    const summary = input.summary?.trim() || SUMMARY[input.source];
    // A hand edit right after another by the same person replaces it (see COALESCE_MS); each of the
    // agent's steps stays a revision of its own, so any of them can be gone back to.
    const fold =
      input.source === "user" &&
      latest !== undefined &&
      latest.source === input.source &&
      latest.author === actor.userId &&
      at.getTime() - Date.parse(latest.at) < COALESCE_MS;
    this.#write(
      design,
      {
        text: input.text,
        source: input.source,
        author: actor.userId,
        summary,
        at,
        ...(input.facts ? { facts: input.facts } : {}),
      },
      fold,
    );
    return { design: this.#detail(this.#store.get(design.id) ?? design) };
  }

  set(
    actor: Pick<Actor, "userId" | "role">,
    input: { designId: string; name?: string; description?: string; sharing?: DesignSharing },
  ): void {
    const design = this.#editable(actor, input.designId);
    if (input.sharing !== undefined && design.ownerUserId !== actor.userId)
      throw new RequestError("Only the person who made this design can share it or make it private.");
    this.#store.update({
      ...design,
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description.trim() } : {}),
      ...(input.sharing !== undefined ? { sharing: input.sharing } : {}),
      updatedAt: this.#now().toISOString(),
    });
    this.#index(design.id);
    this.#changed();
  }

  delete(actor: Pick<Actor, "userId" | "role">, designId: string): void {
    const design = this.#editable(actor, designId);
    if (design.ownerUserId !== actor.userId)
      throw new RequestError("Only the person who made this design can delete it.");
    this.#store.remove(design.id);
    this.#store.unindex(design.id);
    this.#changed();
  }

  restore(actor: Pick<Actor, "userId" | "role">, designId: string, revision: number): DesignDetail {
    const design = this.#editable(actor, designId);
    const old = this.#store.revision(design.id, revision);
    if (!old) throw new RequestError(`Revision ${revision} of this design no longer exists.`);
    if (revision === design.revision) return this.#detail(design);
    this.#write(
      design,
      {
        text: old.text,
        source: "restore",
        author: actor.userId,
        summary: `Back to revision ${revision}`,
        at: this.#now(),
        ...(old.facts ? { facts: old.facts } : {}),
      },
      false,
    );
    return this.#detail(this.#store.get(design.id) ?? design);
  }

  // --- Recall (phase 4) -----------------------------------------------------------------------------

  /** The designs `actor` may open whose cards match `query`, best first, each with its card. */
  search(
    actor: Pick<Actor, "userId">,
    query: string,
    limit: number,
  ): { design: DesignSummary; card: string }[] {
    const match = searchQuery(query);
    if (!match) return [];
    const stats = this.#store.commentStats();
    const found: { design: DesignSummary; card: string }[] = [];
    for (const id of this.#store.search(match, limit * 4)) {
      const design = this.#store.get(id);
      if (!design || !Designs.canRead(actor, design)) continue;
      found.push({ design: this.#summary(design, stats), card: this.card(design) });
      if (found.length >= limit) break;
    }
    return found;
  }

  /** A design's card: what it is, what it measures, and what is still asked of it. */
  card(design: DesignRecord): string {
    const latest = design.revision > 0 ? this.#store.revision(design.id, design.revision) : undefined;
    const open = this.#store
      .comments(design.id)
      .filter((c) => c.status === "open")
      .map((c) => ({ text: c.text, authorName: this.#name(c.author) }));
    return designCard({ ...design, ownerName: this.#name(design.ownerUserId) }, latest?.facts, open);
  }

  /** The card of a design `actor` may read, with its revisions, for the agent. */
  details(actor: Pick<Actor, "userId">, designId: string): string {
    const design = this.record(actor, designId);
    const revisions = this.#store
      .revisions(design.id)
      .slice(0, 20)
      .map(
        (r) =>
          `- revision ${r.revision}: ${r.summary} (${r.source === "agent" ? `${this.#name(r.author)}'s agent` : this.#name(r.author)}, ${r.at.slice(0, 16).replace("T", " ")})`,
      );
    return [
      this.card(design),
      ...(revisions.length > 0 ? ["Revisions, newest first:", ...revisions] : []),
    ].join("\n");
  }

  #index(designId: string): void {
    const design = this.#store.get(designId);
    if (design) this.#store.index(design.id, design.name, this.card(design));
  }

  /** Binds a design to the chat its fix requests go to. */
  bindChat(designId: string, chatId: string): void {
    const design = this.#store.get(designId);
    if (!design || design.chatId === chatId) return;
    this.#store.update({ ...design, chatId });
    this.#changed();
  }

  // --- Comments (phase 3) ---------------------------------------------------------------------------

  comments(actor: Pick<Actor, "userId">, designId: string): DesignComment[] {
    const design = this.record(actor, designId);
    return this.#store.comments(design.id).map((c) => this.#commentView(c));
  }

  /** The comments `ids` names (every open one when absent), for a fix request. */
  toFix(actor: Pick<Actor, "userId">, designId: string, ids?: readonly string[]): DesignComment[] {
    return this.comments(actor, designId).filter((c) => (ids ? ids.includes(c.id) : c.status === "open"));
  }

  addComment(
    actor: Pick<Actor, "userId" | "role">,
    input: { designId: string; anchor: DesignAnchor; text: string },
  ): string {
    const design = this.#editable(actor, input.designId);
    const at = this.#now().toISOString();
    const id = crypto.randomUUID();
    this.#store.putComment({
      id,
      designId: design.id,
      revision: design.revision,
      anchor: input.anchor,
      text: input.text.trim(),
      author: actor.userId,
      status: "open",
      replies: [],
      createdAt: at,
      updatedAt: at,
    });
    this.#index(design.id);
    this.#changed();
    return id;
  }

  reply(actor: Pick<Actor, "userId" | "role">, commentId: string, text: string, agent = false): void {
    const comment = this.#comment(actor, commentId);
    const at = this.#now().toISOString();
    this.#store.putComment({
      ...comment,
      replies: [...comment.replies, { author: actor.userId, agent, text: text.trim(), at }],
      updatedAt: at,
    });
    this.#changed();
  }

  resolve(
    actor: Pick<Actor, "userId" | "role">,
    commentId: string,
    resolved: boolean,
    note?: string,
    agent = false,
  ): void {
    const comment = this.#comment(actor, commentId);
    const at = this.#now().toISOString();
    const { resolution: _resolution, resolvedBy: _resolvedBy, ...rest } = comment;
    const resolution = note?.trim();
    this.#store.putComment(
      resolved
        ? {
            ...rest,
            status: "resolved",
            ...(resolution ? { resolution } : {}),
            resolvedBy: agent ? `${actor.userId}:agent` : actor.userId,
            updatedAt: at,
          }
        : { ...rest, status: "open", updatedAt: at },
    );
    this.#index(comment.designId);
    this.#changed();
  }

  deleteComment(actor: Pick<Actor, "userId" | "role">, commentId: string): void {
    const comment = this.#comment(actor, commentId);
    const design = this.record(actor, comment.designId);
    if (comment.author !== actor.userId && design.ownerUserId !== actor.userId)
      throw new RequestError("Only who wrote this comment, or who made the design, can delete it.");
    this.#store.removeComment(comment.id);
    this.#index(comment.designId);
    this.#changed();
  }

  #comment(actor: Pick<Actor, "userId" | "role">, commentId: string): CommentRecord {
    const comment = this.#store.comment(commentId);
    if (!comment) throw new RequestError("This comment no longer exists.");
    this.#editable(actor, comment.designId);
    return comment;
  }

  #who(id: string, agent: boolean): string {
    return agent ? `${this.#name(id)}'s agent` : this.#name(id);
  }

  #commentView(c: CommentRecord): DesignComment {
    const byAgent = c.resolvedBy?.endsWith(":agent") ?? false;
    const resolver = c.resolvedBy?.replace(/:agent$/, "");
    return {
      id: c.id,
      designId: c.designId,
      revision: c.revision,
      anchor: c.anchor,
      text: c.text,
      authorUserId: c.author,
      authorName: this.#name(c.author),
      status: c.status,
      ...(c.resolution ? { resolution: c.resolution } : {}),
      ...(resolver ? { resolvedByName: this.#who(resolver, byAgent) } : {}),
      replies: c.replies.map((r) => ({
        authorUserId: r.author,
        authorName: this.#who(r.author, r.agent),
        agent: r.agent,
        text: r.text,
        at: r.at,
      })),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  #editable(actor: Pick<Actor, "userId" | "role">, designId: string): DesignRecord {
    const design = this.record(actor, designId);
    if (!Designs.canEdit(actor, design))
      throw new RequestError("You may look at this design but not change it.");
    return design;
  }

  #write(
    design: DesignRecord,
    next: {
      text: string;
      source: DesignSource;
      author: string;
      summary: string;
      at: Date;
      facts?: DesignFacts;
    },
    fold: boolean,
  ): void {
    const revision = design.revision + 1;
    const at = next.at.toISOString();
    if (fold) this.#store.removeRevision(design.id, design.revision);
    this.#store.addRevision(design.id, {
      revision,
      text: next.text,
      source: next.source,
      author: next.author,
      summary: next.summary,
      at,
      ...(next.facts ? { facts: next.facts } : {}),
    });
    this.#store.update({ ...design, revision, updatedAt: at });
    this.#index(design.id);
    this.#changed();
  }

  #summary(design: DesignRecord, stats = this.#store.commentStats()): DesignSummary {
    const comments = stats.get(design.id);
    return {
      id: design.id,
      kind: design.kind,
      name: design.name,
      ownerUserId: design.ownerUserId,
      ownerName: this.#name(design.ownerUserId),
      sharing: design.sharing,
      description: design.description,
      ...(design.chatId ? { chatId: design.chatId } : {}),
      ...(design.folder ? { folder: design.folder } : {}),
      revision: design.revision,
      openComments: comments?.open ?? 0,
      ...(comments ? { commentsAt: comments.at } : {}),
      createdAt: design.createdAt,
      updatedAt: design.updatedAt,
    };
  }

  #detail(design: DesignRecord, asked?: number): DesignDetail {
    const revisions: DesignRevisionView[] = this.#store.revisions(design.id).map((r) => ({
      revision: r.revision,
      source: r.source,
      authorUserId: r.author,
      authorName: this.#name(r.author),
      summary: r.summary,
      at: r.at,
    }));
    const wanted = asked ?? design.revision;
    const found = wanted > 0 ? this.#store.revision(design.id, wanted) : undefined;
    if (asked !== undefined && !found)
      throw new RequestError(`Revision ${asked} of this design no longer exists.`);
    return {
      ...this.#summary(design),
      revisions,
      ...(found ? { text: found.text } : {}),
      textRevision: found ? found.revision : 0,
      ...(found?.facts ? { facts: found.facts } : {}),
    };
  }
}

const point = (p: readonly number[]) => `(${p.map((n) => Math.round(n * 100) / 100).join(", ")})`;

/** What a board comment is pinned to, as the pcb_* tools name it. */
const TARGET_WORDS = { part: "part", pin: "pin", net: "net", trace: "trace", board: "the board" } as const;

/** Where a comment is pinned, in the words SolidCraft's tools (or, on a board, the pcb_* tools) take. */
export function anchorText(anchor: DesignAnchor): string {
  if (anchor.view) {
    const where =
      anchor.view === "schematic"
        ? `in the schematic at ${point(anchor.point.slice(0, 2))}`
        : anchor.view === "3d"
          ? "in the 3D view"
          : `on the board at ${point(anchor.point.slice(0, 2))} mm`;
    if (!anchor.target) return where;
    return anchor.target.kind === "board"
      ? `on the board, ${where}`
      : `on ${TARGET_WORDS[anchor.target.kind]} ${anchor.target.ref}, ${where}`;
  }
  return [
    `at ${point(anchor.point)} mm`,
    ...(anchor.body ? [`on body "${anchor.body}"`] : []),
    ...(anchor.face !== undefined ? [`face ${anchor.face}`] : []),
    ...(anchor.edge !== undefined ? [`edge ${anchor.edge}`] : []),
    ...(anchor.normal ? [`normal ${point(anchor.normal)}`] : []),
  ].join(", ");
}

/** The message a fix request sends the design's chat: each comment, where it is pinned, and what to do. */
export function fixMessage(
  design: { id: string; name: string; kind?: DesignKind },
  comments: readonly DesignComment[],
): string {
  const lines = comments.map((c, i) => {
    const replies = c.replies.map((r) => `${r.authorName}: ${r.text}`).join(" / ");
    return `${i + 1}. [comment ${c.id}] ${c.authorName}: "${c.text}" (${anchorText(c.anchor)})${replies ? `\n   Replies: ${replies}` : ""}`;
  });
  return [
    `Please fix ${comments.length === 1 ? "this comment" : `these ${comments.length} comments`} on the ${design.kind === "board" ? "circuit board" : "design"} "${design.name}" (design ${design.id}):`,
    ...lines,
    "",
    design.kind === "board"
      ? "Open the board with pcb_board, change what each comment asks for on the part, pin, net or trace it is pinned to, check it with pcb_read and pcb_view, then resolve each comment with pcb_comments, saying what you did."
      : "Open the design with cad_design, change what each comment asks for at the place it is pinned, check it with measure and cad_screenshot, then resolve each comment with cad_comments, saying what you did.",
  ].join("\n");
}

/**
 * An FTS5 query for `query`'s words, any of them; each is matched by its start, so Turkish and English
 * endings ("kutusunun", "brackets") still find "kutu" and "bracket". Undefined when it has no words.
 */
export function searchQuery(query: string): string | undefined {
  const words =
    query
      .toLocaleLowerCase("tr")
      .match(/[\p{L}\p{N}_]+/gu)
      ?.slice(0, 12) ?? [];
  const stems = [
    ...new Set(
      words
        .filter((w) => w.length >= 2)
        .map((w) => (w.length > 5 ? w.slice(0, Math.max(5, w.length - 3)) : w)),
    ),
  ];
  return stems.length > 0 ? stems.map((stem) => `"${stem}"*`).join(" OR ") : undefined;
}

const fixed = (n: number, digits = 1) => String(Math.round(n * 10 ** digits) / 10 ** digits);

/** The text recall searches and the agent reads for a design (`Designs.card`). */
export function designCard(
  design: Pick<DesignRecord, "id" | "name" | "description" | "sharing" | "revision" | "updatedAt"> & {
    ownerName: string;
    kind?: DesignKind;
  },
  facts: DesignFacts | undefined,
  openComments: readonly { text: string; authorName: string }[],
): string {
  const unit = facts?.units ?? "mm";
  const lines = [
    `${design.kind === "board" ? "Circuit board" : "Design"} "${design.name}" (id ${design.id}) by ${design.ownerName}, ${design.sharing === "team" ? "shared with the team" : "private"}, revision ${design.revision}, last changed ${design.updatedAt.slice(0, 10)}.`,
  ];
  if (design.description) lines.push(design.description);
  if (facts?.board) lines.push(...boardLines(facts.board));
  if (facts) {
    for (const body of facts.bodies) {
      const parts = [
        ...(body.size ? [`${body.size.map((n) => fixed(n, 2)).join(" × ")} ${unit}`] : []),
        ...(body.volumeMm3 !== undefined ? [`volume ${fixed(body.volumeMm3 / 1000, 2)} cm³`] : []),
        ...(body.areaMm2 !== undefined ? [`area ${fixed(body.areaMm2 / 100, 1)} cm²`] : []),
        ...(body.massG !== undefined ? [`mass ${fixed(body.massG, 1)} g`] : []),
        ...(body.material ? [`material ${body.material}`] : []),
      ];
      lines.push(`Body "${body.name}": ${parts.join(", ") || "not measured"}.`);
    }
    if (facts.parameters.length > 0)
      lines.push(
        `Parameters: ${facts.parameters
          .map(
            (p) =>
              `${p.name} = ${p.expression ?? (p.value !== undefined ? fixed(p.value, 3) : "?")}${p.comment ? ` (${p.comment})` : ""}`,
          )
          .join("; ")}.`,
      );
    if (facts.features.length > 0)
      lines.push(
        `Features: ${facts.features
          .map((f) => `${f.name} (${f.type.replace(/Feature$/, "")})${f.error ? ` [error: ${f.error}]` : ""}`)
          .join(", ")}.`,
      );
  }
  if (openComments.length > 0)
    lines.push(`Open comments: ${openComments.map((c) => `${c.authorName}: "${c.text}"`).join("; ")}.`);
  return lines.join("\n");
}

/** A board's card lines: its size, parts with their values and footprints, nets and problems. */
function boardLines(board: BoardFacts): string[] {
  const size =
    board.width !== undefined && board.height !== undefined
      ? `${fixed(board.width, 1)} × ${fixed(board.height, 1)} mm, `
      : "";
  return [
    `Board: ${size}${board.layers ?? 2} layers, ${board.parts.length} parts, ${board.errors} errors, ${board.warnings} warnings.`,
    ...(board.parts.length > 0
      ? [
          `Parts: ${board.parts
            .map((p) => [p.ref, p.type, p.value, p.mpn, p.footprint].filter(Boolean).join(" "))
            .join("; ")}.`,
        ]
      : []),
    ...(board.nets.length > 0
      ? [`Nets: ${board.nets.map((n) => `${n.name} (${n.pins} pins)`).join(", ")}.`]
      : []),
  ];
}
