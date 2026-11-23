/**
 * The team memory pool (packages/protocol/src/pool.ts). A member proposes one revision of their own memory;
 * the owner approves or rejects it; approved items are read by the whole team, or by one project room's
 * members. Every proposal, review and deletion is written to `pool_audit`, which keeps no item content.
 */
import type { Database } from "bun:sqlite";
import { MemoryEntry, type PoolAudit, type PoolItem, type PoolPage } from "@cockpit/protocol";
import { RequestError } from "./runs.ts";

export const POOL_MIGRATION = `CREATE TABLE pool_items (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  author_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
  origin_id TEXT NOT NULL,
  origin_revision INTEGER NOT NULL,
  proposed_at TEXT NOT NULL,
  reviewer TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL,
  UNIQUE (origin_id, origin_revision)
);
CREATE VIRTUAL TABLE pool_search USING fts5(title, text);
CREATE TRIGGER pool_added AFTER INSERT ON pool_items BEGIN
  INSERT INTO pool_search(rowid,title,text) VALUES (new.rowid,new.title,new.text);
END;
CREATE TRIGGER pool_removed AFTER DELETE ON pool_items BEGIN
  DELETE FROM pool_search WHERE rowid=old.rowid;
END;
CREATE TABLE pool_audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('proposed','approved','rejected','deleted')),
  at TEXT NOT NULL,
  note TEXT
);`;

interface ItemRow {
  id: string;
  project_id: string | null;
  author: string;
  author_name: string;
  status: PoolItem["status"];
  origin_id: string;
  origin_revision: number;
  proposed_at: string;
  reviewer: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  title: string;
  text: string;
  source: string;
}

const toItem = (r: ItemRow): PoolItem => ({
  id: r.id,
  title: r.title,
  text: r.text,
  source: r.source,
  ...(r.project_id ? { projectId: r.project_id } : {}),
  author: r.author,
  authorName: r.author_name,
  status: r.status,
  origin: { memoryId: r.origin_id, revision: r.origin_revision },
  proposedAt: r.proposed_at,
  ...(r.reviewer ? { reviewer: r.reviewer } : {}),
  ...(r.reviewed_at ? { reviewedAt: r.reviewed_at } : {}),
  ...(r.review_note ? { reviewNote: r.review_note } : {}),
});

export interface PoolReader {
  userId: string;
  owner: boolean;
}

export interface MemoryPool {
  /** What `reader` may see: approved items of the team and of their project rooms, plus their own proposals; everything for the owner. */
  list(reader: PoolReader, query: string, projectId?: string): PoolPage;
  /** Approved items only, for `/recall`. */
  search(userId: string, query: string, projectId?: string): PoolItem[];
  propose(
    author: { userId: string; name: string },
    memoryId: string,
    revision: number,
    projectId?: string,
  ): void;
  review(reviewer: string, itemId: string, approve: boolean, note?: string): void;
  remove(actor: PoolReader, itemId: string): void;
  /** Writes the audit entries of a project's items before the project, and with it they, are removed. */
  projectRemoved(actor: string, projectId: string): void;
}

/** The FTS5 query for up to 8 words of `query`; undefined when it has none. */
const match = (query: string) =>
  query
    .match(/[\p{L}\p{N}_-]+/gu)
    ?.slice(0, 8)
    .map((word) => `"${word}"`)
    .join(" OR ");

