import { existsSync } from "node:fs";
import type {
  CompactOutcome,
  Engine,
  Queueing,
  RunHandle,
  RunResume,
  RunSink,
  RunStart,
} from "@vidar/engines";
import {
  type Account,
  type AssistantMessage,
  type AssistantMessageEvent,
  type Context,
  estimateContextTokens,
  estimateMessageTokens,
  isContextOverflow,
  type Llm,
  type Message,
  type ModelCall,
  type ModelInfo,
  type ThinkingEffort,
  type ToolCall,
  type ToolResultMessage,
  type UserMessage,
} from "@vidar/llm";
import type { ApprovalDecision, Attachment, RunEvent, RunStatus, TodoItem } from "@vidar/protocol";
import { advise } from "./advisor.ts";
import { AGENT_RULES, type AgentAccess, agentTools } from "./agents.ts";
import {
  budgetedOutput,
  type ContextArchive,
  contextGetTool,
  memoryArchive,
  missingTerms,
  pruneStaleResults,
  pruneToolResults,
  unsupportedTerms,
  userWords,
} from "./archive.ts";
import { artifactTool } from "./artifacts.ts";
import { BOT_RULES, type BotAccess, botTools } from "./bots.ts";
import { contextBreakdown } from "./breakdown.ts";
import { CAD_RULES, type CadAccess, cadTools } from "./cad.ts";
import { Checkpoints } from "./checkpoints.ts";
import { CODE_TOOL, codeTool } from "./code-mode.ts";
import {
  compactedMessages,
  compactionCut,
  compactThreshold,
  DEFAULT_CONTEXT_WINDOW,
  estimateConversationTokens,
  IDLE_COMPACT_TOKENS,
  keepTokens,
  PREPARE_AT,
  prefixSummaryRequest,
  promptTokens,
  REMOTE_SUMMARY_INSTRUCTIONS,
  SUMMARY_REVIEW_REQUEST,
  SUMMARY_SYSTEM_PROMPT,
  type Summary,
  summaryRequest,
  summaryText,
  transcript,
} from "./compaction.ts";
import { CONSULT_TOOLS, PEER_RULES, type PeerAccess, peerTools } from "./consult.ts";
import { findRules, findSkills, type Skill, skillRoots, skillTool } from "./context.ts";
import {
  type ChatHistoryItem,
  closeOpenToolCalls,
  directoryFrom,
  notesFrom,
  plainAssistant,
  toldFrom,
  toModelMessages,
  withoutReminders,
} from "./conversation.ts";
import { type Context as ShadowContext, ShadowDecisions } from "./decisions.ts";
import { DEVICE_RULES, type DeviceAccess, deviceTools } from "./devices.ts";
import { cdTool } from "./directory.ts";
import { conversationEffort, effortInForce, messageEffort, restartEffort } from "./effort.ts";
import { FIELD_RULES, type FieldAccess, fieldTools } from "./field.ts";
import { changeTargets, DEFAULT_GATES, type GateSettings, NO_GATES, ResearchTrail } from "./gates.ts";
import { GITHUB_RULES, type GithubAccess, githubTools } from "./github.ts";
import { type Handover, handoverNudge, handoverThreshold, handoverTool } from "./handover.ts";
import { afterCall, beforeCall, type HookRule, loadHooks, pathRules, pathsOf, ruleNote } from "./hooks.ts";
import { JIRA_RULES, type JiraAccess, jiraTools } from "./jira.ts";
import { MAIL_RULES, type MailAccess, mailTools } from "./mail.ts";
import { type McpAccess, sessionMcpGroups } from "./mcp.ts";
import { memoryTool, pinnedBlock } from "./memory.ts";
import { type Notebook, notesSection, notesTool } from "./notes.ts";
import { absolutePath, ToolError } from "./paths.ts";
import { PCB_RULES, pcbTools } from "./pcb.ts";
import {
  awaitingAnswer,
  DEFAULT_PLAN_REMINDERS,
  isOpenStep,
  PlanGuard,
  type PlanReminderSettings,
  STEER_TO_PLAN,
  sessionPlanSettings,
} from "./plan-reminders.ts";
import {
  type ApprovalMode,
  chatPrompt,
  consultPrompt,
  contextReminder,
  dateOf,
  helperBrief,
  helperPrompt,
  MORE_RULES,
  type PromptContext,
  profileKey,
  type ReminderParts,
  systemPrompt,
  type ToldContext,
} from "./prompt.ts";
import { askTool, type Question } from "./questions.ts";
import { RereadGuard } from "./reread.ts";
import { reviewCompletion } from "./review.ts";
import { rewindTool, rewoundMessages } from "./rewind.ts";
import { HELPER_BUDGET_SPENT, HELPER_CALLS, type HelperTask, notAssigned, taskTool } from "./subagents.ts";
import { TESTER_RULES, type TesterAccess, testerTools } from "./tester.ts";
import { createTodo, renderTodo } from "./todo.ts";
import {
  CALL_TOOL,
  callFor,
  callToolTool,
  describeTool,
  groupsUsed,
  LOAD_TOOLS,
  loadToolsTool,
  type ToolGroup,
  type ToolGroupName,
  unwrapCall,
} from "./tool-groups.ts";
import { askingFirst, type HarnessTool, needsApproval, type ToolContext, type ToolOutcome } from "./tools.ts";
import { MORE_TOOLS, TOOLS } from "./toolset.ts";
import { type TopicAccess, topicReminder, topicTool } from "./topic.ts";
import type { AgentProfile, MemoryAccess, TurnControls } from "./turn.ts";
import { UI_RULES, type UiAccess, uiTools } from "./ui.ts";
import { validateArguments } from "./validate.ts";
import { VIDAR_RULES, type VidarControl, vidarControlTools } from "./vidar-control.ts";
import {
  type CachedRequest,
  IDLE_MIN_MS,
  LONG_TTL_MS,
  pricesOf,
  refreshAt,
  refreshesWorthIt,
  SHORT_TTL_MS,
  ttlOf,
} from "./warm.ts";

/** The tools that change files: the first of them in a turn is where a prewalk profile hands off. */
const FILE_CHANGE_TOOLS: Record<string, true> = { edit: true, write: true, delete: true, move: true };
/**
 * File changes that may run side by side when their files are independent: each touches exactly the one
 * file its `path` names. A move touches two places and a delete may take a folder; a shell command can touch
 * anything, so those always run alone.
 */
const PARALLEL_CHANGES: Record<string, true> = { edit: true, write: true };
/**
 * Read-tier tools that still run one at a time: they ask the user (ask), change the session's state
 * (todo, notes, rewind, cd), start helpers (task) or may turn into a write when prepared (memory).
 */
/** What a change in plan mode gets back instead of running (ADR 0041 §3). */
export const PLAN_MODE_REFUSAL =
  "Plan mode: nothing changes until the user approves your plan. Read and search, write the plan with the todo tool, ask what is open, and end your turn.";

/** Completion reviews per owner message at most (ADR 0041 §5), so a review cannot keep a turn going. */
const REVIEWS_PER_MESSAGE = 2;
const SEQUENTIAL_READS: Record<string, true> = {
  ask: true,
  todo: true,
  notes: true,
  rewind: true,
  cd: true,
  task: true,
  memory: true,
  handover: true,
};
/** The result of a call the model planned before the user steered: it is not run. */
export const SKIPPED_BY_STEER = "Skipped: the user sent a message.";
/**
 * The result of a call started while its answer streamed that turned out to change something (a read-tier
 * tool may become a write when prepared), when that answer is not acted on: it is not run.
 */
const ANSWER_DROPPED = "Not run: the answer this call came in was not completed.";
/** The advisor reviews writes and execs only: a read never has a blocker. */
const NO_BLOCKERS: ReadonlyMap<string, string> = new Map();
type ToolCallEnd = Extract<AssistantMessageEvent, { type: "toolcall_end" }>;
/** The result of a call the user stopped while it ran (`AgentHandle.cancelTool`); the turn goes on. */
export const CANCELLED_BY_USER =
  "Cancelled by the user while it ran. Do not count it as done; run it again only if it is still needed.";
/**
 * How long a cancelled call may take to end on its signal before the turn goes on without it: a shell's
 * process tree is gone by then, so nothing it started still holds files when the model goes on.
 */
const CANCEL_GRACE_MS = 3_000;
/**
 * Times in a row the main agent's answer may be cut by the output limit and go on by itself (omp continues the
 * same way): a long answer or file is finished in parts instead of ending the turn half-written.
 */
export const MAX_OUTPUT_CONTINUES = 3;
/** The hidden message after an answer the output limit cut off. */
export const CONTINUE_AFTER_CUT =
  "Your last answer was cut off by the output limit. Continue exactly where it stopped, without repeating what you already wrote. Write a large file in several smaller parts.";
/** The result of a call whose arguments the output limit cut off: it is not run. */
export const CUT_CALL =
  "Not run: this call was cut off by the output limit before its arguments were complete. Make it again, and split large content (a long file) into several smaller calls.";
const EVENT_OUTPUT_CHARS = 4096;
/** How much of one call's thinking a `thinking` event keeps. */
const THINKING_CHARS = 16_000;
const MODEL_REF = /^[^/\s]+\/\S+$/;

/** Why `model` cannot drive Vidar's engine; undefined when it is a provider/model reference. */
function modelProblem(model: string): string | undefined {
  if (MODEL_REF.test(model)) return undefined;
  return model === ""
    ? "The Vidar engine needs a model: add an account in Settings › Accounts, or name one as provider/model."
    : `"${model}" is not a model reference; use provider/model, as the model list shows them.`;
}

/** Archiving old tool results is enough when it brings the prompt under this share of the threshold. */
const PRUNED_ENOUGH = 0.7;
/** What of a helper's answer the main agent reads; the rest is archived (ADR 0028). */
const HELPER_ANSWER_CHARS = 8_000;

function group(
  name: ToolGroupName,
  summary: string,
  tools: readonly HarnessTool[],
  rules: readonly string[],
): ToolGroup {
  return { name, summary, tools, rules };
}

/** How a session of the loop starts: as a run of the `vidar` engine, or as a chat. */
export interface AgentStart {
  /** The run or chat id: the providers' session id (prompt caches) and what the ledger files calls under. */
  sessionId: string;
  /** Canonical absolute folder the tools work in; rules and skills are found from it. */
  cwd: string;
  /** `provider/modelId`. */
  model?: string;
  /** A specific account, or undefined for the provider's rotation. */
  accountId?: string;
  /**
   * run: Vidar's coding agent · chat: the chat assistant · consult: a read-only session answering another
   * computer's question (consultation.ts), with read/search tools only.
   */
  mode: "run" | "chat" | "consult";
  /** The first message: the session starts working on it at once. Without it the session starts idle. */
  prompt?: string;
  /** Earlier conversation the session continues, e.g. a chat's after the service restarted. */
  history?: readonly Message[];
  /** The user's ESP devices, offered to the session's own agent through the device_* tools. */
  devices?: DeviceAccess;
  /** Other joined computers the session may consult, through the peer_* tools; only the owner's chats. */
  peers?: PeerAccess;
  /** The user's other agents (chats, runs, device agents), reached through agent_* (ADR 0021). */
  agents?: AgentAccess;
  /** The Vidar app itself (ADR 0031): its state and the requests its windows send, through the vidar_* tools. */
  vidar?: VidarControl;
  /** The session is a bot (ADR 0022): its cards, lessons, recipes and goal, through the bot tools. */
  bot?: BotAccess;
  /** The session is the tester bot (ADR 0042): its test Vidar and its findings, through the tester tools. */
  tester?: TesterAccess;
  /** Sites, boxes, their history, incidents and maintenance (ADR 0022), through the field tools. */
  field?: FieldAccess;
  /** The user's Jira issues, offered through the jira tools (ADR 0019). */
  jira?: JiraAccess;
  /** The user's mailboxes this session may use (ADR 0033), through the mail_* tools. */
  mail?: MailAccess;
  /** GitHub as Vidar's own app (ADR 0034), through the github_* tools. */
  github?: GithubAccess;
  /** Designs and the CAD pane that holds them (ADR 0023), through the cad_* tools. */
  cad?: CadAccess;
  /** Web pages in the preview pane beside the conversation (ADR 0026), through the ui_* tools. */
  ui?: UiAccess;
  /** The owner's MCP servers (ADR 0051): one mounted group each, their tool lists as at the session's start. */
  mcp?: McpAccess;
  /** Added to the system prompt, e.g. which device a device's chat is about. */
  context?: string;
  /** The user's persistent memory, offered to the session's own agent through the memory tool. */
  memory?: MemoryAccess;
  /** The chat's topic in the user's sidebar, named by the agent through `chat_topic`; chats only. */
  topic?: TopicAccess;
  /** Controls for every turn whose message brings none (a run's profile and approval mode). */
  controls?: TurnControls;
  /** The agent's context notes as last stored (`notesFrom`): shown again with its next message. */
  notes?: string;
  /**
   * What the stored conversation was last told of its surroundings (`toldFrom`, ADR 0062): the restored
   * session builds the same system prompt and tells only what changed since.
   */
  told?: ToldContext;
  /** The clock today's date is read from; the system's when not given (tests move it). */
  now?: () => Date;
  /**
   * Tool groups declared from the start (ADR 0028); the session's other groups stay mounted behind
   * `load_tools` and `call_tool`, so its tool list never changes.
   * Undefined loads every group, as before.
   */
  toolGroups?: readonly ToolGroupName[];
  /** Where shortened parts of the conversation are kept word for word (ADR 0028); in memory when not given. */
  archive?: ContextArchive;
  /** See `AgentHandle.keepWarm`; 0 or missing: off. */
  keepWarmMs?: number;
  /** Opens a new conversation that goes on from a handover (ADR 0028); without it there is no handover tool. */
  handover?: Handover;
  /** Turns the session had before (a run resumed after its agent was released): turns count on from there. */
  turns?: number;
  /**
   * The user's plan reminder settings (`plan-reminders.ts`), read at each turn so a change applies to the
   * next one; `DEFAULT_PLAN_REMINDERS` when not given. A bot gets at most one reminder and no forced first
   * plan (each wake would pay for it); a consultation gets none.
   */
  planReminders?: () => PlanReminderSettings;
  /**
   * The owner's gate settings (`gates.ts`, ADR 0041), read at each check so a change applies at once;
   * `DEFAULT_GATES` when not given. A consultation passes no gates.
   */
  gates?: () => GateSettings;
  /**
   * Nobody watches the turns start (a schedule, a task or a chat gateway started the session): no forced
   * first plan and no completion review, which would only cost calls nobody reads (`RunStart.unattended`).
   */
  unattended?: boolean;
  /**
   * Prepare the main agent's summary in the background once the conversation passes `PREPARE_AT` of the
   * compaction threshold (default on). Off: the summary is written at the threshold while the turn waits.
   */
  prepareSummary?: boolean;
  /**
   * The context window to plan compaction for, instead of the model list's: smaller than the model's, it
   * makes short work compact (the eval set uses it to put compaction under test).
   */
  contextWindow?: number;
  /**
   * Consecutive `write` and `edit` calls on independent files run side by side when the turn's mode lets
   * them through unasked (default on). Off: every file change runs alone, in order.
   */
  parallelChanges?: boolean;
  /**
   * How the command rules place a shell command: `read`, `risky`, or `unknown` when they cannot. Only an
   * `unknown` command is asked about in shadow (`decisions.ts`). Not given: every command is `unknown`.
   */
  commandVerdict?: (command: string) => "read" | "risky" | "unknown";
}

