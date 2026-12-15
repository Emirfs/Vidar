/**
 * The parts of agent conversations that need no running service (ADR 0021): the `agent_messages` table, the
 * loop guard, handles made from titles and the text a receiver reads. `AgentDirectory` (`agents.ts`) puts
 * them to work.
 */
import type { Database } from "bun:sqlite";
import {
  OWNER_HANDLE,
  RESERVED_HANDLES,
  TALK_PAIR_PER_MINUTE,
  TALK_WITHOUT_OWNER,
  type TalkEngine,
  type TalkHoldReason,
  type TalkMessage,
  type TalkMessageState,
} from "@vidar/protocol";

export const AGENT_MESSAGES_MIGRATION = `CREATE TABLE IF NOT EXISTS agent_messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     at TEXT NOT NULL,
     thread TEXT NOT NULL,
     kind TEXT NOT NULL,
     from_handle TEXT NOT NULL,
     from_agent TEXT,
     from_engine TEXT,
     to_handle TEXT NOT NULL,
     to_agent TEXT,
     to_engine TEXT,
     text TEXT NOT NULL,
     state TEXT NOT NULL,
     delivered_at TEXT,
     note TEXT
   );
   CREATE INDEX IF NOT EXISTS agent_messages_by_thread ON agent_messages (thread, id);
   CREATE INDEX IF NOT EXISTS agent_messages_open ON agent_messages (thread) WHERE state IN ('pending', 'held');`;

/** What a notice records, in its `note`: the guard held the thread (and why), the owner let it go on or dropped. */
export type NoticeCode = `held:${TalkHoldReason}` | "resumed" | "dropped";

/**
 * One row of `agent_messages`. The owner's side has no agent (`owner` as its handle); a notice is Vidar's own
 * line in a thread, its code in `note`.
 */
export interface AgentMessageRow {
  id: number;
  at: string;
  thread: string;
  kind: "message" | "notice";
  fromHandle: string;
  fromAgent?: string;
  fromEngine?: TalkEngine;
  toHandle: string;
  toAgent?: string;
  toEngine?: TalkEngine;
  text: string;
  state: TalkMessageState;
  deliveredAt?: string;
  note?: string;
}

interface Stored {
  id: number;
  at: string;
  thread: string;
  kind: string;
  from_handle: string;
  from_agent: string | null;
  from_engine: string | null;
  to_handle: string;
  to_agent: string | null;
  to_engine: string | null;
  text: string;
  state: string;
  delivered_at: string | null;
  note: string | null;
}

const toRow = (r: Stored): AgentMessageRow => ({
  id: r.id,
  at: r.at,
  thread: r.thread,
  kind: r.kind === "notice" ? "notice" : "message",
  fromHandle: r.from_handle,
  ...(r.from_agent ? { fromAgent: r.from_agent } : {}),
  ...(r.from_engine ? { fromEngine: r.from_engine as TalkEngine } : {}),
  toHandle: r.to_handle,
  ...(r.to_agent ? { toAgent: r.to_agent } : {}),
  ...(r.to_engine ? { toEngine: r.to_engine as TalkEngine } : {}),
  text: r.text,
  state: r.state as TalkMessageState,
  ...(r.delivered_at ? { deliveredAt: r.delivered_at } : {}),
  ...(r.note ? { note: r.note } : {}),
});

export interface AgentMessageStore {
  /** Stores a message or notice; returns its id. */
  add(row: Omit<AgentMessageRow, "id">): number;
  get(id: number): AgentMessageRow | undefined;
  /** Moves a message to `state` when it is in one of `from`; false when it was not. */
  move(
    id: number,
    from: readonly TalkMessageState[],
    state: TalkMessageState,
    change?: { deliveredAt?: string; note?: string | null },
  ): boolean;
  /** Times of the messages between the thread's two agents (not the owner's, not notices), newest first. */
  agentTimes(thread: string): number[];
  /** When the owner last acted in the thread (a message, letting it go on, dropping); 0 for never. */
  ownerSince(thread: string): number;
  /** The thread's held messages, oldest first. */
  held(thread: string): AgentMessageRow[];
  /** Why the thread was last held: the reason of its latest held notice. */
  heldReason(thread: string): TalkHoldReason | undefined;
  /** Threads by their latest row, newest first. */
  threads(limit: number): string[];
  /** The thread's latest rows, oldest first. */
  latest(thread: string, limit: number): AgentMessageRow[];
  /** Pending and held messages per thread. */
  open(): Map<string, { pending: number; held: number }>;
  /** Every pending message becomes dropped with `note`: what was on its way did not survive a restart. */
  dropPending(note: string): void;
}

