/**
 * Chats: conversations with Vidar's agent through Vidar's accounts. A chat works in a folder (home
 * unless the user picks another) with the same tools, approvals, questions, plan and checkpoints as a
 * run of the `vidar` engine; unlike a run it never ends and can be continued, with any model, at any time.
 */
import { z } from "zod";
import { AttachmentRef } from "./attachments.ts";
import { BotTurn } from "./bots.ts";
import { HelperView } from "./conveniences.ts";
import { ChatImported } from "./imports.ts";
import { ContextBreakdown, PendingApproval, PendingQuestion, QueuedMessage, RunEvent } from "./runs.ts";

/**
 * working: the agent is answering · waiting: an approval or a question needs the user · idle: the chat
 * takes the next message.
 */
export const ChatStatus = z.enum(["idle", "working", "waiting"]);
export type ChatStatus = z.infer<typeof ChatStatus>;

export const ThinkingEffort = z.enum(["low", "medium", "high"]);
export type ThinkingEffort = z.infer<typeof ThinkingEffort>;

/**
 * The thinking a message asks for: a level, or `auto`, which picks low, medium or high for each message from
 * the message itself (ADR 0065). Apart from `ThinkingEffort` because only requests carry it: the levels a
 * model lists, and a profile's level, stay levels.
 */
export const ThinkingChoice = z.enum([...ThinkingEffort.options, "auto"]);
export type ThinkingChoice = z.infer<typeof ThinkingChoice>;

/**
 * omp's `tools.approvalMode` values, with the same meaning (see `needsApproval` in the harness), and `plan`
 * (ADR 0041 §3): the agent only reads, plans and asks, and nothing changes until the owner approves its plan.
 */
export const ApprovalMode = z.enum(["plan", "always-ask", "write", "yolo"]);
export type ApprovalMode = z.infer<typeof ApprovalMode>;

/** The modes a plan can be approved into: any but plan itself. */
export const BuildMode = z.enum(["always-ask", "write", "yolo"]);
export type BuildMode = z.infer<typeof BuildMode>;

/**
 * Applies to one submitted turn, never to gateway, voice or scheduled follow-ups. Without `thinking` the
 * message is worked at a level picked from it, as with `auto`.
 */
export const ChatControls = z.object({
  approvals: ApprovalMode,
  thinking: ThinkingChoice.optional(),
  /** An agent profile by name, looked up in the chat's folder (`AgentProfileView`). */
  profile: z.string().min(1).max(80).optional(),
});
export type ChatControls = z.infer<typeof ChatControls>;

/** How many of a turn's last tool calls `LiveTurn.steps` keeps. */
export const TURN_STEPS = 3;
/** The longest `LastAnswer.text`. */
export const LAST_ANSWER_CHARS = 140;

/** One tool call of the agent in its turn: its input in one line, and how it ended once it did. */
export const TurnStep = z.object({
  name: z.string(),
  /** The call's input in one readable line (`toolInputLine`). */
  input: z.string(),
  at: z.iso.datetime(),
  /** Omitted while the call runs. */
  ok: z.boolean().optional(),
  /** How long it took; omitted while it runs. */
  ms: z.number().int().nonnegative().optional(),
});
export type TurnStep = z.infer<typeof TurnStep>;

/**
 * The turn a chat's or run's agent works on now, as Home shows it on its card: what it does, how far its
 * plan is, and its last tool calls (`TURN_STEPS`, the oldest first). Gone once the turn ends.
 */
export const LiveTurn = BotTurn.omit({ trigger: true }).extend({ steps: z.array(TurnStep) });
export type LiveTurn = z.infer<typeof LiveTurn>;

/** The agent's last answer, its start in one line (`LAST_ANSWER_CHARS`), for a finished card on Home. */
export const LastAnswer = z.object({ text: z.string(), at: z.iso.datetime() });
export type LastAnswer = z.infer<typeof LastAnswer>;