/** A change to the main agent's conversation, reported so a chat can store it and replay it later. */
export type ConversationChange =
  | { kind: "message"; message: Message }
  /** Compaction or a rewind replaced the whole conversation with `messages`. */
  | { kind: "compacted"; messages: Message[] }
  /** Per-call pruning replaced these tool results' content with a stub's `text` (`pruneStaleResults`). */
  | { kind: "pruned"; results: { toolCallId: string; text: string }[] }
  /** The agent rewrote its context notes (`notes` tool); `text` is the whole notebook. */
  | { kind: "notes"; text: string }
  /** The agent moved its working directory (`cd` tool) to `cwd`. */
  | { kind: "directory"; cwd: string }
  /** A context reminder went out with the next user message: what the conversation has been told now. */
  | { kind: "reminded"; told: ToldContext };

export interface AgentSink extends RunSink {
  /** Text the main agent is writing in the current model call, as it arrives (chats show it live). */
  delta?(text: string): void;
  /** The main agent's thinking in the current model call, as it arrives; not stored (see `thinking`). */
  thinking?(text: string): void;
  conversation?(change: ConversationChange): void;
}

export type { CompactOutcome };

export interface AgentHandle extends Required<RunHandle> {
  /**
   * A message; `controls` apply to the turn it starts, else `AgentStart.controls`, else always-ask. While
   * a turn works it waits: with `queue` steer it reaches the model after the running tool call (the
   * model message's remaining calls are skipped) and the turn goes on; otherwise after the turn ends.
   * `attachments` follow the text in the same user message (`userContent`).
   */
  send(text: string, controls?: TurnControls, queue?: Queueing, attachments?: readonly Attachment[]): void;
  /**
   * Ends the current turn but keeps the session: open approvals and questions are denied, tools and the
   * model call stop, the part of the answer already written is kept, and the session goes back to idle.
   */
  interrupt(): Promise<void>;
  /**
   * Stops one running tool call: its signal fires and the model gets `CANCELLED_BY_USER` as its error
   * result, while the calls beside it keep their own results. False when it is not running.
   */
  cancelTool(callId: string): boolean;
  /** Model and account for the next model calls. */
  setModel(model: string, accountId: string | undefined): void;
  /** Told to the model in front of the user's next message, e.g. what a device did meanwhile. */
  note(text: string): void;
  /**
   * Keeps the prompt cache of the conversation warm for this long after a turn ends (0: off): shortly before
   * the provider's cache entry would expire, the latest request is sent again with no answer, which reads
   * the cache and restarts its lifetime (ADR 0028).
   */
  keepWarm(ms: number): void;
  /**
   * Compacts the conversation now, between turns: what came before the user's latest message becomes a
   * summary the model writes. `nothing`: too little to summarise; `failed`: the summary call failed (reported
   * as an `error` event). Messages sent meanwhile wait and run after it.
   */
  compact(): Promise<CompactOutcome>;
  /**
   * Drops the whole conversation, its plan and its notes, between turns: the next message starts fresh in
   * the same folder with the same model and tools. `keepPlan` keeps the plan (a device bot's wake clears its
   * conversation but goes on with its plan, which the next message brings back to the model).
   */
  clear(options?: { keepPlan?: boolean }): void;
  /**
   * The user's version of the plan (`todo`): it replaces the agent's and the model is told so, in front of
   * its next message; while a turn works, after the running tool call, like a steer.
   */
  setPlan(items: readonly TodoItem[]): void;
}

/** One conversation the loop drives: the session's own agent, or a helper the `task` tool started. */
interface Agent {
  /** A helper's name, which tags its events; undefined for the session's own agent. */
  name?: string;
  batchId?: string;
  /**
   * The model this conversation's calls go to instead of the turn's: a profile's model slot (`helpers` for a
   * helper, `summarizer` for a summary written on a copy of the conversation). Such calls leave the `model`
   * event to the agent's own calls, which stay on the turn's model.
   */
  model?: string;
  system: string;
  messages: Message[];
  /** The tools the model calls are declared with; this list stays the same for a whole session. */
  tools: readonly HarnessTool[];
  /**
   * A helper's prompt-cache key (`Context.cacheKey`): one per session for all its helpers, whose prompts and
   * tools are the same bytes (ADR 0063), apart from the session's own prefix. Undefined for the session's own
   * agent; a copy of an agent (a summary on its conversation) keeps its key.
   */
  cacheKey?: string;
  /**
   * The only tools a helper's task lets it call (`HelperTask.tools`): every helper is sent the same set, and a
   * call outside this one is refused (`notAssigned`). Undefined: all it was sent.
   */
  callable?: ReadonlySet<string>;
  /** A helper's model calls left (`HELPER_CALLS`); at 0 its tool calls are refused, below it fails. */
  callsLeft?: number;
  /**
   * A helper's thinking: its parent turn's when it started, so it never thinks harder than that turn and every
   * call of it sends the same level. The session's own agent follows the turn's controls.
   */
  thinking?: ThinkingEffort;
  /**
   * The account a helper's calls try first: the one its parent's latest call went to, which holds the cached
   * prefix. A preference: a limited one gives way to the provider's rotation (`CallRequest.accountId`).
   */
  account?: Account;
  /** Tools it may run through `call_tool` without them being declared (ADR 0028). */
  mounted?: readonly HarnessTool[];
  /**
   * The prompt tokens the provider counted for the call that answered with `after`: the next prompt is that
   * plus `after` and the messages since (`pendingTokens`). Dropped when the conversation is rewritten.
   */
  measured?: { tokens: number; after: Message };
  /** Compacting before a call freed nothing this turn: it is not tried before every later call. */
  compactStuck?: boolean;
  /** The summary being prepared in the background before the threshold (`prepareSummary`). */
  prepared?: PreparedSummary;
  /** What its reads returned while still in its context (`RereadGuard`). */
  reads: RereadGuard;
  /** The owner's `path` rules this conversation has met, by name (`hooks.ts`): they stay through a summary. */
  pathRules?: Map<string, HookRule>;
  /** The `stream` rule that stopped this agent's latest answer while it was written. */
  caughtBy?: HookRule;
  /**
   * A helper's own stop: aborted with the session's and when the user cancels the `task` call that started
   * it. Its model calls and tool calls end then. Undefined for the session's own agent (the session's signal).
   */
  signal?: AbortSignal;
}

/**
 * A summary of a conversation's older part, started in the background before the compaction threshold. It
 * still fits while the conversation begins with the same messages up to the first one kept word for word.
 */
interface PreparedSummary {
  /** The messages it summarises: the same objects the conversation held when it started. */
  older: readonly Message[];
  /** The first message kept word for word. */
  kept: Message;
  /** The summary; undefined when it failed or came back empty. */
  summary: Promise<Summary | undefined>;
}

/** Whether two file keys (absolute, case-folded where the file system ignores case) are one file or nested. */
function related(a: string, b: string): boolean {
  const inside = (child: string, parent: string): boolean =>
    child.length > parent.length && child.startsWith(parent) && /[\\/]/.test(child[parent.length] ?? "");
  return a === b || inside(a, b) || inside(b, a);
}

/** Whether `prepared` still summarises the start of `messages` (no compaction, rewind or clear since). */
function stillFits(prepared: PreparedSummary, messages: readonly Message[]): boolean {
  const cut = prepared.older.length;
  return (
    messages[cut] === prepared.kept && prepared.older.every((message, index) => messages[index] === message)
  );
}

/** A user message waiting for the loop; `id` goes to `sink.delivered` when it reaches the model. */
interface PendingMessage {
  text: string;
  controls?: TurnControls;
  id?: string;
  /** Written by the loop, not the user (the user's plan edit): not a new request to add to the plan. */
  fromLoop?: boolean;
  attachments?: readonly Attachment[];
}

/**
 * A user message's content: the text alone, or with attachments the text, then each text file in a
 * `<file>` block and each image after a line naming it, so the model can tell which file is which.
 */
