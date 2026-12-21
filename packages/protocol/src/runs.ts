/**
 * The run-event model: what every engine adapter emits and what the service stores and forwards.
 * One model for all engines (ADR 0003), so the UI never branches on the engine.
 */
import { z } from "zod";
import { ARTIFACT_CHARS, ArtifactId, ArtifactType } from "./artifacts.ts";
import { AttachmentRef } from "./attachments.ts";

export const EngineId = z.enum(["vidar", "claude", "omp"]);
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

/** Estimated tokens per part of a model call's prompt (ADR 0028, M0a); only Vidar's own engine sends it. */
export const ContextBreakdown = z.object({
  system: z.number().int().nonnegative(),
  notes: z.number().int().nonnegative(),
  tools: z.number().int().nonnegative(),
  toolCount: z.number().int().nonnegative(),
  user: z.number().int().nonnegative(),
  assistant: z.number().int().nonnegative(),
  toolResults: z.number().int().nonnegative(),
  byTool: z.record(z.string(), z.number().int().nonnegative()),
});
export type ContextBreakdown = z.infer<typeof ContextBreakdown>;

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

/**
 * One step of the agent's plan (the Vidar engine's `todo` tool). The gates (ADR 0041) add what the step
 * touches, how it will be checked and what showed it works.
 */
export const TodoItem = z.object({
  text: z.string(),
  /**
   * dropped: the agent will not do the step now and says why. untried: built but not checked (no window,
   * no board, the installed app behind main), with the reason; closed, but never done.
   */
  status: z.enum(["pending", "in_progress", "done", "dropped", "untried"]),
  /** Where the step changes or shows up: desktop, phone, service, bot, device, text, docs or a free word. */
  surfaces: z.array(z.string().max(40)).max(10).optional(),
  /** How the step will be shown to work. */
  check: z.string().max(500).optional(),
  /** What showed it works, given with `done`. */
  proof: z.string().max(2_000).optional(),
  /** Why a step is untried or dropped. */
  reason: z.string().max(1_000).optional(),
});
export type TodoItem = z.infer<typeof TodoItem>;

/**
 * Several questions the agent asked at once (one `ask` call): `id` is shared, `index` is this one's place
 * from 0, `count` how many there are. The UI shows them together, one answer per question.
 */
export const QuestionSet = z.object({
  id: z.string(),
  index: z.number().int().nonnegative(),
  count: z.number().int().min(2),
});
export type QuestionSet = z.infer<typeof QuestionSet>;

/** A file one turn changed, as its checkpoint lists it; `path` is relative to the run's folder. */
export const CheckpointFile = z.object({
  path: z.string(),
  change: z.enum(["added", "modified", "deleted"]),
  /** Lines the turn added and removed in the file; absent for binary files and engines that don't count. */
  added: z.number().int().nonnegative().optional(),
  removed: z.number().int().nonnegative().optional(),
});
export type CheckpointFile = z.infer<typeof CheckpointFile>;

/** Set on events a helper agent (the Vidar engine's `task` tool) caused: the helper's name. */
const agent = z.string().optional();

/**
 * Why an agent that works on its own woke up. event: a board event · goal: the next step of its goal ·
 * interval: its periodic check · agent: another agent wrote · card: a board card was handed to it · phone:
 * the owner wrote to it from Telegram or WhatsApp · finding: a health rule found something · schedule: one
 * of its routines (the morning report) came due · github: one of its pull requests was merged or closed, or
 * something on GitHub it watches (a mention, a new pull request or issue) happened (ADR 0034).
 */
export const WakeTrigger = z.enum([
  "event",
  "goal",
  "interval",
  "agent",
  "card",
  "phone",
  "finding",
  "schedule",
  "github",
  /** The bot's last turn stopped on an error (a limit, a provider failure): it goes on where it stopped. */
  "retry",
  /** main moved (ADR 0042 §6): the tester looks at what changed and checks the fixes that landed. */
  "merge",
]);
export type WakeTrigger = z.infer<typeof WakeTrigger>;

/**
 * How Vidar's engine decided whether one shell command needed the owner (protocol 120). `verdict` is a plain
 * string so a later kind of decision does not break an older client; today it is one of `read` (every part
 * only reads: ran as a read), `risky` (asked in every approval mode), `unknown` (the approval mode decided),
 * `allow`, `ask` or `deny` (one of the owner's command rules, named in `rule`). `reason` is one line, in English.
 */