export const ChatSummary = z.object({
  id: z.string(),
  /** First line of the first message until the user renames it. */
  title: z.string(),
  /** `provider/modelId` the next message goes to. */
  model: z.string(),
  /** A specific account, or omitted for the provider's rotation. */
  accountId: z.string().optional(),
  /** The folder the chat's agent works in (canonical path). */
  cwd: z.string(),
  /** What the chat is about, a sidebar heading inside its folder: named by its agent or set by the user. */
  topic: z.string().optional(),
  /** Kept on top of the sidebar's list, under Pinned (`chat_pin`); omitted: not pinned. */
  pinned: z.literal(true).optional(),
  /** The user whose chat it is; nobody else sees it, except the owner. */
  ownerUserId: z.string(),
  /** Its answers are sent to the paired gateways (`chat_forward`); approvals and questions go either way. */
  forward: z.boolean(),
  status: ChatStatus,
  createdAt: z.iso.datetime(),
  /** Time of the last message; the chat list is ordered by it. */
  updatedAt: z.iso.datetime(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  costIsEstimate: z.boolean(),
  /** Part of `inputTokens` read back from the provider's prompt cache, billed at a fraction (ADR 0028). */
  cacheReadTokens: z.number().int().nonnegative().optional(),
  /** Minutes its prompt cache is kept warm after each turn (`chat_keep_warm`); omitted or 0: off. */
  keepWarmMinutes: z.number().int().nonnegative().optional(),
  /**
   * The account that answered the agent's latest model call, also under rotation: the one whose 5-hour and
   * weekly windows the chat spends. Omitted until one since start.
   */
  answeredBy: z.string().optional(),
  /** Prompt tokens of the agent's latest model call: how full its context is. Omitted until one since start. */
  contextTokens: z.number().int().nonnegative().optional(),
  /** Where the latest call's prompt tokens went (ADR 0028); omitted like `contextTokens`. */
  contextBreakdown: ContextBreakdown.optional(),
  /** The chat this one's agent handed its work over to when its context was full (ADR 0028). */
  continuedIn: z.string().optional(),
  /** The chat whose agent handed its work over to this one. */
  continuedFrom: z.string().optional(),
  /**
   * The chat this one was forked from (`chat_fork`, protocol 119) and the seq of the message it was forked at:
   * this chat starts with that chat's messages up to there.
   */
  forkedFrom: z.object({ chatId: z.string(), seq: z.number().int().nonnegative() }).optional(),
  pendingApprovals: z.array(PendingApproval),
  pendingQuestions: z.array(PendingQuestion),
  /**
   * Checkpoints whose files `chat_undo` can still put back. The agent keeps them in memory, so those of
   * an earlier service start (or of a folder the chat left) cannot be undone.
   */
  undoable: z.array(z.string()),
  /** Helper agents of the current turn and those that just finished. */
  helpers: z.array(HelperView),
  /** Messages sent while the agent worked that have not reached it yet, oldest first. */
  queued: z.array(QueuedMessage),
  /** Brought in from another app (ADR 0025); it goes on in Vidar like any chat. */
  imported: ChatImported.optional(),
  /** The turn in progress; omitted at rest. */
  turn: LiveTurn.optional(),
  /** Omitted until the agent answered with text. */
  lastAnswer: LastAnswer.optional(),
});
export type ChatSummary = z.infer<typeof ChatSummary>;

/**
 * user / assistant: the conversation · event: what the agent did (tool calls and results, approvals,
 * questions, plan, checkpoints, compaction), shown as cards · error: a failed turn · note: what happened
 * around an answer (stopped).
 */
export const ChatRole = z.enum(["user", "assistant", "event", "error", "note"]);
export type ChatRole = z.infer<typeof ChatRole>;

export const ChatMessage = z.object({
  seq: z.number().int(),
  at: z.iso.datetime(),
  role: ChatRole,
  /** Empty for events, and for an assistant message that only called tools. */
  text: z.string(),
  /** assistant only: the model that wrote it, as `provider/modelId`. */
  model: z.string().optional(),
  /** user only: what the user attached (images, text files), by name; the model got their content. */
  attachments: z.array(AttachmentRef).optional(),
  /** event only: the run event, with the same meaning as in a run's timeline. */
  event: RunEvent.optional(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;
