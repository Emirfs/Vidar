/**
 * What the conversation list folds away, so it stays short: failed runs gather in one row at the bottom,
 * a schedule's runs under one row named after the schedule, and anything that has not moved for two weeks
 * under Older. Pure, so the folding is tested without React (`listFolds.test.ts`).
 */
import type { RunSummary } from "@vidar/protocol";
import type { Session } from "./ui.tsx";

/** How long a conversation stays among the others without moving before it goes under Older. */
export const OLDER_MS = 14 * 86_400_000;

/** A schedule's runs as one row, newest first; the newest one's state is the row's. */
export interface ScheduleFold {
  kind: "schedule";
  scheduleId: string;
  /** The schedule's name, or the newest run's title once the schedule is gone. */
  name: string;
  runs: RunSummary[];
}

export type ListEntry = Session | ScheduleFold;

export interface ListFolds {
  /** Newest first: conversations and one fold per schedule, at its newest run's place. */
  entries: ListEntry[];
  /** Entries that did not move for `OLDER_MS`, newest first. */
  older: ListEntry[];
  /** Failed runs, newest first: they can only be opened or cleared. */
  failed: RunSummary[];
}

/** The bar a row wears at its left edge: working, waiting on you, or failed. */
export const rowBar = ({ item }: Session): "work" | "wait" | "fail" | undefined =>
  item.status === "waiting" || item.pendingApprovals.length > 0 || item.pendingQuestions.length > 0
    ? "wait"
    : item.status === "working" || item.status === "starting"
      ? "work"
      : item.status === "failed"
        ? "fail"
        : undefined;

/** The session an entry shows: itself, or a schedule's newest run. */
export const lead = (entry: ListEntry): Session =>
  entry.kind === "schedule" ? { kind: "run", item: entry.runs[0] as RunSummary } : entry;

/**
 * Folds `sessions` (newest first) for the list. A failed run goes to `failed` even when a schedule drives it,
 * so a schedule that keeps failing shows once, among the failures to clear. A pinned chat and anything
 * waiting for the owner never count as older.
 */
export function foldList(
  sessions: readonly Session[],
  scheduleNames: ReadonlyMap<string, string>,
  now: number,
): ListFolds {
  const failed: RunSummary[] = [];
  const all: ListEntry[] = [];
  const folds = new Map<string, ScheduleFold>();
  for (const session of sessions) {
    if (session.kind === "run" && session.item.status === "failed") {
      failed.push(session.item);
      continue;
    }
    const scheduleId = session.kind === "run" ? session.item.scheduleId : undefined;
    if (session.kind === "chat" || scheduleId === undefined) {
      all.push(session);
      continue;
    }
    const fold = folds.get(scheduleId);
    if (fold) {
      fold.runs.push(session.item);
      continue;
    }
    const created: ScheduleFold = {
      kind: "schedule",
      scheduleId,
      name: scheduleNames.get(scheduleId) ?? session.item.title,
      runs: [session.item],
    };
    folds.set(scheduleId, created);
    all.push(created);
  }
  const cutoff = now - OLDER_MS;
  const entries: ListEntry[] = [];
  const older: ListEntry[] = [];
  for (const entry of all) {
    const { kind, item } = lead(entry);
    const waits =
      entry.kind === "schedule"
        ? entry.runs.some((run) => rowBar({ kind: "run", item: run }) === "wait")
        : rowBar(entry) === "wait";
    const pinned = kind === "chat" && item.pinned;
    if (!pinned && !waits && Date.parse(item.updatedAt) < cutoff) older.push(entry);
    else entries.push(entry);
  }
  return { entries, older, failed };
}