export const ShellPermission = z.object({
  verdict: z.string().max(40),
  reason: z.string().max(500),
  rule: z.string().max(500).optional(),
});
export type ShellPermission = z.infer<typeof ShellPermission>;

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
  /** A complete message. `user` messages are the prompts the user sent, with what they attached. */
  z.object({
    kind: z.literal("message"),
    role: z.enum(["user", "assistant"]),
    text: z.string(),
    attachments: z.array(AttachmentRef).optional(),
  }),
  /** `step`: the plan item (`todo`) that was in progress when the call started, if any. */
  z.object({
    kind: z.literal("tool_call"),
    callId: z.string(),
    name: z.string(),
    input: z.unknown(),
    step: z.string().optional(),
    agent,
  }),
  /**
   * `output` is truncated by the adapter to a few KiB. `ms`: how long the tool itself ran, without the wait
   * for an approval (Vidar's own engine, protocol 117); absent for a call that never ran. `permission`: how
   * Vidar's engine decided whether a shell command needed the owner (protocol 120). `cancelled`: the user
   * stopped this call while it ran (`run_tool_cancel`, `chat_tool_cancel`; protocol 122); `ok` is false.
   */
  z.object({
    kind: z.literal("tool_result"),
    callId: z.string(),
    ok: z.boolean(),
    output: z.string(),
    ms: z.number().int().nonnegative().optional(),
    permission: ShellPermission.optional(),
    cancelled: z.literal(true).optional(),
  }),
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
    breakdown: ContextBreakdown.optional(),
    /** A keep-warm refresh: it read the cached conversation again and wrote no answer (ADR 0028). */
    cacheWarm: z.boolean().optional(),
    /**
     * Step timing (Vidar's own engine, protocol 117): `ms` from sending the call to its whole answer,
     * `firstMs` to the first piece of it (thinking, text or a tool call) the provider streamed.
     */
    ms: z.number().int().nonnegative().optional(),
    firstMs: z.number().int().nonnegative().optional(),
  }),
  /** The engine switched model, e.g. omp's own provider fallback. */
  z.object({
    kind: z.literal("model"),
    model: z.string(),
    provider: z.string().optional(),
    reason: z.string().optional(),
    /** True when a limit moved the call to another account or to a fallback model; `reason` says which. */
    switched: z.boolean().optional(),
    /** The account that answered (Vidar's own engine); its plan windows are the ones the call spent. */
    accountId: z.string().optional(),
  }),
  z.object({ kind: z.literal("error"), message: z.string() }),
  /**
   * Something the agent made for the user to look at beside the conversation: a page, an image, a
   * document, a diagram or a file (Vidar's own engine, its `artifact` tool). A later event with the
   * same `artifactId` in the same conversation is its next version.
   */
  z.object({
    kind: z.literal("artifact"),
    artifactId: ArtifactId,
    title: z.string().min(1).max(200),
    type: ArtifactType,
    /** For `code`: the file's language (ts, py, …), for highlighting and the download's extension. */
    language: z.string().max(40).optional(),
    content: z.string().max(ARTIFACT_CHARS),
  }),
  /** The agent works on a design (ADR 0023): the CAD pane opens on it beside the conversation. */
  z.object({ kind: z.literal("design"), designId: z.string().min(1), name: z.string().max(200) }),
  /** The agent works on a web page (ADR 0026): the preview pane opens on `url` beside the conversation. */
  z.object({ kind: z.literal("preview"), url: z.string().min(1).max(4_000) }),
  /** The agent's whole plan after it changed. The latest one is the current plan. */
  z.object({ kind: z.literal("todo"), items: z.array(TodoItem) }),
  /**
   * The agent tried to end its turn with `open` steps of its plan; the loop reminded it and the turn goes on.
   * `attempt` of at most `max` reminders for this user message.
   */
  z.object({
    kind: z.literal("plan_reminder"),
    open: z.array(z.string()),
    attempt: z.number().int().positive(),
    max: z.number().int().positive(),
  }),
  /**
   * The completion review (ADR 0041 §5): before the turn ended, a model compared the plan with the owner's
   * messages. Each gap became an open step and the turn went on; none means nothing was missing. `error`:
   * the review could not run and the turn ended without it.
   */
  z.object({
    kind: z.literal("review"),
    gaps: z.array(
      z.object({
        /** missing: an ask no step covers; unproven: a step's proof does not show it; place: a place a broad ask names. */
        kind: z.enum(["missing", "unproven", "place"]),
        text: z.string(),
        /** The step it reopened (unproven), from 1. */
        step: z.number().int().positive().optional(),
      }),
    ),
    error: z.string().optional(),
  }),
  /** The plan as one owner message left it, step by step with proof or reason: the turn's report (ADR 0041 §4). */
  z.object({ kind: z.literal("plan_report"), items: z.array(TodoItem) }),
  /**
   * A turn in plan mode ended with this plan (ADR 0041 §3): nothing was changed, and the owner approves it
   * (`chat_plan_approve`, `run_plan_approve`) or asks for changes.
   */
  z.object({ kind: z.literal("plan_proposed"), items: z.array(TodoItem) }),
  /**
   * The run is blocked until the user answers: one of `options`, or own words when `allowText`. `set` is
   * there when the agent asked several questions at once: each is answered on its own.
   */
  z.object({
    kind: z.literal("question"),
    questionId: z.string(),
    question: z.string(),
    options: z.array(z.string()),
    allowText: z.boolean(),
    set: QuestionSet.optional(),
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
  /**
   * Older messages were replaced by a summary because the context window was filling up, or because the
   * user asked (`requested`); with `cleared` the user dropped them all, without a summary.
   */
  z.object({
    kind: z.literal("compacted"),
    /** How many messages the summary replaced (or, cleared, were dropped). */
    messages: z.number().int().nonnegative(),
    /** Input tokens of the call that triggered it; for a request, of the latest call (or an estimate). */
    tokens: z.number().int().nonnegative(),
    requested: z.boolean().optional(),
    cleared: z.boolean().optional(),
    /** Done while the conversation waited, just before its prompt cache expired (ADR 0028). */
    idle: z.boolean().optional(),
    agent,
  }),
  /**
   * What the model thought before one of its answers or tool calls, as the provider streamed it (some
   * models send a summary, some nothing). Stored once the call ends; `agent_stream` shows it live.
   * `ms`: how long the model call took, when the engine measures it.
   */
  z.object({ kind: z.literal("thinking"), text: z.string(), ms: z.number().nonnegative().optional(), agent }),
  /**
   * A device agent or a bot woke up on its own: why (`WakeTrigger`) and what it was told. Each one starts
   * an entry of its decision log.
   */
  z.object({
    kind: z.literal("wake"),
    trigger: WakeTrigger,
    text: z.string(),
  }),
  /**
   * One agent wrote to another (`agent_send`); stored in both conversations once it went (a message the loop
   * guard holds only once the owner lets it go on), `direction` from this one's side. `messageId` is its
   * row in the Conversations page (`TalkMessage.id`); an answer the sender waited for adds `:reply`.
   */
  z.object({
    kind: z.literal("agent_message"),
    messageId: z.string(),
    direction: z.enum(["out", "in"]),
    peer: z.object({ kind: z.enum(["chat", "run", "device", "bot"]), id: z.string(), title: z.string() }),
    text: z.string(),
    /** The sender waits for the answer (`agent_send` with `wait`). */
    wait: z.boolean().optional(),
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
  set: QuestionSet.optional(),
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
export const QueuedMessage = z.object({
  id: z.string(),
  text: z.string(),
  mode: QueueMode,
  attachments: z.array(AttachmentRef).optional(),
});
export type QueuedMessage = z.infer<typeof QueuedMessage>;

/** The longest line a tool's input gets on its row; the whole input is one click away. */
const INPUT_LINE_CHARS = 140;

/**
 * A tool's input in one readable line: its main argument when it has one (a command, a path, a query),
 * otherwise its fields as `key value` pairs, lists by their length, never raw JSON.
 */
export function toolInputLine(input: unknown): string {
  if (!input || typeof input !== "object") return input === undefined ? "" : String(input);
  const fields = input as Record<string, unknown>;
  for (const key of ["command", "file_path", "path", "pattern", "url", "query", "title", "topic", "name"]) {
    const value = fields[key];
    if (typeof value === "string") return value.slice(0, INPUT_LINE_CHARS);
  }
  const parts = Object.entries(fields).flatMap(([key, value]): string[] => {
    if (typeof value === "string") return [`${key} ${value.split("\n", 1)[0]?.slice(0, 48) ?? ""}`];
    if (typeof value === "number" || typeof value === "boolean") return [`${key} ${value}`];
    if (Array.isArray(value)) return [`${key} (${value.length})`];
    return [];
  });
  return parts.join(" · ").slice(0, INPUT_LINE_CHARS);
}