export function agentMessageStore(db: Database): AgentMessageStore {
  const add = db.query(
    `INSERT INTO agent_messages (at, thread, kind, from_handle, from_agent, from_engine, to_handle, to_agent,
       to_engine, text, state, delivered_at, note)
     VALUES ($at, $thread, $kind, $fromHandle, $fromAgent, $fromEngine, $toHandle, $toAgent, $toEngine, $text,
       $state, $deliveredAt, $note)`,
  );
  const get = db.query<Stored, [number]>("SELECT * FROM agent_messages WHERE id = ?");
  const times = db.query<{ at: string }, [string]>(
    `SELECT at FROM agent_messages WHERE thread = ? AND kind = 'message' AND from_agent IS NOT NULL
       AND to_agent IS NOT NULL ORDER BY id DESC LIMIT 200`,
  );
  const owner = db.query<{ at: string }, [string, string]>(
    "SELECT at FROM agent_messages WHERE thread = ? AND from_handle = ? AND from_agent IS NULL ORDER BY id DESC LIMIT 1",
  );
  const held = db.query<Stored, [string]>(
    "SELECT * FROM agent_messages WHERE thread = ? AND state = 'held' ORDER BY id",
  );
  const reason = db.query<{ note: string | null }, [string]>(
    `SELECT note FROM agent_messages WHERE thread = ? AND kind = 'notice' AND note LIKE 'held:%'
     ORDER BY id DESC LIMIT 1`,
  );
  const threads = db.query<{ thread: string }, [number]>(
    "SELECT thread, MAX(id) AS last FROM agent_messages GROUP BY thread ORDER BY last DESC LIMIT ?",
  );
  const latest = db.query<Stored, [string, number]>(
    "SELECT * FROM (SELECT * FROM agent_messages WHERE thread = ? ORDER BY id DESC LIMIT ?) ORDER BY id",
  );
  const open = db.query<{ thread: string; pending: number; held: number }, []>(
    `SELECT thread, SUM(state = 'pending') AS pending, SUM(state = 'held') AS held FROM agent_messages
     WHERE state IN ('pending', 'held') GROUP BY thread`,
  );
  const dropPending = db.query(
    "UPDATE agent_messages SET state = 'dropped', note = ? WHERE state = 'pending'",
  );
  return {
    add(row) {
      return Number(
        add.run({
          $at: row.at,
          $thread: row.thread,
          $kind: row.kind,
          $fromHandle: row.fromHandle,
          $fromAgent: row.fromAgent ?? null,
          $fromEngine: row.fromEngine ?? null,
          $toHandle: row.toHandle,
          $toAgent: row.toAgent ?? null,
          $toEngine: row.toEngine ?? null,
          $text: row.text,
          $state: row.state,
          $deliveredAt: row.deliveredAt ?? null,
          $note: row.note ?? null,
        }).lastInsertRowid,
      );
    },
    get(id) {
      const row = get.get(id);
      return row ? toRow(row) : undefined;
    },
    move(id, from, state, change = {}) {
      const sets = ["state = ?"];
      const values: (string | number | null)[] = [state];
      if (change.deliveredAt !== undefined) {
        sets.push("delivered_at = ?");
        values.push(change.deliveredAt);
      }
      if (change.note !== undefined) {
        sets.push("note = ?");
        values.push(change.note);
      }
      const marks = from.map(() => "?").join(", ");
      return (
        db
          .query(`UPDATE agent_messages SET ${sets.join(", ")} WHERE id = ? AND state IN (${marks})`)
          .run(...values, id, ...from).changes > 0
      );
    },
    agentTimes: (thread) => times.all(thread).map((r) => Date.parse(r.at)),
    ownerSince(thread) {
      const last = owner.get(thread, OWNER_HANDLE);
      return last ? Date.parse(last.at) : 0;
    },
    held: (thread) => held.all(thread).map(toRow),
    heldReason(thread) {
      const note = reason.get(thread)?.note;
      return note === "held:rate" ? "rate" : note === "held:quiet" ? "quiet" : undefined;
    },
    threads: (limit) => threads.all(limit).map((r) => r.thread),
    latest: (thread, limit) => latest.all(thread, limit).map(toRow),
    open: () => new Map(open.all().map((r) => [r.thread, { pending: r.pending, held: r.held }])),
    dropPending(note) {
      dropPending.run(note);
    },
  };
}

