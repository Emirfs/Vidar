/**
 * The run-event model: what every engine adapter emits and what the service stores and forwards.
 * One model for all engines (ADR 0003), so the UI never branches on the engine.
 */
import { z } from "zod";

export const EngineId = z.enum(["cockpit", "claude", "omp"]);
export type EngineId = z.infer<typeof EngineId>;

/** An engine as a machine offers it: installed and usable (`ok`), or why not. */
export const EngineInfo = z.object({
  id: EngineId,
  label: z.string(),
  ok: z.boolean(),
  reason: z.string().optional(),
  version: z.string().optional(),
});
export type EngineInfo = z.infer<typeof EngineInfo>;

/**
 * A run never ends (ADR 0018): every status but the busy ones takes the next message, which resumes the
 * run's engine if it was released.
 *
 * Busy, a turn is in progress: starting (the engine is loading) · working (the model or a tool is busy) ·
 * waiting (an approval or a question needs an answer).
 * At rest: idle (the turn finished) · cancelled (the user stopped the turn) · failed (the turn failed) ·
 * interrupted (the turn or the engine was cut off: the service stopped, a worker went offline) · done
 * (only in runs from before ADR 0018, which the user could finish; read like idle).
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

/** Statuses during a turn: the run takes no new message until it is at rest again. */
export const BUSY_STATUSES: readonly RunStatus[] = ["starting", "working", "waiting"];

export const isBusy = (status: RunStatus): boolean => BUSY_STATUSES.includes(status);

/** One step of the agent's plan (the cockpit engine's `todo` tool). */
export const TodoItem = z.object({
  text: z.string(),
  status: z.enum(["pending", "in_progress", "done"]),
});
export type TodoItem = z.infer<typeof TodoItem>;

/** A file one turn changed, as its checkpoint lists it; `path` is relative to the run's folder. */
export const CheckpointFile = z.object({
  path: z.string(),
  change: z.enum(["added", "modified", "deleted"]),
});
export type CheckpointFile = z.infer<typeof CheckpointFile>;

/** Set on events a helper agent (the cockpit engine's `task` tool) caused: the helper's name. */
const agent = z.string().optional();

export const RunEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("status"), status: RunStatus, detail: z.string().optional() }),
  z.object({
    kind: z.literal("helper_batch"),
    batchId: z.string(),
    assignments: z.array(z.object({ name: z.string(), dependsOn: z.array(z.string()) })),
  }),
  z.object({
    kind: z.literal("helper_state"),
    batchId: z.string(),
    name: z.string(),
    state: z.enum(["working", "done", "failed", "blocked"]),
  }),
  /** A complete message. `user` messages are the prompts the user sent. */
  z.object({ kind: z.literal("message"), role: z.enum(["user", "assistant"]), text: z.string() }),
  /** `step`: the plan item (`todo`) that was in progress when the call started, if any. */
  z.object({
    kind: z.literal("tool_call"),
    callId: z.string(),
    name: z.string(),
    input: z.unknown(),
    step: z.string().optional(),
    agent,
  }),
  /** `output` is truncated by the adapter to a few KiB. */
  z.object({ kind: z.literal("tool_result"), callId: z.string(), ok: z.boolean(), output: z.string() }),
  /**
   * The advisor model's finding about the agent's next step. A `blocker` on a pending call (`callId`) makes
   * that call wait for the user's approval whatever the approval mode.
   */
  z.object({
    kind: z.literal("advice"),
    level: z.enum(["nit", "concern", "blocker"]),
    text: z.string(),
    callId: z.string().optional(),
    agent,
  }),
  /** The run is blocked until the user answers this approval. */
  z.object({
    kind: z.literal("approval"),
    approvalId: z.string(),
    tool: z.string(),
    /** One line a person can judge, e.g. the shell command or the file path. */
    summary: z.string(),
    input: z.unknown(),
    agent,
  }),
  z.object({
    kind: z.literal("approval_resolved"),
    approvalId: z.string(),
    allowed: z.boolean(),
  }),
  /** Token usage of one model call (or one turn when the engine only reports per turn). */
  z.object({
    kind: z.literal("usage"),
    helper: z.object({ batchId: z.string(), name: z.string() }).optional(),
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
    /** True when a limit moved the call to another account or to a fallback model; `reason` says which. */
    switched: z.boolean().optional(),
  }),
  z.object({ kind: z.literal("error"), message: z.string() }),
  /** The agent's whole plan after it changed. The latest one is the current plan. */
  z.object({ kind: z.literal("todo"), items: z.array(TodoItem) }),
  /** The run is blocked until the user answers: one of `options`, or own words when `allowText`. */
  z.object({
    kind: z.literal("question"),
    questionId: z.string(),
    question: z.string(),
    options: z.array(z.string()),
    allowText: z.boolean(),
  }),
  /** `answer` is absent when the run stopped before the user answered. */
  z.object({ kind: z.literal("question_answered"), questionId: z.string(), answer: z.string().optional() }),
  /** A turn changed files; `run_undo` with this id puts them back as they were before the turn. */
  z.object({
    kind: z.literal("checkpoint"),
    checkpointId: z.string(),
    /** 1 for the run's first prompt, then one more per follow-up. */
    turn: z.number().int().positive(),
    files: z.array(CheckpointFile),
  }),
  z.object({ kind: z.literal("checkpoint_undone"), checkpointId: z.string() }),
  /** Older messages were replaced by a summary because the context window was filling up. */
  z.object({
    kind: z.literal("compacted"),
    /** How many messages the summary replaced. */
    messages: z.number().int().nonnegative(),
    /** Input tokens of the call that triggered it. */
    tokens: z.number().int().nonnegative(),
    agent,
  }),
]);
export type RunEvent = z.infer<typeof RunEvent>;

export const ApprovalDecision = z.object({ allow: z.boolean(), message: z.string().optional() });
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;

/** An approval that waits for the user, as summaries list it (runs and chats). */
export const PendingApproval = z.object({ approvalId: z.string(), tool: z.string(), summary: z.string() });
export type PendingApproval = z.infer<typeof PendingApproval>;

/** A question that waits for the user, as summaries list it (runs and chats). */
export const PendingQuestion = z.object({
  questionId: z.string(),
  question: z.string(),
  options: z.array(z.string()),
  allowText: z.boolean(),
});
export type PendingQuestion = z.infer<typeof PendingQuestion>;

/**
 * How a message sent while the agent works waits (runs and chats): `steer` reaches the agent once the tool
 * call that is running finishes (the rest of that step's calls are skipped) and the turn goes on with it;
 * `follow_up` starts a new turn after the current one ends.
 */
export const QueueMode = z.enum(["steer", "follow_up"]);
export type QueueMode = z.infer<typeof QueueMode>;

/** A message waiting for the agent, as summaries list it; `run_unqueue`/`chat_unqueue` drop it by its `id`. */
export const QueuedMessage = z.object({ id: z.string(), text: z.string(), mode: QueueMode });
export type QueuedMessage = z.infer<typeof QueuedMessage>;
