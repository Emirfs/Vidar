/**
 * The retro (ADR 0050): friction the owner ran into while using Vidar, gathered from their own conversations
 * when they are distilled, grouped about once a week into retro findings. The owner decides each one: a
 * memory finding's fix is a card every session reads; a code finding's fix is a run of Vidar's agent that opens
 * a pull request, which Vidar merges as its GitHub App once CI is green.
 */
import { z } from "zod";
import { request } from "./request.ts";
import { FindingState } from "./tester.ts";

/** What the friction was about: the agent's behaviour, its tools, an engine, the app, speed, cost, other. */
export const RetroArea = z.enum(["behavior", "tools", "engine", "ui", "speed", "cost", "other"]);
export type RetroArea = z.infer<typeof RetroArea>;

/**
 * Where a retro finding's fix goes: `memory`, a pinned preference card every session reads (no release);
 * `code`, a change to Vidar's own repository (a pull request, then a release).
 */
export const RetroLayer = z.enum(["memory", "code"]);
export type RetroLayer = z.infer<typeof RetroLayer>;

/** One signal behind a finding: the conversation, when, and the owner's own words there. */
export const RetroEvidence = z.object({
  /** `chat:<id>`, `run:<id>` or `claude-code:<session>`. */
  ref: z.string(),
  at: z.iso.datetime(),
  quote: z.string(),
});
export type RetroEvidence = z.infer<typeof RetroEvidence>;

/**
 * A problem the retro found in how Vidar worked for the owner. Its life is a tester finding's (`FindingState`):
 * open → approved → fixing (code only: its run and pull request) → fixed (the card written, or the pull
 * request merged) → verified (no new signal for two weeks after the fix went live); rejected: not a problem.
 */
export const RetroFindingView = z.object({
  id: z.string(),
  title: z.string(),
  /** What went wrong, in the owner's terms. */
  what: z.string(),
  /** What the owner wanted instead. */
  expected: z.string(),
  area: RetroArea,
  layer: RetroLayer,
  /** memory: the card's text as it will be written; code: what to change, in a few sentences. */
  suggestion: z.string(),
  /** The newest signals behind it, newest first (a few). */
  evidence: z.array(RetroEvidence),
  state: FindingState,
  /** How many signals showed it. */
  count: z.number().int().positive(),
  firstSeen: z.iso.datetime(),
  lastSeen: z.iso.datetime(),
  /** Its board card. */
  taskId: z.string().optional(),
  /** Code: the run making the fix, its branch and its pull request's number. */
  runId: z.string().optional(),
  branch: z.string().optional(),
  pr: z.number().int().positive().optional(),
  /** Memory: the card written for it. */
  memoryId: z.string().optional(),
  /** Since when the fix is in what the owner runs; new signals before it do not reopen the finding. */
  liveAt: z.iso.datetime().optional(),
  /** The owner's or the service's last word on it. */
  note: z.string().optional(),
});
export type RetroFindingView = z.infer<typeof RetroFindingView>;

/** The retro as the owner's app shows it. */
export const RetroView = z.object({
  /** Signals waiting for the next retro. */
  pending: z.number().int().nonnegative(),
  /** A retro is running now. */
  running: z.boolean(),
  /** The last retro: when, how many signals it read, how many findings it opened and how many it counted again. */
  last: z
    .object({
      at: z.iso.datetime(),
      signals: z.number().int().nonnegative(),
      opened: z.number().int().nonnegative(),
      again: z.number().int().nonnegative(),
      costUsd: z.number().nonnegative(),
    })
    .optional(),
  /** Why the last retro failed, when it did. */
  error: z.string().optional(),
});
export type RetroView = z.infer<typeof RetroView>;

/**
 * The owner's decision on a retro finding (owner only). `approve`: a memory finding's card is written at once;
 * a code finding's fix starts (a run of Vidar's agent in a worktree of Vidar's repository, on a branch of its
 * own; the ack's `createdId` is the run). `reject`: not a problem; the retro counts later signals of it
 * without opening it again. `fixed`: fixed outside the retro; it is live from now.
 */
export const RetroFindingDecide = request("retro_finding_decide", {
  findingId: z.string(),
  decision: z.enum(["approve", "reject", "fixed"]),
  note: z.string().trim().max(2_000).optional(),
});

/** Owner only: runs the retro now over the waiting signals, instead of at its weekly turn. */
export const RetroRun = request("retro_run", {});