export function userContent(
  text: string,
  attachments: readonly Attachment[] | undefined,
): UserMessage["content"] {
  if (!attachments?.length) return text;
  // A message of attachments alone has no text block: providers refuse empty ones.
  const content: Exclude<UserMessage["content"], string> = text ? [{ type: "text", text }] : [];
  for (const attachment of attachments) {
    const name = attachment.name.replaceAll('"', "'");
    if (attachment.kind === "text")
      content.push({ type: "text", text: `<file name="${name}">\n${attachment.text}\n</file>` });
    else {
      content.push({ type: "text", text: `[image: ${name}]` });
      content.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType });
    }
  }
  return content;
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… [${text.length - limit} more characters]`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The text of `message`'s blocks from `from` on, before `to`. */
function textOf(message: AssistantMessage, from = 0, to = message.content.length): string {
  return message.content
    .slice(from, to)
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
}

/**
 * The call's arguments when they fit the tool's schema. Refused arguments of a mounted tool, whose schema is in
 * no request, bring that schema with the refusal, so the next call fixes them in one step (ADR 0064).
 */
function checkedArguments(agent: Agent, tool: HarnessTool, call: ToolCall): Record<string, unknown> {
  try {
    return validateArguments(tool.definition, call);
  } catch (error) {
    if (!(error instanceof ToolError) || agent.tools.includes(tool)) throw error;
    throw new ToolError(
      `${error.message} Call it again with arguments that fit its schema:\n\n${describeTool(tool)}`,
    );
  }
}

/** The agent's tool of that name, declared or mounted. */
function toolOf(agent: Agent, name: string): HarnessTool | undefined {
  return (
    agent.tools.find((tool) => tool.definition.name === name) ??
    agent.mounted?.find((tool) => tool.definition.name === name)
  );
}

/** Fields that mark an event as caused by a helper agent. */
function tagOf(agent: Agent): { agent?: string } {
  return agent.name === undefined ? {} : { agent: agent.name };
}

/** Runs the loop for one session (a run or a chat) until it is stopped. */
export function startAgent(llm: Llm, session: AgentStart, sink: AgentSink): AgentHandle {
  let status: RunStatus = "starting";
  /** The session is ending: nothing is emitted any more. */
  let stopping = false;
  /** The current turn is being ended by `interrupt()`; the session goes on. */
  let interrupting = false;
  const halted = (): boolean => stopping || interrupting;
  /** Replaced after an interrupt: one controller per stretch of work, so the next turn starts unaborted. */
  let abort = new AbortController();
  const approvals = new Map<string, (decision: ApprovalDecision) => void>();
  const questions = new Map<string, (answer: string | undefined) => void>();
  /** Messages for the next turns, oldest first. */
  const inbox: PendingMessage[] = [];
  /** Messages steering the current turn: they reach the model once the running tool call finishes. */
  const steering: PendingMessage[] = [];
  /** The plan reminder settings for this session now: a bot's capped, a consultation's off. */
  const planSettings = (): PlanReminderSettings =>
    sessionPlanSettings(session.planReminders?.() ?? DEFAULT_PLAN_REMINDERS, {
      consult: session.mode === "consult",
      bot: session.bot !== undefined,
      unattended: session.unattended === true,
    });
  /** Plan mode (ADR 0041 §3): this turn only reads, plans and asks. A bot works its job and never plans so. */
  const planning = (): boolean =>
    controls?.approvals === "plan" && session.bot === undefined && session.mode !== "consult";
  /** The gates this session passes now (ADR 0041): none for a consultation. */
  const gates = (): GateSettings =>
    session.mode === "consult" ? NO_GATES : (session.gates?.() ?? DEFAULT_GATES);
  /** What the session read while it is still in its context: a file change waits for a read near it. */
  const research = new ResearchTrail();
  /** The decision points asked in shadow (`decisions.ts`): recorded only, nothing changes. */
  const shadow = new ShadowDecisions(session.sessionId);
  /** The owner's rules for the working directory (`hooks.ts`), loaded with its rules and skills. */
  let hookRules: readonly HookRule[] = [];
  /** `stream` rules that already stopped an answer this turn: each stops one at most once. */
  const caughtThisTurn = new Set<string>();
  /** How long each tool call ran, by its event id, from the run to its `tool_result` event. */
  const toolMs = new Map<string, number>();
  /** Each tool call while it runs, by its event id: `cancelTool` stops that one alone. */
  const runningCalls = new Map<string, AbortController>();
  /**
   * The work of one owner message (ADR 0041): their words (the message and steers), the files changed, the
   * widths the page was pictured at, whether the plan changed and how often the completion review ran.
   */
  let cycle = {
    asks: [] as string[],
    changed: [] as string[],
    pictured: [] as number[],
    planned: false,
    reviews: 0,
  };
  /** Aborted when a steer arrives, so a command that would never end gives way to it (`ToolContext.steered`). */
  let steer = new AbortController();
  /** Controls of the turn being worked on; without any, every change asks and thinking is the default. */
  let controls: TurnControls | undefined;
  /** The thinking level the message being worked on asked for (`messageEffort`), `auto` resolved. */
  let effort: ThinkingEffort | undefined;
  /** Told to the model in front of the user's next message (e.g. that files were undone). */
  const notices: string[] = [];
  /** The working directory: where the session started, until the `cd` tool moves it. */
  let cwd = session.cwd;
  // Written to disk under the session's id when the service set a snapshot folder (`setSnapshotRoot`).
  const checkpoints = new Checkpoints(session.cwd, session.sessionId);
  const toolContext: ToolContext = {
    get root() {
      return cwd;
    },
    // A consultation answers another computer from its folder only; the user's own sessions reach every path.
    confined: session.mode === "consult",
    get signal() {
      return abort.signal;
    },
    beforeWrite: (path) => checkpoints.beforeWrite(path),
  };
  /** The main agent's calls also hear steers; helpers are never steered. */
  const mainToolContext: ToolContext = Object.create(toolContext, {
    steered: {
      get() {
        // A fresh signal once the steers that fired the last one are delivered (or dropped).
        if (steer.signal.aborted && steering.length === 0) steer = new AbortController();
        return steer.signal;
      },
    },
  });
  let model = session.model?.trim() ?? "";
  let accountId = session.accountId;
  /** This turn's model when its profile or a prewalk hand-off replaces the session's `model`. */
  let turnModel: string | undefined;
  /** Why the next model event's model changed, when the loop changed it (profile, prewalk). */
  let modelReason: string | undefined;
  /** The turn's profile has handed over to its prewalk model already (or had no reason to). */
  let prewalked = false;
  let lastModel: string | undefined;
  /** The approval being asked: calls running side by side ask one after another, never two cards at once. */
  let asking: Promise<unknown> = Promise.resolve();
  /**
   * The main agent's context notes (`notes` tool). They stay out of the system prompt, which would lose its
   * prompt cache on every write (ADR 0028): a write's own call carries them, and they are put back where
   * the conversation loses that call (a restored session's first message, a compaction, a rewind).
   */
  let notebookText = session.notes ?? "";
  if (notebookText !== "") notices.push(notesSection(notebookText).join("\n").trim());
  /** A report from the `rewind` tool, applied once the model message's calls are done. */
  let rewindReport: string | undefined;
  const archive = session.archive ?? memoryArchive();
  /** The handover nudge was sent; the agent handed over (ADR 0028). */
  let handoverAsked = false;
  let handedOver = false;
  /** The advisor's failure was reported this turn already. */
  let advisorFailed = false;
  const now = session.now ?? (() => new Date());
  /** A consultation answers one question: its prompt names the day it started. */
  const startedAt = now();
  let turn = session.turns ?? 0;
  let skills: readonly Skill[] = [];
  let manualSkills: readonly Skill[] = [];
  /** The working directory's rules and skills, loaded again after a `cd`. */
  let promptContext: Promise<PromptContext> | undefined;
  /** The working directory's rules and skills once loaded, with the folder they belong to. */
  let folder: { cwd: string; context: PromptContext } | undefined;
  /**
   * What the conversation has been told of its surroundings (ADR 0062). The system prompt carries the rules
   * and skills of `told.root` for the whole conversation; everything that changes goes out as a context
   * reminder in front of the next user message, and each change is journaled for a restored session.
   */
  let told: ToldContext = session.told ?? { root: session.cwd };
  /** The rules and skills of `told.root`, loaded once: the system prompt stays the same bytes. */
  let rootContext: Promise<PromptContext> | undefined;
  /** Context windows by model, from the model list once per model. */
  const windows = new Map<string, Promise<number>>();
  /** Models' entries in the model list (`modelInfo`). */
  const infos = new Map<string, Promise<ModelInfo | undefined>>();
  let undoing: Promise<unknown> = Promise.resolve();
  /** Text the main agent has written in the current model call; kept as its answer when interrupted. */
  let liveText = "";
  /** Prompt tokens of the main agent's latest model call; undefined until one in this session. */
  let lastPromptTokens: number | undefined;
  /**
   * The main agent's latest request as the provider caches it, for keep-warm refreshes and idle compaction
   * (`warm.ts`); undefined once the conversation changed between turns (a compaction, a clear, a new model).
   */
  let cached: CachedRequest | undefined;
  /** The account the main agent's latest answer came from; its helpers and its review go there too. */
  let answeredBy: Account | undefined;
  let cachePrices: { readPrice?: number; writePrice?: number } = {};
  let keepWarmMs = Math.max(0, session.keepWarmMs ?? 0);
  /** When the latest turn ended. */
  let idleSince = Date.now();
  /** Refreshes since the latest real request, and whether one failed or missed the cache (warming stops). */
  let refreshes = 0;
  let refreshFailed = false;
  let maintenance: ReturnType<typeof setTimeout> | undefined;
  const refreshAbort = new AbortController();
  const stoppedOutput = (): string =>
    interrupting ? "The user stopped this turn." : "The turn was stopped.";
  /** Failed or stopped: nothing is emitted any more, and the session takes no more messages. */
  let ended = false;

  const setStatus = (next: RunStatus, detail?: string): void => {
    if (ended || next === status) return;
    status = next;
    sink.emit(detail === undefined ? { kind: "status", status } : { kind: "status", status, detail });
    if (status === "failed") ended = true;
  };

  const emit = (event: RunEvent): void => {
    if (!stopping && !ended) sink.emit(event);
  };

  /** Errors of a helper carry its name: the timeline shows them among the run's own. */
  const report = (agent: Agent, message: string): void =>
    emit({ kind: "error", message: agent.name === undefined ? message : `${agent.name}: ${message}` });

  /** Back to working once nothing waits on the user any more. */
  const resumeIfAnswered = (): void => {
    if (approvals.size === 0 && questions.size === 0 && status === "waiting" && !halted())
      setStatus("working");
  };

  const askApproval = (approvalId: string, call: ToolCall, summary: string, agent: Agent) => {
    const { promise, resolve } = Promise.withResolvers<ApprovalDecision>();
    approvals.set(approvalId, (decision) => {
      if (!approvals.delete(approvalId)) return;
      // Resolved even while stopping, so no approval card outlives its run.
      if (!ended) sink.emit({ kind: "approval_resolved", approvalId, allowed: decision.allow });
      resumeIfAnswered();
      resolve(decision);
    });
    // Waiting goes out first: an answer can arrive synchronously from inside the approval emit.
    setStatus("waiting");
    emit({ kind: "approval", approvalId, tool: call.name, summary, input: call.arguments, ...tagOf(agent) });
    return promise;
  };

  const askQuestion = ({ question, options, allowText, set }: Question): Promise<string | undefined> => {
    const questionId = crypto.randomUUID();
    const { promise, resolve } = Promise.withResolvers<string | undefined>();
    questions.set(questionId, (answer) => {
      if (!questions.delete(questionId)) return;
      if (!ended) {
        sink.emit({ kind: "question_answered", questionId, ...(answer === undefined ? {} : { answer }) });
      }
      resumeIfAnswered();
      resolve(answer);
    });
    setStatus("waiting");
    emit({ kind: "question", questionId, question, options, allowText, ...(set ? { set } : {}) });
    return promise;
  };

  /**
   * Prewalk: the main agent's first file change in a turn (edit, write, delete, move; not other `write`-tier
   * calls such as memory) hands the rest of the turn to the profile's cheaper model; the planner already
   * decided what to change. A helper's change does not: the planner may still be planning around it.
   */
  const handOff = (): void => {
    const prewalk = controls?.profile?.prewalk;
    if (prewalk === undefined || prewalked) return;
    prewalked = true;
    const planner = turnModel ?? model;
    if (prewalk === planner) return;
    turnModel = prewalk;
    modelReason = `Prewalk: ${planner} planned this turn and handed it to ${prewalk} at the first file change.`;
  };

  /** What a shadow decision may know: the folder, the agent's latest words and the owner's latest message. */
  const shadowContext = (agent: Agent): ShadowContext => {
    const said = agent.messages.findLast(
      (message): message is AssistantMessage => message.role === "assistant",
    );
    const intent = said === undefined ? "" : textOf(said);
    const task = cycle.asks.at(-1);
    return {
      cwd,
      ...(intent === "" ? {} : { intent }),
      ...(task === undefined ? {} : { task }),
      signal: abort.signal,
    };
  };

  /**
   * Calls started while their answer streamed (`runTurn`), each with what settles once that answer is whole:
   * undefined when its calls go on, else the result a change among them gets instead of running.
   */
  const streamed = new WeakMap<ToolCall, Promise<string | undefined>>();

  /** `blocker`: the advisor's objection to this call, which then waits for the user whatever the mode. */
  const runTool = async (
    agent: Agent,
    tool: HarnessTool,
    call: ToolCall,
    id: string,
    blocker: string | undefined,
  ): Promise<ToolOutcome> => {
    try {
      const args = checkedArguments(agent, tool, call);
      // The call's own signal: the session's (or its helper's) stop, and the user cancelling this call alone.
      const stopped = agent.signal ?? abort.signal;
      const cancel = new AbortController();
      const context: ToolContext = Object.create(agent.name === undefined ? mainToolContext : toolContext, {
        callId: { value: id },
        approvals: { value: controls?.approvals ?? "always-ask" },
        signal: { value: AbortSignal.any([stopped, cancel.signal]) },
      });
      const prepared = await tool.prepare(args, context);
      const tier = prepared.tier ?? tool.tier;
      const name = tool.definition.name;
      // The decision on a shell command goes with its result, whatever the result is (`command-rules.ts`).
      const decided = (outcome: ToolOutcome): ToolOutcome =>
        prepared.permission === undefined ? outcome : { ...outcome, permission: prepared.permission };
      if (prepared.refusal !== undefined) return decided({ ok: false, output: prepared.refusal });
      if (planning() && tier !== "read") return { ok: false, output: PLAN_MODE_REFUSAL };
      // A change waits for its whole answer, even one that started out as a read while that answer streamed.
      const whole = tier === "read" ? undefined : streamed.get(call);
      if (whole !== undefined) {
        const dropped = await whole;
        if (dropped !== undefined) return { ok: false, output: dropped };
      }
      // The owner's rules before the call (`hooks.ts`): a deny refuses it, an ask makes it wait for approval.
      const rules = beforeCall(hookRules, name, args);
      if (rules.deny !== undefined)
        return { ok: false, output: `Refused by the owner's rule "${rules.deny.name}": ${rules.deny.text}` };
      if (name === "shell" && typeof args.command === "string" && shadow.on)
        shadow.command(
          id,
          args.command,
          session.commandVerdict?.(args.command) ?? "unknown",
          shadowContext(agent),
        );
      if (Object.hasOwn(FILE_CHANGE_TOOLS, name)) {
        // Read first (ADR 0041 §2): a move needs a read near what it moves, not near where it lands.
        if (gates().readFirst) {
          const targets = changeTargets(name, args);
          for (const target of name === "move" ? targets.slice(0, 1) : targets) {
            const refusal = research.refusal(target, cwd);
            if (refusal !== undefined) return { ok: false, output: refusal };
          }
        }
        if (agent.name === undefined) handOff();
      }
      // Without controls (runs, gateways, schedules) every change asks, as before approval modes. A call
      // that says `alwaysAsk` waits in every mode, like one the advisor objects to; one that says `unasked`
      // (an agent's Jira write, logged with an undo) waits in none.
      if (
        blocker !== undefined ||
        rules.ask.length > 0 ||
        prepared.alwaysAsk === true ||
        (prepared.unasked !== true && needsApproval(tier, controls?.approvals ?? "always-ask"))
      ) {
        const summary = [
          prepared.summary,
          ...(blocker === undefined ? [] : [`Advisor's blocker: ${blocker}`]),
          ...rules.ask.map((rule) => `The owner's rule "${rule.name}" asks about this: ${rule.text}`),
        ].join("\n\n");
        const ask = (): Promise<ApprovalDecision> => askApproval(id, call, summary, agent);
        const turn = asking.then(ask, ask);
        asking = turn.catch(() => undefined);
        const decision = await turn;
        shadow.approval(id, decision.allow);
        if (!decision.allow) {
          const reason = decision.message?.trim();
          return decided({
            ok: false,
            output:
              reason === undefined || reason === ""
                ? "The user denied this action."
                : `The user denied this action and said: ${reason}`,
          });
        }
      }
      if (stopped.aborted) return { ok: false, output: stoppedOutput() };
      const ranAt = Date.now();
      // A cancel answers for the tool, even one that does not end on its signal: the turn goes on.
      const { promise: cancelled, resolve: answer } = Promise.withResolvers<ToolOutcome>();
      const onCancel = (): void => answer({ ok: false, output: CANCELLED_BY_USER, cancelled: true });
      cancel.signal.addEventListener("abort", onCancel, { once: true });
      runningCalls.set(id, cancel);
      let outcome: ToolOutcome;
      try {
        const work = prepared.run();
        // After a cancel nobody reads the call's own end, a failure included.
        const ended = work.then(
          () => undefined,
          () => undefined,
        );
        outcome = await Promise.race([work, cancelled]);
        if (outcome.cancelled === true) {
          // A tool that ends on its signal gets a moment to; one that ignores it is left behind.
          const { promise: waited, resolve: give } = Promise.withResolvers<void>();
          const grace = setTimeout(give, CANCEL_GRACE_MS);
          await Promise.race([ended, waited]);
          clearTimeout(grace);
        }
      } finally {
        runningCalls.delete(id);
        cancel.signal.removeEventListener("abort", onCancel);
        toolMs.set(id, Date.now() - ranAt);
      }
      if (outcome.cancelled === true) return decided(outcome);
      research.record(name, args, cwd, outcome.ok);
      if (outcome.ok && Object.hasOwn(FILE_CHANGE_TOOLS, name))
        for (const target of changeTargets(name, args))
          if (cycle.changed.length < 200 && !cycle.changed.includes(target)) cycle.changed.push(target);
      // The owner's rules after it: notes on calls like this one, on outputs like this one, and the rules
      // for the files it touched, the first time this conversation touches them.
      const notes = [...rules.notes, ...afterCall(hookRules, name, outcome.output)].map(ruleNote);
      const met = pathRules(hookRules, cwd, pathsOf(args)).filter((rule) => !agent.pathRules?.has(rule.name));
      for (const rule of met) {
        agent.pathRules ??= new Map();
        agent.pathRules.set(rule.name, rule);
        notes.push(
          `${ruleNote(rule)}\n(It applies to ${rule.paths.join(", ")} for the rest of this conversation.)`,
        );
      }
      return decided(
        notes.length === 0 ? outcome : { ...outcome, output: `${outcome.output}\n\n${notes.join("\n\n")}` },
      );
    } catch (error) {
      // Unexpected failures (I/O, validation) go back to the model too: it can often recover.
      return {
        ok: false,
        output: error instanceof ToolError ? error.message : `Error: ${errorMessage(error)}`,
      };
    }
  };

  /**
   * One call with its `tool_call` and `tool_result` events; `refused`: the loop's reason not to run it at
   * all. The model's calls and a program's calls (code mode) both come through here.
   */
  const performCall = async (
    agent: Agent,
    call: ToolCall,
    blocker: string | undefined,
    refused: string | undefined,
  ): Promise<ToolOutcome> => {
    // Helpers' calls get their name in front: two helpers' providers may hand out the same call ids.
    const id = agent.name === undefined ? call.id : `${agent.name}:${call.id}`;
    const step = todo.items().find((item) => item.status === "in_progress")?.text;
    emit({
      kind: "tool_call",
      callId: id,
      name: call.name,
      input: call.arguments,
      ...(step === undefined ? {} : { step }),
      ...tagOf(agent),
    });
    const tool = toolOf(agent, call.name);
    const refusal =
      refused ??
      (agent.callable === undefined || agent.callable.has(call.name)
        ? undefined
        : notAssigned(call.name, agent.callable));
    const outcome: ToolOutcome =
      refusal !== undefined
        ? { ok: false, output: refusal }
        : tool === undefined
          ? {
              ok: false,
              output: `There is no tool named "${call.name}". Available: ${agent.tools.map((t) => t.definition.name).join(", ")}.`,
            }
          : await runTool(agent, tool, call, id, blocker);
    const ms = toolMs.get(id);
    toolMs.delete(id);
    emit({
      kind: "tool_result",
      callId: id,
      ok: outcome.ok,
      output: truncate(outcome.output, EVENT_OUTPUT_CHARS),
      ...(ms === undefined ? {} : { ms }),
      ...(outcome.permission === undefined ? {} : { permission: outcome.permission }),
      ...(outcome.cancelled === true ? { cancelled: true } : {}),
    });
    if (shadow.on) {
      const args = (call.arguments ?? {}) as Record<string, unknown>;
      if (call.name === "context_get" && typeof args.ref === "string")
        shadow.retrieved(args.ref, typeof args.query === "string" ? args.query : undefined);
      const prewalk = controls?.profile?.prewalk;
      if (agent.name === undefined && prewalk !== undefined && turnModel === prewalk && refused === undefined)
        shadow.prewalkStep(call, outcome.ok, outcome.output, {
          ...shadowContext(agent),
          planner: controls?.profile?.model ?? model,
          prewalk,
        });
    }
    return outcome;
  };

  /** `refused`: the loop's reason not to run this call at all, returned to the model as its error. */
  const executeToolCall = async (
    agent: Agent,
    call: ToolCall,
    blocker: string | undefined,
    refused: string | undefined,
  ): Promise<ToolResultMessage> => {
    const outcome = await performCall(agent, call, blocker, refused);
    // The same read returning the same text again points at the earlier result (ADR 0028).
    const repeated = outcome.ok
      ? agent.reads.check(call.name, call.arguments, cwd, outcome.output, call.id)
      : undefined;
    return {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [
        {
          type: "text",
          text:
            repeated ??
            budgetedOutput(outcome.output, call.name, archive, session.sessionId, (archived, middle) =>
              shadow.output(archived, middle, shadowContext(agent)),
            ),
        },
        ...(outcome.images ?? []).map((image) => ({ type: "image" as const, ...image })),
      ],
      isError: !outcome.ok,
      timestamp: Date.now(),
    };
  };

  /**
   * A call a code-mode program makes (ADR 0058): the main agent's tools, declared or mounted, with the same
   * advisor, checks, approvals and timeline events as a call the model makes itself. Its output goes back to
   * the program only, never into the conversation.
   */
  const scriptCall = async (
    id: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolOutcome> => {
    if (halted()) return { ok: false, output: stoppedOutput() };
    const agent = main;
    const call: ToolCall = { type: "toolCall", id, name, arguments: args as ToolCall["arguments"] };
    const blockers = await consultAdvisor(agent, [call]);
    const outcome = await performCall(agent, call, blockers.get(call.id), undefined);
    const tier = toolOf(agent, name)?.tier;
    planGuard.onToolResult(name, outcome.ok && tier !== undefined && tier !== "read");
    return outcome;
  };

  /**
   * Streams what the model is writing (text, thinking) to the raw drawer while the call runs, so a slow
   * model visibly makes progress. Batched: raw lines are frames, not characters. A `live` call (the main
   * agent's answer) also streams its text to `sink.delta` and keeps it in `liveText`.
   */
  const forwardDeltas = async (
    call: ModelCall,
    agent: Agent,
    signal: AbortSignal,
    live: boolean,
    onFirst: () => void,
    /** Each piece of the answer's text and of its calls' arguments, as written. */
    onPiece?: (piece: string) => void,
    /** Each tool call once the model finished writing it, before the answer ends. */
    onCallEnd?: (event: ToolCallEnd) => void,
  ): Promise<void> => {
    const prefix = agent.name === undefined ? "" : `[${agent.name}] `;
    let pending = "";
    let flushedAt = Date.now();
    const flush = () => {
      if (pending) sink.raw(prefix + pending);
      pending = "";
      flushedAt = Date.now();
    };
    try {
      for await (const event of call.events) {
        // After an abort the answer is what was shown so far; late pieces would make it differ.
        if (signal.aborted) break;
        if (event.type !== "start") onFirst();
        if (event.type === "text_delta" || event.type === "toolcall_delta") onPiece?.(event.delta);
        if (event.type === "text_delta" || event.type === "thinking_delta") pending += event.delta;
        else if (event.type === "toolcall_end") {
          pending += `\n[tool call: ${event.toolCall.name}]\n`;
          onCallEnd?.(event);
        }
        if (live && event.type === "text_delta") {
          liveText += event.delta;
          sink.delta?.(event.delta);
        }
        // The main agent's thinking streams live too; it is stored once the call ends (`thinking` event).
        if (agent.name === undefined && event.type === "thinking_delta") sink.thinking?.(event.delta);
        if (pending.length > 400 || Date.now() - flushedAt > 500) flush();
      }
    } catch {
      // The call's own result reports failures; this stream is only a progress view.
    }
    flush();
  };

  /**
   * The account a call on `active` tries first: `pinned` (a helper's parent's) when it is that provider's,
   * else the session's, which belongs to the session model's provider; another provider rotates its own.
   */
  const accountFor = (active: string, pinned: Account | undefined): string | undefined => {
    const provider = active.split("/")[0];
    if (pinned !== undefined && pinned.provider === provider) return pinned.id;
    return provider === model.split("/")[0] ? accountId : undefined;
  };

  /**
   * The agent's next request as it stands. No forced tool choice: a change of `tool_choice` between calls
   * rewrites the provider's message cache, so the first plan is asked for in the message alone (`FIRST_PLAN`,
   * ADR 0062). Side turns on the conversation (a summary, the completion review) start from these same bytes.
   */
  const requestOf = (agent: Agent): Context => {
    // A helper's own thinking (its parent turn's level when it started), else the conversation's (ADR 0065).
    const thinking =
      agent.name === undefined
        ? thinkingOf(agent)
        : agent.thinking === undefined
          ? {}
          : { thinking: agent.thinking };
    return {
      systemPrompt: agent.system,
      messages: [...agent.messages],
      tools: agent.tools.map((tool) => tool.definition),
      ...thinking,
      // A helper's prompt is read again only by its own next calls and its siblings', seconds apart.
      ...(agent.name === undefined ? {} : { cacheLifetime: "short" as const }),
    };
  };

  /**
   * One model call with `context`; undefined when it failed (reported) or the session stops. `live`
   * marks the main agent's answer, whose text streams to the sink. With `onOverflow`, a refusal for being
   * too long for the context window goes there instead of being reported: the caller shortens and retries.
   * `quiet`: a call in the background whose failure is not reported (its caller falls back on its own) and
   * which leaves the reason for the next model change to the agent's own next call. `onCallEnd` hears each
   * tool call as soon as it is written, unless a `stream` rule watches this answer: one that stops it would
   * leave calls already started from an answer that is thrown away.
   */
  const callModel = async (
    agent: Agent,
    context: Context,
    live = false,
    onOverflow?: (error: string) => void,
    quiet = false,
    onCallEnd?: (event: ToolCallEnd) => void,
  ): Promise<AssistantMessage | undefined> => {
    const switches: string[] = [];
    const signal = agent.signal ?? abort.signal;
    const { promise: aborted, resolve: wake } = Promise.withResolvers<undefined>();
    const onAbort = (): void => wake(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    // This call alone can be stopped too: by a `stream` rule that matches what the model is writing.
    const callAbort = new AbortController();
    const relay = (): void => callAbort.abort();
    signal.addEventListener("abort", relay, { once: true });
    if (signal.aborted) relay();
    const { promise: stopped, resolve: stop } = Promise.withResolvers<undefined>();
    let caught: HookRule | undefined;
    const watched = quiet
      ? []
      : hookRules.filter((rule) => rule.when === "stream" && !caughtThisTurn.has(rule.name));
    // A window over the end of what was written, so a long answer is not searched again from its start.
    let written = "";
    const onPiece =
      watched.length === 0
        ? undefined
        : (piece: string): void => {
            if (caught !== undefined) return;
            written = (written + piece).slice(-8_000);
            const rule = watched.find((candidate) => candidate.match?.test(written));
            if (rule === undefined) return;
            caught = rule;
            caughtThisTurn.add(rule.name);
            callAbort.abort();
            stop(undefined);
          };
    if (live) liveText = "";
    const active = agent.model ?? turnModel ?? model;
    const account = accountFor(active, agent.account);
    const why = quiet ? undefined : modelReason;
    if (!quiet) modelReason = undefined;
    let call: ModelCall;
    let message: AssistantMessage | undefined;
    const sentAt = Date.now();
    let firstAt: number | undefined;
    let answeredAt = sentAt;
    try {
      call = llm.call({
        model: active,
        ...(account === undefined ? {} : { accountId: account }),
        context: agent.cacheKey === undefined ? context : { ...context, cacheKey: agent.cacheKey },
        signal: callAbort.signal,
        sessionId: session.sessionId,
        onSwitch: (from: Account, to: Account, reason: string) => {
          switches.push(`Account "${from.label}" hit a limit (${reason}); switched to "${to.label}".`);
        },
        // The destination's thinking support is re-checked by the wire (`thinkingFields`), not here.
        onFallback: (_from: string, _to: string, reason: string) => {
          switches.push(reason);
        },
      });
      void forwardDeltas(
        call,
        agent,
        callAbort.signal,
        live,
        () => {
          firstAt ??= Date.now();
        },
        onPiece,
        watched.length === 0 ? onCallEnd : undefined,
      );
      // The abort wins even if the provider ignores the signal, so stop() never waits on the network.
      message = await Promise.race([call.result(), aborted, stopped]);
      answeredAt = Date.now();
    } catch (error) {
      if (caught !== undefined) {
        agent.caughtBy = caught;
        return undefined;
      }
      if (!signal.aborted && onOverflow !== undefined && isContextOverflow(errorMessage(error)))
        onOverflow(errorMessage(error));
      else if (!signal.aborted && !quiet) report(agent, `The model call failed: ${errorMessage(error)}`);
      return undefined;
    } finally {
      signal.removeEventListener("abort", onAbort);
      signal.removeEventListener("abort", relay);
    }
    if (caught !== undefined) {
      agent.caughtBy = caught;
      return undefined;
    }
    if (message === undefined || message.stopReason === "aborted" || halted()) return undefined;
    sink.raw(JSON.stringify(message));

    const answering = call.account();
    const current = `${message.provider}/${message.model}|${answering?.id ?? ""}`;
    if (agent.model === undefined && current !== lastModel) {
      lastModel = current;
      const reason =
        [why, switches.length > 0 ? switches.join(" ") : undefined].filter(Boolean).join(" ") ||
        (answering === undefined ? undefined : `Account "${answering.label}".`);
      emit({
        kind: "model",
        model: message.model,
        provider: message.provider,
        ...(reason === undefined ? {} : { reason }),
        ...(switches.length > 0 ? { switched: true } : {}),
        ...(answering === undefined ? {} : { accountId: answering.id }),
      });
    }
    // What the model thought, kept for the decision log: helpers' too, tagged with their name.
    const thought = message.content
      .flatMap((block) => (block.type === "thinking" && !block.redacted ? [block.thinking] : []))
      .join("\n\n")
      .trim();
    if (thought !== "")
      emit({
        kind: "thinking",
        text: thought.length > THINKING_CHARS ? `${thought.slice(0, THINKING_CHARS)}\n…` : thought,
        ms: Date.now() - sentAt,
        ...tagOf(agent),
      });
    const { usage } = message;
    if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0 || usage.cost.total > 0) {
      emit({
        kind: "usage",
        ...(agent.name && agent.batchId ? { helper: { name: agent.name, batchId: agent.batchId } } : {}),
        model: message.model,
        provider: message.provider,
        inputTokens: usage.input,
        outputTokens: usage.output,
        cacheReadTokens: usage.cacheRead,
        cacheWriteTokens: usage.cacheWrite,
        costUsd: usage.cost.total,
        costIsEstimate: answering?.kind === "oauth",
        breakdown: contextBreakdown(context),
        ms: answeredAt - sentAt,
        ...(firstAt === undefined ? {} : { firstMs: Math.min(firstAt, answeredAt) - sentAt }),
      });
    }
    if (message.stopReason === "error") {
      const failure = message.errorMessage ?? "";
      if (onOverflow !== undefined && isContextOverflow(failure)) onOverflow(failure);
      else if (!quiet) report(agent, failure || "The model call failed.");
      return undefined;
    }
    // The main agent's answer calls are what the cache holds and the next turn reads back.
    if (live && agent.name === undefined) {
      answeredBy = answering;
      cachePrices = { ...cachePrices, ...pricesOf(usage) };
      cached = {
        context,
        model: `${message.provider}/${message.model}`,
        ...(answering === undefined ? {} : { accountId: answering.id }),
        sentAt,
        promptTokens: promptTokens(usage),
        ttlMs: ttlOf(usage, cached?.ttlMs ?? SHORT_TTL_MS),
        ...cachePrices,
      };
      refreshes = 0;
      refreshFailed = false;
    }
    return message;
  };

  /** A model's entry in the model list, read once per model; undefined when the list does not have it. */
  const modelInfo = (ref: string): Promise<ModelInfo | undefined> => {
    let info = infos.get(ref);
    if (info === undefined) {
      info = llm
        .models()
        .then((models) => models.find((candidate) => candidate.ref === ref))
        .catch(() => undefined);
      infos.set(ref, info);
    }
    return info;
  };

  /**
   * Records the level `text` is worked at on its user message where it differs from the one in force, so the
   * request's head keeps the conversation's level and the change rides on the message (ADR 0065). A model
   * that takes no per-message change keeps the conversation's level until a compaction or a clear; the log
   * says so.
   */
  const recordEffort = async (text: string, attachments: number): Promise<{ thinking?: ThinkingEffort }> => {
    const ref = turnModel ?? model;
    const info = await modelInfo(ref);
    effort = messageEffort(controls?.thinking, info, text, attachments);
    if (effort === undefined || effort === effortInForce(main.messages)) return {};
    const top = conversationEffort(main.messages) ?? effort;
    const picked = controls?.thinking === "auto" ? `auto picked ${effort}` : `${effort}`;
    sink.raw(
      top === effort
        ? `[thinking] ${picked}`
        : info?.effortChanges
          ? `[thinking] ${picked} from this message on, as a per-message change; the request keeps ${top}`
          : `[thinking] ${picked}, but ${top} stays until the conversation is compacted or cleared: ${ref} cannot change it mid-conversation without being sent the whole conversation again`,
    );
    return { thinking: effort };
  };

  /** The current model's context window, from the model list once per model. */
  const contextWindow = (): Promise<number> => {
    if (session.contextWindow !== undefined) return Promise.resolve(session.contextWindow);
    const ref = turnModel ?? model;
    let size = windows.get(ref);
    if (size === undefined) {
      size = llm
        .models()
        .then((models) => models.find((info) => info.ref === ref)?.contextWindow ?? DEFAULT_CONTEXT_WINDOW)
        .catch(() => DEFAULT_CONTEXT_WINDOW);
      windows.set(ref, size);
    }
    return size;
  };

  /**
   * Rough tokens of the agent's next request: what the provider counted for the latest call plus what was
   * added since (its answer, the tool results); the whole request estimated when there is no count for this
   * conversation (none yet, or it was replaced by a compaction, rewind or clear).
   */
  const pendingTokens = (agent: Agent): number => {
    const { measured, messages } = agent;
    const from = measured === undefined ? -1 : messages.lastIndexOf(measured.after);
    if (measured === undefined || from === -1)
      return estimateContextTokens({
        systemPrompt: agent.system,
        messages,
        tools: agent.tools.map((tool) => tool.definition),
      });
    let tokens = measured.tokens;
    for (let index = from; index < messages.length; index++)
      tokens += estimateMessageTokens(messages[index] as Message);
    return tokens;
  };

  /**
   * The conversation as its summary is written from: on the profile's `summarizer` model when it names one.
   * That model does not share the agent's prompt cache, so it reads the conversation at its own full price.
   */
  const summarizing = (agent: Agent): Agent => {
    const slot = controls?.profile?.summarizer;
    return slot === undefined ? agent : { ...agent, model: slot };
  };

  /**
   * The thinking a request of `agent` sends on top: the conversation's level, which a later change leaves in
   * place (ADR 0065); the message's own where the conversation recorded none (a helper's).
   */
  const thinkingOf = (agent: Agent): { thinking?: ThinkingEffort } => {
    const level = conversationEffort(agent.messages) ?? effort;
    return level === undefined ? {} : { thinking: level };
  };

  /**
   * The summary of `agent.messages` before `cut`. First the provider's own compaction where its route offers
   * one on the conversation's model (ADR 0066): one call on the older part, which it reads from its prompt
   * cache, answered with a compaction block. Otherwise, or when that brings no block, as the conversation's own
   * next message, so the provider reads the conversation from its prompt cache (same system prompt, tools,
   * model and thinking as the agent's calls), then, when the draft fails the term checks (`missingTerms`,
   * `unsupportedTerms`), checked once more against the conversation it can still read: the model corrects
   * what its draft got wrong or left out. When the first answer has no text, from a transcript on a fresh
   * prompt, as before; at once when the conversation `overflowed` the window (the cached prefix would too).
   */
  const summarize = async (
    agent: Agent,
    cut: number,
    window: number,
    overflowed: boolean,
    quiet = false,
  ): Promise<Summary | undefined> => {
    const onPrefix = (messages: Message[], compaction?: Context["compaction"]) =>
      callModel(
        agent,
        // The draft and its check read the agent's cached prefix; what they add only the check reads again.
        {
          ...requestOf(agent),
          messages,
          cacheLifetime: "short",
          ...(compaction === undefined ? {} : { compaction }),
        },
        false,
        undefined,
        // A failed compaction request is not reported: the summary is written as text instead.
        quiet || compaction !== undefined,
      );
    // Not on a profile's summarizer model: only the model that wrote a compaction block reads it back.
    if (
      controls?.profile?.summarizer === undefined &&
      llm.remoteCompaction?.(agent.model ?? turnModel ?? model) === true
    ) {
      // Only the older part goes: the server summarises all it is sent, and the kept part follows the block.
      const answer = await onPrefix(agent.messages.slice(0, cut), {
        instructions: REMOTE_SUMMARY_INSTRUCTIONS,
      });
      if (halted()) return undefined;
      const block = answer?.content.find((candidate) => candidate.type === "compaction");
      if (answer !== undefined && block !== undefined) return { ...answer, content: [block] };
    }
    const asked: Message[] = [
      ...agent.messages,
      { role: "user", content: prefixSummaryRequest(agent.messages[cut]), timestamp: Date.now() },
    ];
    const draft = overflowed ? undefined : await onPrefix(asked);
    if (halted()) return undefined;
    const text = draft === undefined ? "" : textOf(draft);
    if (draft !== undefined && text !== "") {
      // A draft that also called a tool cannot be answered without running it: it stands as it is.
      if (draft.content.some((block) => block.type === "toolCall")) return text;
      // A draft that names every term the older part named, and none it did not, stands without a check.
      if (
        missingTerms(withoutReminders(agent.messages.slice(0, cut)), text).length === 0 &&
        unsupportedTerms(agent.messages, text).length === 0
      )
        return text;
      const review = await onPrefix([
        ...asked,
        draft,
        { role: "user", content: SUMMARY_REVIEW_REQUEST, timestamp: Date.now() },
      ]);
      if (halted()) return undefined;
      const checked = review === undefined ? "" : textOf(review);
      return checked !== "" ? checked : text;
    }
    const fresh = await callModel(
      agent,
      {
        // A transcript on a fresh prompt is sent once: a cache entry would be written and never read.
        cacheLifetime: "none",
        systemPrompt: SUMMARY_SYSTEM_PROMPT,
        // About four characters per token: the transcript may fill half the window.
        messages: [
          {
            role: "user",
            content: summaryRequest(transcript(withoutReminders(agent.messages.slice(0, cut)), window * 2)),
            timestamp: Date.now(),
          },
        ],
      },
      false,
      undefined,
      quiet,
    );
    return fresh === undefined ? undefined : textOf(fresh);
  };

  /**
   * Starts writing the summary of the agent's older part in the background, the same way a compaction at the
   * threshold would (`summarize` on the conversation's cached prefix), without reporting a failure: the
   * compaction at the threshold then falls back to writing it itself. One at a time per conversation.
   */
  const prepareSummary = (agent: Agent, window: number): void => {
    if (agent.prepared !== undefined && stillFits(agent.prepared, agent.messages)) return;
    const cut = compactionCut(agent.messages, keepTokens(window));
    const kept = cut === undefined ? undefined : agent.messages[cut];
    if (cut === undefined || cut < 1 || kept === undefined || halted()) return;
    // The summary reads the conversation as it is now; later messages are kept word for word after it.
    const snapshot: Agent = { ...summarizing(agent), messages: [...agent.messages] };
    agent.prepared = {
      older: agent.messages.slice(0, cut),
      kept,
      summary: summarize(snapshot, cut, window, false, true).then(
        (text) => (text === "" ? undefined : text),
        () => undefined,
      ),
    };
  };

  /** The background summary of the agent's conversation, once ready, while it still fits; else undefined. */
  const preparedSummary = async (agent: Agent): Promise<{ cut: number; summary: Summary } | undefined> => {
    const { prepared } = agent;
    agent.prepared = undefined;
    if (prepared === undefined || !stillFits(prepared, agent.messages)) return undefined;
    const summary = await prepared.summary;
    // The conversation may have been rewritten while the summary was still being written.
    if (summary === undefined || !stillFits(prepared, agent.messages)) return undefined;
    return { cut: prepared.older.length, summary };
  };

  /**
   * Replaces the agent's older messages with a summary the model writes; on failure the conversation stays.
   * `requested`: the user asked for it between turns, so everything before their latest message goes (or
   * more, when that exchange alone is large; a single small exchange is left as it is). `idle`: the
   * conversation waits and its prompt cache is about to expire (ADR 0028): it is brought well under
   * `IDLE_COMPACT_TOKENS`, so the next message starts small. `overflow`: the provider refused the
   * conversation as too long; like `auto`, but the summary is written from a transcript.
   */
  const compact = async (
    agent: Agent,
    tokens: number,
    mode: "auto" | "requested" | "idle" | "overflow" = "auto",
  ): Promise<CompactOutcome> => {
    const requested = mode === "requested";
    const window = await contextWindow();
    const keep = mode === "idle" ? Math.min(keepTokens(window), IDLE_COMPACT_TOKENS / 4) : keepTokens(window);
    const fits = compactionCut(agent.messages, keep);
    const lastUser = agent.messages.findLastIndex((message) => message.role === "user");
    const cut = !requested
      ? fits
      : lastUser >= 1
        ? Math.max(lastUser, fits ?? 0)
        : estimateConversationTokens(agent.messages) > keep
          ? fits
          : undefined;
    if (cut === undefined || cut < 1) return "nothing";
    // Large old tool results go to the archive first; when that frees enough, nothing is summarised.
    if (!requested) {
      const enough =
        mode === "idle" ? IDLE_COMPACT_TOKENS * PRUNED_ENOUGH : compactThreshold(window) * PRUNED_ENOUGH;
      const pruned = pruneToolResults(agent.messages, archive, session.sessionId);
      if (pruned !== undefined && tokens - pruned.removedChars / 4 < enough) {
        agent.messages = pruned.messages;
        agent.measured = undefined;
        agent.reads.reset();
        // Archived results may have carried path rules: they come back when their files are touched again.
        agent.pathRules?.clear();
        if (agent.name === undefined) research.reset();
        if (agent.name === undefined) cached = undefined;
        if (agent.name === undefined)
          sink.conversation?.({ kind: "compacted", messages: [...agent.messages] });
        emit({
          kind: "compacted",
          messages: pruned.count,
          tokens,
          ...(mode === "idle" ? { idle: true } : {}),
          ...tagOf(agent),
        });
        return "compacted";
      }
    }
    // A summary prepared in the background for this same conversation is put in place without waiting for a
    // new one; when there is none, or it failed, the summary is written now as before.
    const ready = mode === "auto" || mode === "overflow" ? await preparedSummary(agent) : undefined;
    if (halted()) return "failed";
    const at = ready?.cut ?? cut;
    const older = agent.messages.slice(0, at);
    const summary = ready?.summary ?? (await summarize(summarizing(agent), cut, window, mode === "overflow"));
    if (summary === undefined) return "failed";
    if (summary === "") {
      report(agent, "The summary for compaction came back empty; the conversation goes on uncompacted.");
      return "failed";
    }
    const plan = agent.name === undefined && todo.items().length > 0 ? renderTodo(todo.items()) : undefined;
    const notes = agent.name === undefined && notebookText !== "" ? notebookText : undefined;
    // The summarised part stays word for word in the archive; the terms it forgot and the user's words stay
    // too, and what it names that the conversation never said is marked as possibly wrong.
    const archiveId = archive.put(session.sessionId, older);
    // The fixed memory block sat in the first message; a summary may drop it, so it comes back whole.
    const pinned =
      agent.name === undefined && session.memory?.pinned
        ? pinnedBlock(await session.memory.pinned().catch(() => []))
        : undefined;
    // The summarised messages carried the context reminders: the summary tells all of it again (ADR 0062).
    if (agent.name === undefined) await prepare();
    const surrounding = agent.name === undefined ? surroundings({ all: true }) : undefined;
    // The user's words without the loop's reminders: the summary quotes what they wrote.
    const said = withoutReminders(older);
    // An encrypted compaction has no text: every term the older part named is then listed after it.
    const readable = summaryText(summary);
    agent.measured = undefined;
    // The new head is sent anyway: the thinking level in force becomes the conversation's (ADR 0065).
    const level = effortInForce(agent.messages);
    agent.messages = restartEffort(
      compactedMessages(summary, said, agent.messages.slice(at), plan, notes, {
        rules: [...(agent.pathRules?.values() ?? [])].map(
          (rule) => `${ruleNote(rule)}\n(It applies to ${rule.paths.join(", ")}.)`,
        ),
        ...(pinned === undefined ? {} : { pinned }),
        ...(surrounding?.text === undefined ? {} : { reminder: surrounding.text }),
        archiveId,
        terms: missingTerms(said, readable),
        unsupported: unsupportedTerms(agent.messages, readable),
        userWords: userWords(said),
      }),
      level,
    );
    if (surrounding !== undefined) tell(surrounding.told);
    agent.reads.reset();
    // The path rules met stay: the summary message carries them.
    if (agent.name === undefined) research.reset();
    if (agent.name === undefined) cached = undefined;
    if (agent.name === undefined) sink.conversation?.({ kind: "compacted", messages: [...agent.messages] });
    emit({
      kind: "compacted",
      messages: older.length,
      tokens,
      ...(requested ? { requested } : {}),
      ...(mode === "idle" ? { idle: true } : {}),
      ...tagOf(agent),
    });
    return "compacted";
  };

  /**
   * Whether the provider's prompt cache of the agent's conversation has expired, so rewriting any of it costs
   * nothing more. The main agent knows when its latest request (or keep-warm refresh) was sent and how long
   * its entry lives; otherwise the latest answer's time with the longest lifetime a provider gives.
   */
  const cacheExpired = (agent: Agent): boolean => {
    const now = Date.now();
    if (agent.name === undefined && cached !== undefined) return now >= cached.sentAt + cached.ttlMs;
    const answered = agent.messages.findLast((message) => message.role === "assistant");
    return answered === undefined || now >= answered.timestamp + LONG_TTL_MS;
  };

  /**
   * Before every model call, tool results a later one replaced or repeated become stubs, where the prompt
   * cache allows it (`pruneStaleResults`). The re-read guard forgets them, the owner's rules they carried
   * are told again on the next touch, and the estimate of the next prompt drops by what they freed.
   */
  const pruneStale = (agent: Agent): void => {
    const done = pruneStaleResults(agent.messages, archive, session.sessionId, cacheExpired(agent));
    if (done === undefined) return;
    const { measured } = agent;
    // The provider counted the pruned results the measured call carried; later ones are estimated anew.
    const counted = measured === undefined ? -1 : agent.messages.lastIndexOf(measured.after);
    let freed = 0;
    for (const { index, original, tokens } of done.pruned) {
      if (index < counted) freed += tokens;
      const text = original.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
      for (const rule of agent.pathRules?.values() ?? [])
        if (text.includes(ruleNote(rule))) agent.pathRules?.delete(rule.name);
    }
    if (measured !== undefined && counted !== -1)
      agent.measured = { ...measured, tokens: measured.tokens - freed };
    agent.messages = done.messages;
    agent.reads.forget(new Set(done.pruned.map(({ original }) => original.toolCallId)));
    if (agent.name === undefined)
      sink.conversation?.({
        kind: "pruned",
        results: done.pruned.map(({ original, stub }) => ({ toolCallId: original.toolCallId, text: stub })),
      });
    const total = done.pruned.reduce((sum, { tokens }) => sum + tokens, 0);
    sink.raw(`[prune] ${done.pruned.length} stale tool results became stubs, about ${total} tokens freed`);
  };

  /** Adds a message to the agent's conversation; the main agent's changes are reported for storage. */
  const keep = (agent: Agent, message: Message): void => {
    agent.messages.push(message);
    if (agent.name === undefined) sink.conversation?.({ kind: "message", message });
  };

  /** The user's text with what the model must be told first (`notices`) in front. */
  const withNotices = (text: string): string => {
    if (notices.length === 0) return text;
    const told = notices.splice(0).join("\n");
    // A picture alone has no words to follow what it is told.
    return text === "" ? told : `${told}\n\n${text}`;
  };

  /**
   * The context reminder for what changed in the main agent's surroundings since the conversation last heard
   * (everything with `all`, for a summary that replaces the earlier reminders), and what it has been told
   * once the reminder is sent (`tell`). These never change the system prompt (ADR 0062). The working
   * directory is told once its rules and skills are loaded (`prepare`); `topic` asks for a chat's topic
   * while it has none, at a message of the user's own.
   */
  const surroundings = (options: {
    all?: boolean;
    topic?: boolean;
  }): { text: string | undefined; told: ToldContext } => {
    if (consulting) return { text: undefined, told };
    const all = options.all === true;
    const here = folder?.cwd === cwd ? folder : undefined;
    const profile = controls?.profile;
    const key = profileKey(profile);
    const mode: ApprovalMode = planning() ? "plan" : controls?.approvals === "yolo" ? "yolo" : "ask";
    const next: ToldContext = {
      root: told.root,
      ...(here !== undefined ? { cwd: here.cwd } : told.cwd === undefined ? {} : { cwd: told.cwd }),
      date: dateOf(now()),
      mode,
      ...(key === "" ? {} : { profile: key }),
    };
    const parts: ReminderParts = {};
    if (next.cwd !== undefined && (all || next.cwd !== told.cwd)) {
      parts.cwd = next.cwd;
      // Away from the folder the system prompt was built in, that folder's rules and skills hold; back
      // there, the system prompt's apply again.
      if (here !== undefined && here.cwd !== told.root) parts.folder = here.context;
      else if (!all && told.cwd !== undefined && told.cwd !== told.root) parts.folder = null;
    }
    if (all || next.date !== told.date) parts.date = next.date;
    if (all || next.mode !== told.mode) parts.mode = mode;
    if ((next.profile ?? "") !== (told.profile ?? "") || (all && profile !== undefined))
      parts.profile = profile ?? null;
    const topic =
      options.topic && session.topic
        ? topicReminder(
            session.topic,
            callFor(
              "chat_topic",
              '{"topic": "…"}',
              !main.tools.some((tool) => tool.definition.name === "chat_topic"),
            ),
          )
        : undefined;
    if (topic !== undefined) parts.topic = topic;
    return { text: contextReminder(parts), told: next };
  };

  /** The conversation has been told `next` (`surroundings`): journaled for a restored session. */
  const tell = (next: ToldContext): void => {
    if (
      next.root === told.root &&
      next.cwd === told.cwd &&
      next.date === told.date &&
      next.mode === told.mode &&
      next.profile === told.profile
    )
      return;
    told = next;
    sink.conversation?.({ kind: "reminded", told });
  };

  /** Adds the user's steering messages to the main agent's conversation; false when there were none. */
  const deliverSteering = (agent: Agent): boolean => {
    if (steering.length === 0) return false;
    for (const message of steering.splice(0)) {
      if (message.id !== undefined && !stopping && !ended) sink.delivered?.(message.id);
      // A steer that changes the approval mode changes it for the rest of this turn's calls.
      if (message.controls?.approvals !== undefined && message.controls.approvals !== controls?.approvals)
        controls = { ...controls, approvals: message.controls.approvals };
      // The steer carries what changed meanwhile (that mode, a new day) in front of it.
      if (agent.name === undefined) {
        const reminder = surroundings({});
        tell(reminder.told);
        if (reminder.text !== undefined) notices.unshift(reminder.text);
      }
      if (message.fromLoop !== true) cycle.asks.push(message.text);
      // What the user adds mid-turn joins the plan instead of passing as a side note (omp steers the same way).
      const text =
        planSettings().enabled && message.fromLoop !== true
          ? `${message.text}\n\n${STEER_TO_PLAN}`
          : message.text;
      keep(agent, {
        role: "user",
        content: userContent(withNotices(text), message.attachments),
        timestamp: Date.now(),
      });
    }
    return true;
  };

  /** Calls that change nothing and ask nobody may run next to each other (read tier, no blocker). */
  const concurrent = (agent: Agent, call: ToolCall, blockers: ReadonlyMap<string, string>): boolean =>
    !blockers.has(call.id) &&
    !Object.hasOwn(SEQUENTIAL_READS, call.name) &&
    toolOf(agent, call.name)?.tier === "read";

  /**
   * The file a `write` or `edit` changes when it may run beside other file changes, else undefined: the
   * turn's mode lets file changes through unasked, the advisor did not object, and it is the tool itself,
   * not a mounted or wrapped one. Two of them are independent when neither file is the other or inside it.
   */
  const parallelChange = (
    agent: Agent,
    call: ToolCall,
    blockers: ReadonlyMap<string, string>,
  ): string | undefined => {
    if (session.parallelChanges === false || planning() || blockers.has(call.id)) return undefined;
    if (!Object.hasOwn(PARALLEL_CHANGES, call.name) || toolOf(agent, call.name)?.tier !== "write")
      return undefined;
    if (needsApproval("write", controls?.approvals ?? "always-ask")) return undefined;
    const path = call.arguments.path;
    if (typeof path !== "string" || path.trim() === "") return undefined;
    const absolute = absolutePath(cwd, path).replace(/[\\/]+$/, "");
    return process.platform === "win32" || process.platform === "darwin" ? absolute.toLowerCase() : absolute;
  };

  /**
   * The turn profile's advisor reads the conversation and the calls about to change something (by the
   * tool's tier) before they run. Every finding goes to the timeline; returns the blockers by call id
   * (a blocker that names no call stands against all of them). Without an advisor, or when it fails, none;
   * a failure is reported once per turn so nobody believes the calls were reviewed.
   */
  const consultAdvisor = async (agent: Agent, calls: readonly ToolCall[]): Promise<Map<string, string>> => {
    const blockers = new Map<string, string>();
    const advisor = controls?.profile?.advisor;
    if (advisor === undefined) return blockers;
    const risky = calls.filter((call) => {
      const tier = toolOf(agent, call.name)?.tier;
      return tier === "write" || tier === "exec";
    });
    if (risky.length === 0) return blockers;
    const { advice, error } = await advise({
      llm,
      model: advisor,
      sessionId: session.sessionId,
      messages: agent.messages,
      calls: risky,
      signal: abort.signal,
    });
    if (error !== undefined && !advisorFailed) {
      advisorFailed = true;
      const reason = error.replace(/\.+$/, "");
      report(agent, `The advisor (${advisor}) could not review: ${reason}; calls ran without review.`);
    }
    for (const { level, text, callId } of advice) {
      const eventId = callId === undefined || agent.name === undefined ? callId : `${agent.name}:${callId}`;
      emit({
        kind: "advice",
        level,
        text,
        ...(eventId === undefined ? {} : { callId: eventId }),
        ...tagOf(agent),
      });
      if (level !== "blocker") continue;
      for (const call of risky) {
        if (callId !== undefined && call.id !== callId) continue;
        const earlier = blockers.get(call.id);
        blockers.set(call.id, earlier === undefined ? text : `${earlier} ${text}`);
      }
    }
    return blockers;
  };

  /**
   * Model calls and tool calls until the model answers without tools, an error, or stop.
   * Returns the final answer's text; undefined when the turn ended without one.
   */
  const runTurn = async (agent: Agent): Promise<string | undefined> => {
    // Answers in a row the output limit cut off; the next whole answer starts the count again.
    let cutOffs = 0;
    for (;;) {
      const live = agent.name === undefined;
      pruneStale(agent);
      // What this call would carry, the tool results just added included: past the threshold it compacts
      // first, instead of finding out from the provider's refusal.
      if (!agent.compactStuck) {
        const tokens = pendingTokens(agent);
        const window = await contextWindow();
        const threshold = compactThreshold(window);
        if (tokens > threshold) {
          const outcome = await compact(agent, tokens);
          if (halted()) return undefined;
          if (outcome !== "compacted" || pendingTokens(agent) >= tokens) agent.compactStuck = true;
        } else if (live && session.prepareSummary !== false && tokens > threshold * PREPARE_AT) {
          // Near the threshold the main agent's summary is written beside its work, not in its way.
          prepareSummary(agent, window);
        }
      }
      let overflow: string | undefined;
      const onOverflow = (error: string): void => {
        overflow = error;
      };
      // The answer's leading reads start as soon as each call is written, before the answer ends; every
      // other call waits for the whole answer, as before. Results still go back in the model's order.
      const early = new Map<string, Promise<ToolResultMessage>>();
      const answer = Promise.withResolvers<string | undefined>();
      /** Text of the answer's blocks before this one went to the timeline already, ahead of its calls. */
      let spoken = 0;
      let streaming = true;
      const startEarly = (event: ToolCallEnd): void => {
        if (!streaming || halted() || (agent.name === undefined && steering.length > 0)) return;
        // A helper's last budgeted call: its calls are refused once the answer is in (HELPER_BUDGET_SPENT).
        if (agent.callsLeft !== undefined && agent.callsLeft <= 1) return;
        // Only a run of reads at the start: a read after a change must see what the change did.
        const before = event.partial.content.slice(0, event.contentIndex);
        if (before.some((block) => block.type === "toolCall" && !early.has(block.id))) return;
        if (event.toolCall.argumentsError !== undefined) return;
        const call = unwrapCall(event.toolCall, (name) => toolOf(agent, name) !== undefined);
        // A program's own calls may change anything (code mode): it waits like a change.
        if (call.name === CODE_TOOL || !concurrent(agent, call, NO_BLOCKERS)) return;
        if (early.size === 0 && agent.name === undefined) {
          // What the model said before its first call stays in front of that call on the timeline.
          const said = textOf(event.partial, 0, event.contentIndex);
          if (said !== "") emit({ kind: "message", role: "assistant", text: said });
          spoken = event.contentIndex;
        }
        streamed.set(call, answer.promise);
        early.set(call.id, executeToolCall(agent, call, undefined, undefined));
      };
      /** The answer is not acted on: calls already started end first, a change among them refused. */
      const dropEarly = async (): Promise<void> => {
        answer.resolve(halted() ? stoppedOutput() : ANSWER_DROPPED);
        await Promise.allSettled(early.values());
      };
      let message = await callModel(agent, requestOf(agent), live, onOverflow, false, startEarly);
      // From here the loop runs the answer's calls itself; a late stream event starts nothing more.
      streaming = false;
      if (overflow !== undefined && !halted()) {
        // Refused as too long: old results to the archive, else a summary, then the same call once more.
        const window = await contextWindow();
        const refused = overflow;
        overflow = undefined;
        const outcome = await compact(agent, Math.max(pendingTokens(agent), window), "overflow");
        if (halted()) return undefined;
        if (outcome === "compacted") message = await callModel(agent, requestOf(agent), live, onOverflow);
        if (outcome !== "compacted" || overflow !== undefined) {
          report(
            agent,
            `The conversation does not fit the model's context window${outcome === "compacted" ? ", even after compacting it" : ", and compacting it freed nothing"}: ${overflow ?? refused}`,
          );
          message = undefined;
        }
      }
      if (message === undefined) {
        await dropEarly();
        // A `stream` rule stopped the answer while it was written: it is thrown away and asked again with
        // the rule in front. Each rule does this once per turn, so it cannot loop.
        const caught = agent.caughtBy;
        agent.caughtBy = undefined;
        if (caught !== undefined && !halted()) {
          sink.raw(`[rule ${caught.name}] stopped an answer while it was written; asking again`);
          keep(agent, {
            role: "user",
            content: `[Vidar] The owner's rule "${caught.name}" stopped your answer while you were writing it. Write it again, following the rule:\n${caught.text}`,
            timestamp: Date.now(),
          });
          continue;
        }
        // A stopped answer stays as far as it got, as plain text: the user saw it, the model should too.
        const partial = liveText.trim();
        if (live && interrupting && partial !== "") keep(agent, plainAssistant(partial, Date.now()));
        return undefined;
      }
      keep(agent, message);
      const tokens = promptTokens(message.usage);
      if (agent.name === undefined) lastPromptTokens = tokens;
      // A provider that reports no usage leaves the next estimate to the whole conversation.
      agent.measured = tokens > 0 ? { tokens, after: message } : undefined;
      const text = textOf(message);
      // A helper's text goes back to the agent that started it, not to the user.
      const unsaid = spoken === 0 ? text : textOf(message, spoken);
      if (unsaid !== "" && agent.name === undefined)
        emit({ kind: "message", role: "assistant", text: unsaid });
      // Partial output is visible to the user in the main conversation, never a completed prerequisite.
      if (!live && message.stopReason === "length") {
        await dropEarly();
        throw new Error("The helper hit its output limit before completing the assignment.");
      }
      // A call_tool call runs as the mounted tool it names, so every check below sees that tool (ADR 0028).
      const toolCalls = message.content
        .filter((block): block is ToolCall => block.type === "toolCall")
        .map((call) => unwrapCall(call, (name) => toolOf(agent, name) !== undefined));
      const steerable = agent.name === undefined;
      // A helper past its budget: this answer's calls are refused, and the one after it must be the answer.
      if (agent.callsLeft !== undefined && --agent.callsLeft < 0 && toolCalls.length > 0)
        throw new Error(`The helper made its ${HELPER_CALLS} model calls and still did not answer.`);
      const spent = (agent.callsLeft ?? 1) <= 0;
      const cut = message.stopReason === "length";
      cutOffs = cut ? cutOffs + 1 : 0;
      if (cut && toolCalls.length === 0) {
        // Cut off mid-answer: it goes on where it stopped, or with what the user sent meanwhile.
        if (cutOffs <= MAX_OUTPUT_CONTINUES && !halted()) {
          if (!(steerable && deliverSteering(agent)))
            keep(agent, { role: "user", content: CONTINUE_AFTER_CUT, timestamp: Date.now() });
          continue;
        }
        const limit = message.usage.output > 0 ? ` (${message.usage.output} tokens)` : "";
        report(
          agent,
          `The model hit its output limit${limit} ${cutOffs} times in a row; its answer is cut off.`,
        );
      }
      if (toolCalls.length === 0) {
        // A message the user sent while the model answered goes on in the same turn.
        if (steerable && deliverSteering(agent)) continue;
        // Steps of the plan still open: the turn goes on with a reminder (omp's stop-time todo reminder).
        // A plan-mode turn ends with its plan open on purpose: the owner approves it first.
        const reminder =
          steerable && !halted() && !planning() ? planGuard.stop(todo.items(), text) : undefined;
        if (reminder !== undefined) {
          emit({ kind: "plan_reminder", open: reminder.open, attempt: reminder.attempt, max: reminder.max });
          keep(agent, { role: "user", content: reminder.text, timestamp: Date.now() });
          continue;
        }
        // The plan is closed: the completion review compares it with what the owner asked (ADR 0041 §5).
        const gaps = steerable && !halted() && !planning() ? await completionReview(agent, text) : undefined;
        if (gaps !== undefined) {
          keep(agent, { role: "user", content: gaps, timestamp: Date.now() });
          continue;
        }
        return text;
      }
      const blockers = await consultAdvisor(agent, toolCalls);
      if (halted()) {
        await dropEarly();
        return undefined;
      }
      answer.resolve(steerable && steering.length > 0 ? SKIPPED_BY_STEER : undefined);
      for (let index = 0; index < toolCalls.length; ) {
        if (steerable && steering.length > 0) {
          // The user spoke after the model planned these calls: they do not run, the model reads it first.
          // A call already started from the stream keeps its real result.
          for (const call of toolCalls.slice(index)) {
            keep(
              agent,
              await (early.get(call.id) ?? executeToolCall(agent, call, undefined, SKIPPED_BY_STEER)),
            );
          }
          break;
        }
        // A run of consecutive reads goes at once, and so does a run of file changes on independent files;
        // anything else alone, in the model's order. Reads and changes never share a run.
        let end = index + 1;
        const first = toolCalls[index] as ToolCall;
        if (concurrent(agent, first, blockers)) {
          while (end < toolCalls.length && concurrent(agent, toolCalls[end] as ToolCall, blockers)) end++;
        } else {
          const target = parallelChange(agent, first, blockers);
          const targets = target === undefined ? [] : [target];
          while (target !== undefined && end < toolCalls.length) {
            const next = parallelChange(agent, toolCalls[end] as ToolCall, blockers);
            if (next === undefined || targets.some((taken) => related(taken, next))) break;
            targets.push(next);
            end++;
          }
        }
        const batch = toolCalls.slice(index, end);
        index = end;
        const results = await Promise.all(
          batch.map(
            (call) =>
              early.get(call.id) ??
              executeToolCall(
                agent,
                call,
                blockers.get(call.id),
                // The call the model was writing when the output limit cut it has incomplete arguments.
                cut && call === toolCalls.at(-1)
                  ? CUT_CALL
                  : spent
                    ? HELPER_BUDGET_SPENT
                    : // Folding the turn would also fold away the results of calls made next to it.
                      call.name === "rewind" && toolCalls.length > 1
                      ? "Call rewind alone, in a message with no other tool calls."
                      : undefined,
              ),
          ),
        );
        // Results go back in the order the model asked for them, whichever finished first.
        for (const [position, result] of results.entries()) {
          keep(agent, result);
          const call = batch[position];
          if (steerable && call !== undefined) {
            const tier = toolOf(agent, call.name)?.tier;
            planGuard.onToolResult(call.name, !result.isError && tier !== undefined && tier !== "read");
          }
        }
        if (halted()) return undefined;
      }
      if (cut && cutOffs > MAX_OUTPUT_CONTINUES) {
        report(agent, `The model hit its output limit ${cutOffs} times in a row while writing a call.`);
        return undefined;
      }
      // A long stretch of changes without a plan update: a hidden nudge to keep the plan current.
      const nudge = steerable ? planGuard.nudge(todo.items()) : undefined;
      if (nudge !== undefined) keep(agent, { role: "user", content: nudge, timestamp: Date.now() });
      // Only the main agent has the rewind tool; a helper's turn must not take its pending report.
      const folded = agent.name === undefined ? rewindReport : undefined;
      if (agent.name === undefined) rewindReport = undefined;
      // The folded exploration stays word for word in the archive, and the report names it.
      const turnStart = agent.messages.findLastIndex((message) => message.role === "user");
      const explored = folded === undefined ? [] : agent.messages.slice(turnStart + 1);
      const archived = explored.length > 0 ? archive.put(session.sessionId, explored) : undefined;
      const kept =
        folded === undefined
          ? undefined
          : [
              folded,
              ...(archived === undefined
                ? []
                : [`(The exploration is archived as ctx:${archived}; context_get brings it back.)`]),
              ...notesSection(notebookText),
            ].join("\n");
      const rewound = kept === undefined ? undefined : rewoundMessages(agent.messages, kept);
      if (rewound !== undefined) {
        agent.messages = rewound.messages;
        agent.measured = undefined;
        agent.reads.reset();
        agent.pathRules?.clear();
        research.reset();
        sink.conversation?.({ kind: "compacted", messages: [...agent.messages] });
        emit({ kind: "compacted", messages: rewound.removed, tokens });
      }
      if (steerable) deliverSteering(agent);
      // Once per session, a context getting full asks the agent to hand over (ADR 0028).
      if (steerable && session.handover && !handoverAsked && !handedOver && rewound === undefined) {
        if (tokens > handoverThreshold(await contextWindow())) {
          handoverAsked = true;
          const mounted = !main.tools.some((tool) => tool.definition.name === "handover");
          const call = callFor("handover", '{"text": "…"}', mounted);
          keep(agent, { role: "user", content: handoverNudge(call), timestamp: Date.now() });
        }
      }
    }
  };

  /** Rules and skills of the working directory, found once per session and again after a `cd`. */
  const prepare = (): Promise<PromptContext> => {
    const at = cwd;
    promptContext ??= Promise.all([
      findRules(at),
      findSkills(skillRoots(at)),
      consulting ? { rules: [], problems: [] } : loadHooks(at),
    ]).then(([rules, found, hooks]) => {
      manualSkills = found.filter((skill) => skill.manual);
      skills = found.filter((skill) => !skill.manual);
      hookRules = hooks.rules;
      for (const problem of hooks.problems)
        emit({ kind: "error", message: `The rule ${problem.path} is left out: ${problem.error}` });
      const context = { rules, skills };
      folder = { cwd: at, context };
      return context;
    });
    return promptContext;
  };

  /**
   * The rules and skills the system prompt carries: those of `told.root`, the folder the conversation
   * started in, loaded once per session so the prompt stays the same bytes after a `cd` (ADR 0062). A
   * restored conversation that moved builds them from that first folder again, while it still exists.
   */
  const prepareRoot = (): Promise<PromptContext> => {
    rootContext ??=
      told.root === cwd || !existsSync(told.root)
        ? prepare()
        : Promise.all([findRules(told.root), findSkills(skillRoots(told.root))]).then(([rules, found]) => ({
            rules,
            skills: found.filter((skill) => !skill.manual),
          }));
    return rootContext;
  };

  const loadSkill = skillTool(() => skills);
  const explicitSkill = skillTool(() => manualSkills);
  // A helper's long results are cut and archived like the main agent's, so it gets them back the same way.
  const helperArchive = contextGetTool(archive);
  const helperTools = {
    read: [...TOOLS.filter((tool) => tool.tier === "read"), loadSkill, helperArchive],
    write: [...TOOLS, loadSkill, helperArchive],
  };
  /**
   * The tools the turn's profile allows (all without a list); `ask` always stays, and so does `context_get`:
   * whatever the loop cuts short and archives must stay within reach (ADR 0028).
   */
  const allowed = (tools: readonly HarnessTool[]): readonly HarnessTool[] => {
    const names = controls?.profile?.tools;
    if (names === undefined) return tools;
    const always = (name: string): boolean =>
      name === "ask" || name === LOAD_TOOLS || name === CALL_TOOL || name === "context_get";
    return tools.filter((tool) => always(tool.definition.name) || names.includes(tool.definition.name));
  };

  /**
   * Runs one helper of a `task` call. Its system prompt and tools are those of every helper with the same
   * access, so siblings share one cached prefix on the parent's account (ADR 0063); what is its own (name,
   * place, date, task, the tools its task allows) is in its first message.
   */
  const runHelper = async (
    task: HelperTask,
    write: boolean,
    batchId: string,
    signal: AbortSignal,
  ): Promise<string> => {
    // A helper may not do what the turn's profile keeps from the main agent.
    const tools = allowed(write ? helperTools.write : helperTools.read);
    const unknown = task.tools?.filter((name) => !tools.some((tool) => tool.definition.name === name)) ?? [];
    if (unknown.length > 0)
      throw new Error(
        `Unavailable helper tool ${unknown.join(", ")}. Allowed: ${tools.map((tool) => tool.definition.name).join(", ")}.`,
      );
    // A limited helper still reaches what the loop archived of its own results.
    const callable =
      task.tools === undefined || task.tools.length === 0
        ? task.tools
        : [...new Set([...task.tools, "context_get"])];
    const context = await prepare();
    // The level the parent turn picked (`auto` resolved), so a helper never thinks harder than that turn.
    const thinking = effort;
    const helper: Agent = {
      reads: new RereadGuard(),
      name: task.name,
      batchId,
      signal,
      system: helperPrompt(
        tools.includes(loadSkill) ? context : { rules: context.rules, skills: [] },
        tools.some((tool) => tool.tier !== "read") ? "write" : "read",
      ),
      messages: [
        {
          role: "user",
          content: helperBrief({ name: task.name, prompt: task.prompt, tools: callable }, cwd, now()),
          timestamp: Date.now(),
        },
      ],
      cacheKey: `${session.sessionId}:helpers`,
      tools,
      ...(callable === undefined ? {} : { callable: new Set(callable) }),
      callsLeft: HELPER_CALLS,
      ...(thinking === undefined ? {} : { thinking }),
      ...(answeredBy === undefined ? {} : { account: answeredBy }),
      // The profile's helper model, when it names one: a helper starts empty, so it loses no prompt cache.
      ...(controls?.profile?.helpers === undefined ? {} : { model: controls.profile.helpers }),
    };
    const answer = await runTurn(helper);
    if (halted()) throw new Error(stoppedOutput());
    if (signal.aborted) throw new Error(CANCELLED_BY_USER);
    if (!answer) throw new Error("The helper stopped without an answer (see the run's errors).");
    if (answer.length <= HELPER_ANSWER_CHARS) return answer;
    // A long answer costs the main agent its context: the whole of it goes to the archive (ADR 0028).
    const id = archive.put(session.sessionId, [{ role: "user", content: answer, timestamp: Date.now() }]);
    return `${answer.slice(0, HELPER_ANSWER_CHARS)}\n… [The answer goes on for ${answer.length - HELPER_ANSWER_CHARS} more characters, archived word for word as ctx:${id}; context_get brings it back.]`;
  };

  const notebook: Notebook = {
    read: () => notebookText,
    write(text) {
      notebookText = text;
      sink.conversation?.({ kind: "notes", text });
    },
  };

  const consulting = session.mode === "consult";
  const planGuard = new PlanGuard(planSettings);
  const todo = createTodo(
    (items) => {
      planGuard.onPlanChanged();
      if (items.length > 0) cycle.planned = true;
      emit({ kind: "todo", items: [...items] });
    },
    {
      checks: () => gates().checks,
      proof: () => gates().proof,
      pictured: () => cycle.pictured,
    },
  );

  /**
   * The completion review (ADR 0041 §5): once the plan of this message is closed, a model compares it with the
   * owner's words. Its gaps become open steps and the returned reminder sends the agent back to them;
   * undefined lets the turn end. At most `REVIEWS_PER_MESSAGE` times per owner message.
   */
  const completionReview = async (agent: Agent, answer: string): Promise<string | undefined> => {
    if (
      !gates().review ||
      consulting ||
      session.unattended === true ||
      !cycle.planned ||
      cycle.reviews >= REVIEWS_PER_MESSAGE
    )
      return undefined;
    const items = todo.items();
    if (items.length === 0 || items.some(isOpenStep) || awaitingAnswer(answer)) return undefined;
    cycle.reviews++;
    const chatModel = turnModel ?? model;
    const reviewer = controls?.profile?.reviewer ?? controls?.profile?.advisor ?? chatModel;
    const account = accountFor(reviewer, answeredBy);
    const { gaps, error } = await reviewCompletion({
      llm,
      model: reviewer,
      sessionId: session.sessionId,
      ...(account === undefined ? {} : { accountId: account }),
      // On the conversation's model, a side turn on it: its next request, which starts with the bytes of its
      // latest one. Another model has no cache of it and gets the brief alone.
      ...(reviewer === chatModel ? { chat: requestOf(agent) } : {}),
      asks: cycle.asks,
      plan: items,
      changed: cycle.changed,
      signal: abort.signal,
    });
    if (halted()) return undefined;
    if (error !== undefined) {
      emit({ kind: "review", gaps: [], error: `${reviewer}: ${error.replace(/\.+$/, "")}` });
      return undefined;
    }
    emit({ kind: "review", gaps });
    if (gaps.length === 0) return undefined;
    let next = [...items];
    for (const gap of gaps) {
      const step = gap.step === undefined ? undefined : next[gap.step - 1];
      if (gap.kind === "unproven" && step !== undefined) {
        const { proof: _proof, ...rest } = step;
        next = next.with((gap.step ?? 1) - 1, { ...rest, status: "in_progress" });
      } else next.push({ text: gap.text, status: "pending" });
    }
    todo.set(next);
    const lines = gaps.map((gap) =>
      gap.kind === "unproven" ? `- Step ${gap.step}: ${gap.text}` : `- ${gap.text}`,
    );
    return [
      "<system-reminder>",
      "The completion review compared your plan with what the user asked and found:",
      ...lines,
      "",
      "They are open steps of your plan now. Work on them and prove them, or mark one untried or dropped with the reason. Give each new step a check.",
      "</system-reminder>",
    ].join("\n");
  };

  /** Every core tool of the main agent, in the order the model sees them. */
  const allCore: readonly HarnessTool[] = consulting
    ? // An answering session gets read/search tools only: never a consult tool, so it cannot ask in turn.
      TOOLS.filter((tool) => CONSULT_TOOLS.includes(tool.definition.name))
    : [
        ...TOOLS,
        todo.tool,
        artifactTool(emit),
        cdTool({
          get: () => cwd,
          set(path) {
            cwd = path;
            // The next user message's context reminder names the new folder with its rules and skills.
            promptContext = undefined;
            sink.conversation?.({ kind: "directory", cwd: path });
          },
        }),
        askTool(askQuestion),
        taskTool(runHelper, emit),
        codeTool({ call: scriptCall }),
        loadSkill,
        notesTool(notebook),
        contextGetTool(archive),
        ...(session.handover
          ? [
              handoverTool(
                session.handover,
                () => notebookText,
                () => {
                  handedOver = true;
                },
              ),
            ]
          : []),
        rewindTool((report) => {
          rewindReport = report;
        }),
        ...(session.memory ? [memoryTool(session.memory)] : []),
        ...(session.topic ? [topicTool(session.topic)] : []),
      ];
  /** The seldom used core tools: the `more` group (ADR 0064). An answering session has no groups. */
  const seldom = consulting ? [] : allCore.filter((tool) => Object.hasOwn(MORE_TOOLS, tool.definition.name));
  /** Tool groups the session may use besides its core tools (ADR 0028), in a fixed order. */
  const groups: readonly ToolGroup[] = consulting
    ? []
    : [
        ...(seldom.length > 0
          ? [
              group(
                "more",
                `core tools used less often: ${seldom.map((tool) => MORE_TOOLS[tool.definition.name]).join(", ")}`,
                seldom,
                seldom.flatMap((tool) => MORE_RULES[tool.definition.name] ?? []),
              ),
            ]
          : []),
        ...(session.devices
          ? [
              group(
                "devices",
                "the user's ESP field boxes: status, commands, Wi-Fi, arm, camera, firmware, notebooks",
                askingFirst(deviceTools(session.devices), session.devices.ask?.bind(session.devices)),
                DEVICE_RULES,
              ),
            ]
          : []),
        ...(session.peers
          ? [
              group(
                "peers",
                session.peers.tasks
                  ? "the user's other joined computers: consult their agents, hand them tasks and follow them by task id"
                  : "ask the agents of the user's other joined computers",
                peerTools(session.peers),
                session.peers.tasks ? PEER_RULES : [],
              ),
            ]
          : []),
        ...(session.jira
          ? [group("jira", "the user's Jira issues", jiraTools(session.jira), JIRA_RULES)]
          : []),
        ...(session.mail
          ? [
              group(
                "mail",
                "the user's mailboxes: list, search, read, label, move, mark, archive, drafts, send (asks), trash",
                askingFirst(mailTools(session.mail), session.mail.ask?.bind(session.mail)),
                MAIL_RULES,
              ),
            ]
          : []),
        ...(session.github
          ? [
              group(
                "github",
                "GitHub as Vidar's own app: repositories, issues, pull requests, reviews, comments, labels, contributions through pull requests",
                githubTools(session.github),
                GITHUB_RULES,
              ),
            ]
          : []),
        ...(session.agents
          ? [
              group(
                "agents",
                "the user's other agents, device agents and bots",
                agentTools(session.agents),
                AGENT_RULES,
              ),
            ]
          : []),
        ...(session.vidar
          ? [
              group(
                "vidar",
                "the Vidar app itself: its chats, runs, tasks, schedules, inbox, memory, spend and settings; start Vidar's agent in a folder",
                vidarControlTools(session.vidar),
                VIDAR_RULES,
              ),
            ]
          : []),
        ...(session.bot
          ? [group("bot", "this bot's cards, lessons, recipes and goal", botTools(session.bot), BOT_RULES)]
          : []),
        ...(session.tester
          ? [
              group(
                "tester",
                "the tester's test Vidar, the look-only address of the real one, and findings",
                testerTools(session.tester, session.ui),
                TESTER_RULES,
              ),
            ]
          : []),
        ...(session.field
          ? [
              group(
                "field",
                "sites, boxes, incidents, maintenance, work orders, stock, reports",
                fieldTools(session.field),
                FIELD_RULES,
              ),
            ]
          : []),
        ...(session.cad
          ? [
              group(
                "cad",
                "3D parts in the CAD pane: designs, edits, pictures, comments, exports",
                cadTools(session.cad, emit),
                CAD_RULES,
              ),
            ]
          : []),
        ...(session.cad?.boards
          ? [
              group(
                "pcb",
                "circuit boards: schematic, layout, parts, checks, simulation, manufacturing files",
                pcbTools(session.cad.boards, emit),
                PCB_RULES,
              ),
            ]
          : []),
        ...(session.ui
          ? [
              group(
                "ui",
                "web pages in the preview pane: open, look, click, type, pins, widths, recorded flows, dev servers",
                uiTools(session.ui, emit, (width) => {
                  if (cycle.pictured.length < 50) cycle.pictured.push(width);
                }),
                UI_RULES,
              ),
            ]
          : []),
        ...sessionMcpGroups(session.mcp, session.cwd),
      ];
  /**
   * The groups declared for the whole session: all without `toolGroups`; else those it names and those the
   * history called by name. The others stay mounted (`load_tools`, `call_tool`), so the tool list and the
   * system prompt never change mid-session and the prompt cache holds (ADR 0028). MCP servers' groups are
   * always mounted: their tools are the owner's to add and remove at any time (ADR 0051).
   */
  const declared = new Set<ToolGroupName>(
    session.toolGroups === undefined
      ? groups.flatMap(({ name }) => (name.startsWith("mcp_") ? [] : [name]))
      : [...session.toolGroups, ...groupsUsed(session.history ?? [], groups)],
  );
  const mountedGroups = groups.filter(({ name }) => !declared.has(name));
  const onDemand = mountedGroups.length > 0;
  /** The core tools in the tool list; declared groups join them (`mainTools`), a profile may narrow them. */
  const coreTools: readonly HarnessTool[] = [
    ...allCore.filter((tool) => !seldom.includes(tool)),
    ...(onDemand ? [loadToolsTool(mountedGroups), callToolTool(mountedGroups)] : []),
  ];
  const mainTools: readonly HarnessTool[] = [
    ...coreTools,
    ...groups.flatMap((entry) => (declared.has(entry.name) ? entry.tools : [])),
  ];
  const mountedTools: readonly HarnessTool[] = mountedGroups.flatMap((entry) => entry.tools);
  const main: Agent = {
    reads: new RereadGuard(),
    system: "",
    messages: [...(session.history ?? [])],
    tools: mainTools,
    mounted: mountedTools,
  };

  /**
   * The main agent's tools and system prompt for its declared groups and the turn's profile's tool list.
   * `context` is `told.root`'s: nothing in the prompt changes during the conversation (ADR 0062); only a
   * profile that narrows the tools changes the tool list and the feature rules that follow it.
   */
  const applyTools = (context: PromptContext): void => {
    main.tools = allowed(mainTools);
    main.mounted = allowed(mountedTools);
    const tools = main.tools.map((tool) => tool.definition.name);
    main.system = [
      consulting
        ? consultPrompt(cwd, startedAt, context)
        : (session.mode === "chat" ? chatPrompt : systemPrompt)(context, tools),
      ...groups.flatMap((entry) => (declared.has(entry.name) ? entry.rules : [])),
      ...(session.context ? ["", session.context] : []),
    ].join("\n");
  };

  /** Applies the turn's controls: its profile's model and tools; its instructions go in a context reminder. */
  const startTurn = (context: PromptContext, profile: AgentProfile | undefined): void => {
    turnModel = profile?.model !== undefined && profile.model !== model ? profile.model : undefined;
    modelReason = turnModel === undefined ? undefined : `Agent profile "${profile?.name}".`;
    prewalked = false;
    advisorFailed = false;
    rewindReport = undefined;
    applyTools(context);
  };

  /** Ends a turn: when it changed files, its checkpoint goes out so the user can undo them. */
  const closeTurn = async (): Promise<void> => {
    const checkpoint = await checkpoints.endTurn(turn);
    if (checkpoint === undefined) return;
    emit({
      kind: "checkpoint",
      checkpointId: checkpoint.id,
      turn: checkpoint.turn,
      files: checkpoint.files.map(({ path, change, added, removed }) => ({
        path,
        change,
        ...(added === undefined ? {} : { added }),
        ...(removed === undefined ? {} : { removed }),
      })),
    });
  };

  let driving: Promise<void> = Promise.resolve();
  /** The fixed memory block was considered for this session (ADR 0028). */
  let pinnedShown = false;

  /** Cancels the waiting keep-warm refresh or idle compaction. */
  const disarm = (): void => {
    if (maintenance !== undefined) clearTimeout(maintenance);
    maintenance = undefined;
  };

  /**
   * Plans what happens while the conversation waits (ADR 0028), shortly before its cache entry expires: a
   * refresh while keep-warm is on, else an idle compaction when the conversation is large; else nothing.
   */
  const arm = (): void => {
    disarm();
    const request = cached;
    if (request === undefined || status !== "idle" || ended || stopping) return;
    const warming = keepWarmMs > 0 && !refreshFailed;
    if (!warming && request.promptTokens < IDLE_COMPACT_TOKENS) return;
    const at = warming ? refreshAt(request) : Math.max(refreshAt(request), idleSince + IDLE_MIN_MS);
    maintenance = setTimeout(() => void maintain(), Math.max(0, at - Date.now()));
    maintenance.unref?.();
  };

  /** Sends the cached request again without an answer: the cache is read and its lifetime restarts. */
  const refresh = async (request: CachedRequest): Promise<void> => {
    const sentAt = Date.now();
    try {
      const call = llm.call({
        model: request.model,
        // The cache belongs to the account that wrote it: no other account, no fallback model.
        ...(request.accountId === undefined ? {} : { accountId: request.accountId, onlyAccount: true }),
        context: { ...request.context, cacheWarm: true },
        signal: refreshAbort.signal,
        sessionId: session.sessionId,
      });
      const message = await call.result();
      const { usage } = message;
      if (usage.input + usage.cacheRead + usage.cacheWrite > 0)
        emit({
          kind: "usage",
          model: message.model,
          provider: message.provider,
          inputTokens: usage.input,
          outputTokens: usage.output,
          cacheReadTokens: usage.cacheRead,
          cacheWriteTokens: usage.cacheWrite,
          costUsd: usage.cost.total,
          costIsEstimate: call.account()?.kind === "oauth",
          cacheWarm: true,
        });
      // A refresh that failed or found nothing cached ends warming until the next turn, as in omp.
      if (message.stopReason === "error" || usage.cacheRead === 0) {
        refreshFailed = true;
        return;
      }
      if (cached === request) {
        request.sentAt = sentAt;
        refreshes++;
      }
    } catch {
      refreshFailed = true;
    }
  };

  /** Compacts a large waiting conversation while its cache can still be read (`compact`'s idle mode). */
  const compactIdle = async (request: CachedRequest): Promise<void> => {
    setStatus("working");
    const work = async (): Promise<void> => {
      // The summary is asked on the cached conversation, so on the model that answered it.
      turnModel = request.model === model ? undefined : request.model;
      try {
        await compact(main, request.promptTokens, "idle");
      } catch (error) {
        report(main, errorMessage(error));
      } finally {
        turnModel = undefined;
      }
      // Messages sent meanwhile run now, steers first.
      inbox.unshift(...steering.splice(0));
      if (halted()) return;
      if (inbox.length > 0) await drive();
      else setStatus("idle");
    };
    driving = work();
    await driving;
  };

  const maintain = async (): Promise<void> => {
    maintenance = undefined;
    const request = cached;
    if (request === undefined || status !== "idle" || ended || stopping) return;
    const now = Date.now();
    const warming =
      keepWarmMs > 0 &&
      !refreshFailed &&
      now < idleSince + keepWarmMs &&
      now < request.sentAt + request.ttlMs &&
      refreshes < refreshesWorthIt(request);
    if (warming) {
      await refresh(request);
      arm();
      return;
    }
    if (request.promptTokens >= IDLE_COMPACT_TOKENS) await compactIdle(request);
  };

  const drive = async (): Promise<void> => {
    disarm();
    try {
      // A message sent right after an undo must see the restored files.
      await undoing;
      const context = await prepareRoot();
      // A new conversation starts with the fixed memory block, once, in its first message (ADR 0028).
      if (!pinnedShown) {
        pinnedShown = true;
        if (main.messages.length === 0 && session.memory?.pinned) {
          const block = pinnedBlock(await session.memory.pinned().catch(() => []));
          if (block !== undefined) notices.push(block);
        }
      }
      for (let next = inbox.shift(); next !== undefined && !halted(); next = inbox.shift()) {
        turn++;
        controls = next.controls ?? session.controls;
        // The working directory's rules and skills, loaded again when the last turn moved it.
        await prepare();
        startTurn(context, controls?.profile);
        const { text } = next;
        const name = consulting ? undefined : /^\/([a-z\d][\w-]*)(?:\s|$)/i.exec(text)?.[1];
        if (name && manualSkills.some((skill) => skill.name === name)) {
          const loaded = await (await explicitSkill.prepare({ name }, toolContext)).run();
          if (!loaded.ok) throw new Error(loaded.output);
          notices.push(`User-invoked workflow /${name}:\n${loaded.output}`);
        }
        planGuard.resetCycle();
        shadow.turnStarted();
        caughtThisTurn.clear();
        cycle = { asks: [text], changed: [], pictured: [], planned: false, reviews: 0 };
        const firstMessage = !main.messages.some((message) => message.role === "user");
        const firstPlan = consulting
          ? undefined
          : planGuard.firstPlan(text, firstMessage, todo.items(), gates().checks);
        const reminder = surroundings({ topic: true });
        tell(reminder.told);
        if (reminder.text !== undefined) notices.unshift(reminder.text);
        const content = withNotices(firstPlan === undefined ? text : `${text}\n\n${firstPlan}`);
        // A turn stopped mid-tools (or a replayed history) may leave calls without results.
        main.messages = closeOpenToolCalls(main.messages);
        if (next.id !== undefined && !stopping && !ended) sink.delivered?.(next.id);
        const thinking = await recordEffort(text, next.attachments?.length ?? 0);
        keep(main, {
          role: "user",
          content: userContent(content, next.attachments),
          timestamp: Date.now(),
          ...thinking,
        });
        main.compactStuck = undefined;
        try {
          // The folder's picture as the turn starts: its checkpoint then sees the shell's changes too.
          await checkpoints.beginTurn(cwd);
          await runTurn(main);
          // The plan as this message left it, with proof or reason per step: the turn's report (ADR 0041 §4).
          // In plan mode the plan is a proposal the owner approves (ADR 0041 §3).
          if (cycle.planned && !halted() && todo.items().length > 0)
            emit({ kind: planning() ? "plan_proposed" : "plan_report", items: [...todo.items()] });
        } finally {
          // A profile's model and a prewalk hand-off last one turn; setModel's choice is the default.
          turnModel = undefined;
          // Steering the turn ended before reaching (a failed model call) goes on as the next turn.
          inbox.unshift(...steering.splice(0));
          await closeTurn();
        }
      }
      if (!halted()) {
        setStatus("idle");
        idleSince = Date.now();
        arm();
      }
    } catch (error) {
      if (!stopping) {
        emit({ kind: "error", message: errorMessage(error) });
        setStatus("failed", errorMessage(error));
      }
    }
  };

  sink.emit({ kind: "status", status });
  const problem = modelProblem(model);
  let modelOk = problem === undefined;
  if (problem !== undefined) {
    sink.emit({ kind: "error", message: problem });
    setStatus("failed", problem);
  } else if (session.prompt === undefined) {
    setStatus("idle");
  } else {
    inbox.push({ text: session.prompt });
    setStatus("working");
    driving = drive();
  }

  return {
    send(text, turnControls, queue, attachments) {
      if (stopping || ended || !modelOk) return;
      const message: PendingMessage = {
        text,
        ...(turnControls === undefined ? {} : { controls: turnControls }),
        ...(queue === undefined ? {} : { id: queue.id }),
        ...(attachments?.length ? { attachments } : {}),
      };
      if (status === "idle") {
        inbox.push(message);
        setStatus("working");
        driving = drive();
        return;
      }
      // While working a steer waits for the running tool call (a shell command ends for it); anything else
      // for the turn's end.
      if (queue?.mode === "steer") {
        steering.push(message);
        steer.abort();
      } else inbox.push(message);
    },
    cancelTool(callId) {
      const running = runningCalls.get(callId);
      if (running === undefined) return false;
      running.abort();
      return true;
    },
    unqueue(id) {
      for (const waiting of [steering, inbox]) {
        const index = waiting.findIndex((message) => message.id === id);
        if (index === -1) continue;
        waiting.splice(index, 1);
        return true;
      }
      return false;
    },
    answer(approvalId, decision) {
      approvals.get(approvalId)?.(decision);
    },
    reply(questionId, answer) {
      questions.get(questionId)?.(answer);
    },
    async undo(checkpointId) {
      if (status !== "idle")
        throw new Error("Changes can be undone only once the agent has finished its turn.");
      const undoingNow = checkpoints.undo(checkpointId);
      undoing = undoingNow.catch(() => undefined);
      const undone = await undoingNow;
      for (const checkpoint of undone) emit({ kind: "checkpoint_undone", checkpointId: checkpoint.id });
      const files = [...new Set(undone.flatMap((checkpoint) => checkpoint.files.map((file) => file.path)))];
      notices.push(
        `[The user undid your earlier file changes: ${files.join(", ")} are back as they were before. ` +
          "Read them again before relying on what you saw.]",
      );
    },
    async interrupt() {
      if (ended || stopping || interrupting || status === "idle") {
        await driving;
        return;
      }
      interrupting = true;
      // Stop empties the queue; the client puts the dropped texts back in its message box.
      inbox.length = 0;
      steering.length = 0;
      for (const settle of [...approvals.values()]) {
        settle({ allow: false, message: "The user stopped this turn." });
      }
      for (const settle of [...questions.values()]) settle(undefined);
      abort.abort();
      await driving;
      abort = new AbortController();
      interrupting = false;
      setStatus("idle");
      idleSince = Date.now();
      arm();
    },
    setModel(next, nextAccount) {
      // Caches belong to one model and account: the old one's is of no use to the next call.
      if (next.trim() !== model || nextAccount !== accountId) {
        cached = undefined;
        disarm();
      }
      model = next.trim();
      accountId = nextAccount;
      modelOk = MODEL_REF.test(model);
    },
    note(text) {
      notices.push(text);
    },
    keepWarm(ms) {
      keepWarmMs = Math.max(0, ms);
      refreshFailed = false;
      if (status === "idle") arm();
    },
    async compact() {
      if (ended || stopping || !modelOk) throw new Error("This conversation's agent has stopped.");
      if (status !== "idle")
        throw new Error("The conversation can be compacted once the agent's turn is over.");
      disarm();
      setStatus("working");
      let outcome: CompactOutcome = "failed";
      const tokens = lastPromptTokens ?? estimateConversationTokens(main.messages);
      const work = async (): Promise<void> => {
        try {
          outcome = await compact(main, tokens, "requested");
        } catch (error) {
          report(main, errorMessage(error));
        }
        // Messages sent while the summary was written run now, steers first.
        inbox.unshift(...steering.splice(0));
        if (halted()) return;
        if (inbox.length > 0) await drive();
        else setStatus("idle");
      };
      driving = work();
      await driving;
      return outcome;
    },
    clear(options) {
      if (ended || stopping) throw new Error("This conversation's agent has stopped.");
      if (status !== "idle")
        throw new Error("The conversation can be cleared once the agent's turn is over.");
      const removed = main.messages.length;
      const tokens = lastPromptTokens ?? estimateConversationTokens(main.messages);
      cached = undefined;
      disarm();
      main.messages = [];
      main.measured = undefined;
      main.reads.reset();
      main.pathRules?.clear();
      research.reset();
      lastPromptTokens = undefined;
      // A cleared conversation starts like a new one: with the fixed memory block.
      pinnedShown = false;
      notices.length = 0;
      if (options?.keepPlan && todo.items().length > 0)
        notices.push(`[Your plan, kept from before; keep it up to date with the todo tool.]
${renderTodo(todo.items())}`);
      else todo.clear();
      if (notebookText !== "") notebook.write("");
      sink.conversation?.({ kind: "compacted", messages: [] });
      // The next message tells the agent its surroundings again; the system prompt stays as it was.
      told = { root: told.root };
      sink.conversation?.({ kind: "reminded", told });
      emit({ kind: "compacted", messages: removed, tokens, requested: true, cleared: true });
    },
    setPlan(items) {
      if (ended || stopping) throw new Error("This conversation's agent has stopped.");
      todo.set(items);
      const told = `[The user changed your plan in the app. Work from it now; keep it up to date with the todo tool.]
${renderTodo(todo.items())}`;
      if (status === "idle") notices.push(told);
      else steering.push({ text: told, fromLoop: true });
    },
    async stop() {
      if (ended || stopping) {
        await driving;
        return;
      }
      stopping = true;
      disarm();
      refreshAbort.abort();
      for (const settle of [...approvals.values()])
        settle({ allow: false, message: "The turn was stopped." });
      for (const settle of [...questions.values()]) settle(undefined);
      abort.abort();
      await driving;
      ended = true;
      stopping = false;
    },
  };
}

