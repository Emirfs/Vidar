/**
 * The run-event model: what every engine adapter emits and what the service stores and forwards.
 * One model for all engines (ADR 0003), so the UI never branches on the engine.
 */
import { z } from "zod";

export const EngineId = z.enum(["cockpit", "claude", "omp"]);
export type EngineId = z.infer<typeof EngineId>;

/**
 * starting: process spawning · working: the model or a tool is busy · waiting: an approval needs an answer ·
 * idle: the turn finished, the run takes a follow-up · done: closed by the user · failed / cancelled: ended early ·
 * interrupted: the service stopped while the run was live.
 */
export const RunStatus = z.enum([
  "starting",
  "working",
  "waiting",
  "idle",
  "done",
  "failed",
  "cancelled",
  "interrupted",
]);
export type RunStatus = z.infer<typeof RunStatus>;

/** Statuses after which the run accepts nothing more. */
export const FINAL_STATUSES: readonly RunStatus[] = ["done", "failed", "cancelled", "interrupted"];

export const RunEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("status"), status: RunStatus, detail: z.string().optional() }),
  /** A complete message. `user` messages are the prompts the user sent. */
  z.object({ kind: z.literal("message"), role: z.enum(["user", "assistant"]), text: z.string() }),
  z.object({ kind: z.literal("tool_call"), callId: z.string(), name: z.string(), input: z.unknown() }),
  /** `output` is truncated by the adapter to a few KiB. */
  z.object({ kind: z.literal("tool_result"), callId: z.string(), ok: z.boolean(), output: z.string() }),
  /** The run is blocked until the user answers this approval. */
  z.object({
    kind: z.literal("approval"),
    approvalId: z.string(),
    tool: z.string(),
    /** One line a person can judge, e.g. the shell command or the file path. */
    summary: z.string(),
    input: z.unknown(),
  }),
  z.object({
    kind: z.literal("approval_resolved"),
    approvalId: z.string(),
    allowed: z.boolean(),
  }),
  /** Token usage of one model call (or one turn when the engine only reports per turn). */
  z.object({
    kind: z.literal("usage"),
    model: z.string(),
    provider: z.string().optional(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative(),
    cacheWriteTokens: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative().optional(),
    /** True when the cost is an API-price estimate (subscription billing), not money spent. */
    costIsEstimate: z.boolean(),
  }),
  /** The engine switched model, e.g. omp's own provider fallback. */
  z.object({
    kind: z.literal("model"),
    model: z.string(),
    provider: z.string().optional(),
    reason: z.string().optional(),
  }),
  z.object({ kind: z.literal("error"), message: z.string() }),
]);
export type RunEvent = z.infer<typeof RunEvent>;

export const ApprovalDecision = z.object({ allow: z.boolean(), message: z.string().optional() });
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;
