/**
 * Starting over (ADR 0049): the owner turns everything his conversations still hold into memory cards, then
 * clears the chats and the bots he does not keep, after a backup of the database. Owner only.
 */
import { z } from "zod";

/** What distilling everything may spend unless the owner says otherwise (USD). */
export const FRESH_START_CAP_USD = 30;

const count = z.number().int().nonnegative();

/** What the owner's conversations hold, and how much of it is not in memory yet. */
export const FreshStartCounts = z.object({
  /** The owner's chats, the Claude Code session copies kept out of the list included. */
  chats: count,
  /** Of those, Claude Code session copies. */
  sessions: count,
  /** Chats (sessions included) with something said since their last distillation. */
  notInMemory: count,
  /** The owner's runs with something not distilled yet. */
  runs: count,
  /** Bot lessons not turned into memory cards yet. */
  lessons: count,
});
export type FreshStartCounts = z.infer<typeof FreshStartCounts>;

/** Where distilling everything stands, sent as `fresh_start` while it runs and once it ends. */
export const FreshStartProgress = z.object({
  state: z.enum(["running", "finished", "stopped", "capped", "failed"]),
  /** Sources (chats, sessions, runs) gone through, of `total`. */
  done: count,
  total: count,
  spentUsd: z.number().nonnegative(),
  capUsd: z.number().positive(),
  /** Cards written so far, bot lessons included. */
  cards: count,
  /** Of the sources gone through, those the model gave no readable answer for: still not in memory. */
  skipped: count,
  /** The source being read now. */
  title: z.string().optional(),
  /** Why it failed. */
  error: z.string().optional(),
});
export type FreshStartProgress = z.infer<typeof FreshStartProgress>;

/** Distilling everything moved on; to the owner's windows. */
export const FreshStartMessage = z.object({ type: z.literal("fresh_start"), progress: FreshStartProgress });

/** What clearing removes and keeps (`dryRun`), or what it did. */
export const FreshStartClearReport = z.object({
  chatsDeleted: count,
  /** Of the deleted chats, Claude Code session copies: a later read of Claude Code does not bring them back. */
  sessionsDeleted: count,
  chatsKept: count,
  /** Of the kept chats, those kept only because they are pinned. */
  pinnedKept: count,
  /** Names of the bots removed and kept. */
  botsDeleted: z.array(z.string()),
  botsKept: z.array(z.string()),
  /** The database copy taken first; absent on a dry run. */
  backupPath: z.string().optional(),
});
export type FreshStartClearReport = z.infer<typeof FreshStartClearReport>;

export const FRESH_START_REQUESTS = {
  /** Answered with `freshStartCounts` and, once one ran, the latest `freshStart` progress. */
  fresh_start_counts: {},
  /**
   * Distils every chat (bots' and boxes' included), every Claude Code session copy and every run with
   * something new, one by one, until done or `capUsd` is spent; bot lessons become cards first. Answered
   * at once; progress comes as `fresh_start`.
   */
  fresh_start_distill: { capUsd: z.number().positive().max(1_000) },
  /** Stops distilling everything after the call in flight. */
  fresh_start_stop: {},
  /**
   * Backs the database up, then deletes every chat of the owner but those of the kept bots, of boxes, of
   * the gateways and the pinned ones, and removes every bot not kept (a box's bot stays with its box). With
   * `dryRun` only counts. Answered with `freshStartClear`.
   */
  fresh_start_clear: { keepBotIds: z.array(z.string().min(1)).max(500), dryRun: z.boolean() },
};