/**
 * What a resumed run's agent reported (`sink.context`) as stored items, or for a run from before those
 * were kept, its messages as plain text.
 */
function resumedItems(resume: RunResume | undefined): ChatHistoryItem[] {
  if (resume === undefined) return [];
  if (resume.context.length > 0) {
    return resume.context.map((payload) => ({ role: "context", text: "", at: "", payload }));
  }
  const at = new Date().toISOString();
  return resume.transcript.map((message) => ({ ...message, at }));
}

/** What a run of the Vidar engine gets beyond its folder and model, decided by the service per run. */
export type RunExtras = Pick<
  AgentStart,
  | "jira"
  | "mail"
  | "github"
  | "memory"
  | "controls"
  | "devices"
  | "agents"
  | "field"
  | "cad"
  | "ui"
  | "mcp"
  | "toolGroups"
  | "archive"
  | "vidar"
  | "planReminders"
  | "gates"
>;

/**
 * `extras` is asked once per run, as it starts (a resumed run too); the service uses it for Jira's tools,
 * the user's memory and the run's profile and approval mode.
 */
export function createVidarEngine(llm: Llm, extras?: (run: RunStart) => RunExtras): Engine {
  return {
    id: "vidar",
    label: "vidar",
    // Accounts are checked per model call; a run without a usable account reports it as an error.
    available: async () => ({ ok: true }),
    refuse: (run) => modelProblem(run.model?.trim() ?? ""),
    start: (run, sink) => {
      const items = resumedItems(run.resume);
      const notes = notesFrom(items);
      const told = toldFrom(items);
      // A resumed run goes on in the folder its agent last moved to, while that folder still exists.
      const moved = directoryFrom(items);
      const {
        jira,
        mail,
        github,
        memory,
        controls,
        devices,
        agents,
        field,
        cad,
        ui,
        mcp,
        toolGroups,
        archive,
        vidar,
        planReminders,
        gates,
      } = extras?.(run) ?? {};
      return startAgent(
        llm,
        {
          sessionId: run.runId,
          cwd: moved !== undefined && existsSync(moved) ? moved : run.cwd,
          model: run.model,
          accountId: run.accountId,
          mode: "run",
          ...(run.idle ? {} : { prompt: run.prompt }),
          history: toModelMessages(items),
          turns: run.resume?.turns ?? 0,
          ...(notes === undefined ? {} : { notes }),
          ...(told === undefined ? {} : { told }),
          ...(jira === undefined ? {} : { jira }),
          ...(mail === undefined ? {} : { mail }),
          ...(github === undefined ? {} : { github }),
          ...(memory === undefined ? {} : { memory }),
          ...(controls === undefined ? {} : { controls }),
          ...(devices === undefined ? {} : { devices }),
          ...(agents === undefined ? {} : { agents }),
          ...(vidar === undefined ? {} : { vidar }),
          ...(field === undefined ? {} : { field }),
          ...(cad === undefined ? {} : { cad }),
          ...(ui === undefined ? {} : { ui }),
          ...(mcp === undefined ? {} : { mcp }),
          ...(toolGroups === undefined ? {} : { toolGroups }),
          ...(archive === undefined ? {} : { archive }),
          ...(planReminders === undefined ? {} : { planReminders }),
          ...(gates === undefined ? {} : { gates }),
          ...(run.unattended ? { unattended: true } : {}),
        },
        {
          emit: (event) => sink.emit(event),
          raw: (line) => sink.raw(line),
          // The service stores the conversation for the run, so a later agent can go on with it.
          conversation: (change) => sink.context?.(change),
          delivered: (id) => sink.delivered?.(id),
          // What the agent writes and thinks, live, for the Agents canvas and the run's view.
          delta: (text) => sink.stream?.("text", text),
          thinking: (text) => sink.stream?.("thinking", text),
        },
      );
    },
  };
}