/** A row as the Conversations page shows it. */
export function talkMessage(row: AgentMessageRow): TalkMessage {
  const code = row.kind === "notice" ? row.note : undefined;
  const notice =
    code === "resumed" || code === "dropped" ? code : code?.startsWith("held:") ? "held" : undefined;
  const reason = code?.startsWith("held:")
    ? (code.slice(5) as TalkHoldReason)
    : row.state !== "held"
      ? undefined
      : row.note === RATE_NOTE
        ? "rate"
        : row.note === QUIET_NOTE
          ? "quiet"
          : undefined;
  return {
    id: row.id,
    at: row.at,
    thread: row.thread,
    kind: row.kind,
    ...(notice ? { notice } : {}),
    ...(reason ? { reason } : {}),
    from: row.fromHandle,
    ...(row.fromEngine ? { fromEngine: row.fromEngine } : {}),
    to: row.toHandle,
    ...(row.toEngine ? { toEngine: row.toEngine } : {}),
    text: row.text,
    state: row.state,
    ...(row.deliveredAt ? { deliveredAt: row.deliveredAt } : {}),
    ...(row.note && row.kind === "message" ? { note: row.note } : {}),
  };
}

/** What the loop guard says of one more message in a thread. */
export type GuardResult = { ok: true } | { ok: false; reason: TalkHoldReason; note: string };

export const RATE_NOTE = `More than ${TALK_PAIR_PER_MINUTE} messages in a minute between these two agents.`;
export const QUIET_NOTE = `${TALK_WITHOUT_OWNER} messages back and forth without the owner.`;

/**
 * The loop guard, on the times (ms) of the thread's messages between its two agents so far. `since` is when
 * the owner last stepped in (wrote in the thread, or let it go on): only later messages count.
 */
export function guard(times: readonly number[], now: number, since: number): GuardResult {
  const counted = times.filter((at) => at > since);
  if (counted.filter((at) => at > now - 60_000).length >= TALK_PAIR_PER_MINUTE)
    return { ok: false, reason: "rate", note: RATE_NOTE };
  if (counted.length >= TALK_WITHOUT_OWNER) return { ok: false, reason: "quiet", note: QUIET_NOTE };
  return { ok: true };
}

/** How the receiver's text names an agent's engine. */
export const ENGINE_NAME: Record<TalkEngine, string> = {
  vidar: "Vidar",
  claude: "Claude Code",
  omp: "omp",
  bot: "bot",
};

/**
 * The text a receiver reads. An agent's message says who wrote, on which engine, and how to answer: a
 * receiver that can write back (not a Claude Code or omp run) is told to reply with `agent_send`; when the
 * sender waits, the answer in its reply is enough. The owner's says what it is about.
 */
export function formatForReceiver(
  message: { from: string; fromEngine?: TalkEngine; text: string; about?: string },
  receiver: { answers: boolean; wait?: boolean },
): string {
  if (message.fromEngine === undefined)
    return `[vidar] The owner says${message.about ? ` (about your conversation with @${message.about})` : ""}: ${message.text}`;
  const head = `[vidar] @${message.from} (${ENGINE_NAME[message.fromEngine]}) says: ${message.text}`;
  if (receiver.wait) return `${head} (it waits for your answer: give it in your reply)`;
  return receiver.answers ? `${head} (reply: agent_send to="${message.from}")` : head;
}

/** A handle from a name: lowercase letters, digits and dashes ("Fix the login" → `fix-the-login`). */
export function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/ı/g, "i")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
}

/** The base of a chat's or run's handle: its title, else what it is. */
export const handleBase = (title: string, kind: string): string => slug(title) || kind;

/** The first of base, base-2, base-3 … nobody has; a reserved one becomes `<base>-agent`. */
export function freeHandle(base: string, taken: ReadonlySet<string>): string {
  const name = RESERVED_HANDLES.includes(base) ? `${base}-agent` : base;
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name}-${n}`)) return `${name}-${n}`;
}