export function memoryPool(db: Database): MemoryPool {
  // ?1 reader, ?2 reader is owner (1/0), ?3 project filter or null, ?4 approved only (1/0).
  const visible = `(?2 = 1 AND ?4 = 0)
      OR (p.status = 'approved' AND (p.project_id IS NULL OR EXISTS (
        SELECT 1 FROM room_members r WHERE r.project_id = p.project_id AND r.user_id = ?1)))
      OR (?4 = 0 AND p.author = ?1)`;
  const scope = "(?3 IS NULL OR p.project_id IS NULL OR p.project_id = ?3)";
  const recent = db.query<ItemRow, [string, number, string | null, number]>(
    `SELECT p.* FROM pool_items p WHERE (${visible}) AND ${scope} ORDER BY p.proposed_at DESC, p.id LIMIT 30`,
  );
  const found = db.query<ItemRow, [string, number, string | null, number, string]>(
    `SELECT p.* FROM pool_items p JOIN pool_search s ON s.rowid = p.rowid
     WHERE (${visible}) AND ${scope} AND pool_search MATCH ?5 ORDER BY bm25(pool_search), p.id LIMIT 30`,
  );
  const audit = db.query<
    {
      seq: number;
      item_id: string;
      actor: string;
      action: PoolAudit["action"];
      at: string;
      note: string | null;
    },
    []
  >("SELECT * FROM pool_audit ORDER BY seq DESC LIMIT 50");
  const log = db.query("INSERT INTO pool_audit (item_id, actor, action, at, note) VALUES (?, ?, ?, ?, ?)");
  const memory = db.query<{ record: string }, [string, string, number, string]>(
    "SELECT record FROM memory_items WHERE id = ? AND user_id = ? AND revision = ? AND (expires_at IS NULL OR expires_at > ?)",
  );
  const member = db.query("SELECT 1 FROM room_members WHERE project_id = ? AND user_id = ?");
  const insert = db.query(
    `INSERT OR IGNORE INTO pool_items (id, project_id, author, author_name, status, origin_id, origin_revision, proposed_at, title, text, source)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
  );
  const get = db.query<ItemRow, [string]>("SELECT * FROM pool_items WHERE id = ?");
  const decide = db.query(
    "UPDATE pool_items SET status = ?, reviewer = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND status = 'pending'",
  );
  const drop = db.query("DELETE FROM pool_items WHERE id = ?");
  const ofProject = db.query<{ id: string }, [string]>("SELECT id FROM pool_items WHERE project_id = ?");

  const rows = (reader: PoolReader, query: string, projectId: string | undefined, approvedOnly: boolean) => {
    const words = match(query);
    const args = [reader.userId, reader.owner ? 1 : 0, projectId ?? null, approvedOnly ? 1 : 0] as const;
    if (words) return found.all(...args, words);
    return query.trim() ? [] : recent.all(...args);
  };

  return {
    list(reader, query, projectId) {
      return {
        items: rows(reader, query, projectId, false).map(toItem),
        ...(reader.owner
          ? {
              audit: audit.all().map((a) => ({
                seq: a.seq,
                itemId: a.item_id,
                actor: a.actor,
                action: a.action,
                at: a.at,
                ...(a.note ? { note: a.note } : {}),
              })),
            }
          : {}),
      };
    },
    search(userId, query, projectId) {
      return rows({ userId, owner: false }, query, projectId, true).map(toItem);
    },
    propose: db.transaction(
      (author: { userId: string; name: string }, memoryId: string, revision: number, projectId?: string) => {
        const now = new Date().toISOString();
        const raw = memory.get(memoryId, author.userId, revision, now);
        if (!raw)
          throw new RequestError("That memory changed, expired or is not yours; reload and try again.");
        if (projectId !== undefined && !member.get(projectId, author.userId))
          throw new RequestError("You can share only with project rooms you belong to.");
        const entry = MemoryEntry.parse(JSON.parse(raw.record));
        const id = crypto.randomUUID();
        const added = insert.run(
          id,
          projectId ?? null,
          author.userId,
          author.name,
          memoryId,
          revision,
          now,
          entry.title,
          entry.text,
          entry.source,
        );
        if (added.changes === 0)
          throw new RequestError("This revision of the memory is already in the pool.");
        log.run(id, author.userId, "proposed", now, projectId ? `project ${projectId}` : "team");
      },
    ),
    review: db.transaction((reviewer: string, itemId: string, approve: boolean, note?: string) => {
      const now = new Date().toISOString();
      if (!decide.run(approve ? "approved" : "rejected", reviewer, now, note || null, itemId).changes)
        throw new RequestError("Only a pending proposal can be reviewed.");
      log.run(itemId, reviewer, approve ? "approved" : "rejected", now, note || null);
    }),
    remove: db.transaction((actor: PoolReader, itemId: string) => {
      const item = get.get(itemId);
      if (!item || (!actor.owner && item.author !== actor.userId))
        throw new RequestError("Only its author or the owner can delete this item.");
      log.run(itemId, actor.userId, "deleted", new Date().toISOString(), null);
      drop.run(itemId);
    }),
    projectRemoved: db.transaction((actor: string, projectId: string) => {
      const now = new Date().toISOString();
      for (const { id } of ofProject.all(projectId)) log.run(id, actor, "deleted", now, "project removed");
    }),
  };
}
