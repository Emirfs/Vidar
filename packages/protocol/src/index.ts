/**
 * WebSocket messages between the Vidar service and its clients.
 * This file is the single source of truth: the service and every client import these schemas,
 * and every frame is parsed with them on arrival.
 */
import { z } from "zod";
import {
  AgentProfileDelete,
  AgentProfileSave,
  AgentProfilesList,
  AgentProfilesMessage,
  MemoryChange,
  MemoryClear,
  MemoryDelete,
  MemoryUndo,
  MemoryView,
} from "./agents.ts";
import { ARTIFACT_CHARS, ArtifactSummary } from "./artifacts.ts";
import { Attachments, FILES_SUGGEST_QUERY_MAX } from "./attachments.ts";
import {
  BOARD_REQUESTS,
  BoardIssue,
  BoardView,
  LibraryPart,
  PART_REQUESTS,
  PartHit,
  PartSources,
  SimulationResult,
} from "./boards.ts";
import { Bot, BotDraft, BotHours, BotView, GoalCriteria, GoalTemplate } from "./bots.ts";
import { AgentGraph, AgentStreamMessage } from "./canvas.ts";
import {
  BuildMode,
  ChatControls,
  ChatMessage,
  ChatSummary,
  LastAnswer,
  LiveTurn,
  ThinkingEffort,
} from "./chats.ts";
import {
  CommandRule,
  CommandRulesSet,
  GatesSet,
  GatesView,
  HelperView,
  LayoutSnapshotRestore,
  LayoutSnapshotView,
  LayoutTemplateApply,
  LayoutTemplateDelete,
  LayoutTemplateExport,
  LayoutTemplateMessage,
  LayoutTemplateSave,
  LayoutTemplateView,
  PlanRemindersSet,
  PlanRemindersView,
  QuickAction,
  QuickActionDelete,
  QuickActionSave,
  StatusWidgetSet,
  StatusWidgetView,
} from "./conveniences.ts";
import {
  CadCallMessage,
  CadView,
  DESIGN_REQUESTS,
  DesignComment,
  DesignDetail,
  DesignSummary,
} from "./designs.ts";
import {
  DeviceAdd,
  DeviceAgentSet,
  DeviceCamera,
  DeviceCameraSnapshot,
  DeviceCamerasSet,
  DeviceChat,
  DeviceCommand,
  DeviceEventMessage,
  DeviceFirmware,
  DeviceFirmwareCancel,
  DeviceFirmwareSettings,
  DeviceGenerate,
  DeviceHomeList,
  DeviceHomeOpen,
  DeviceHomeRead,
  DeviceImport,
  DeviceNotes,
  DeviceNotesRead,
  DevicePhoto,
  DevicePortLink,
  DeviceRefresh,
  DeviceReleases,
  DeviceRemove,
  DeviceRename,
  DeviceRequest,
  DeviceSerialMessage,
  DeviceSerialRead,
  DeviceSerialReset,
  DeviceSerialSend,
  DevicesView,
  DeviceUsbIdentify,
  DeviceWorklog,
  DeviceWorklogQuery,
  FirmwareRelease,
  HomeFile,
  HomeFileContent,
  ProtocolCard,
  ProtocolCardList,
  ProtocolView,
  ProtocolViewList,
  SerialLine,
} from "./devices.ts";
import { EngineeringSettings, EngineeringView } from "./engineering.ts";
import { RunFailure } from "./failures.ts";
import {
  BoxSnapshot,
  DeviceEventRecord,
  DeviceHistory,
  FieldSettings,
  FieldTarget,
  FieldView,
  IncidentSeverity,
  IncidentStatus,
  MAINTENANCE_MAX_HOURS,
  SiteDraft,
} from "./field.ts";
import { NoticeStatus, StockDraft, WorkOrderDraft, WorkOrderStatus } from "./field-ops.ts";
import {
  FRESH_START_REQUESTS,
  FreshStartClearReport,
  FreshStartCounts,
  FreshStartMessage,
  FreshStartProgress,
} from "./fresh-start.ts";
import {
  GatewayId,
  GatewayNotify,
  TelegramView,
  VoiceView,
  WhatsAppConnect,
  WhatsAppView,
  WhisperModel,
} from "./gateways.ts";
import { GitCancel, GitId, GitPath, GitRead, GitReply, GitRun } from "./git.ts";
import { BotGithub, GITHUB_REQUESTS, GithubPrMerge, GithubPrs, GithubPrsView, GithubView } from "./github.ts";
import { HealthDismiss, HealthItem } from "./health.ts";
import {
  ChatSearchHit,
  ClaudeCodeImportReport,
  ClaudeCodeSyncSettings,
  ClaudeImportReport,
  IMPORT_REQUESTS,
} from "./imports.ts";
import { InfraSettings } from "./infra.ts";
import {
  JiraAssign,
  JiraBacklogOpen,
  JiraBoardIssue,
  JiraBoardOpen,
  JiraBoardSet,
  JiraBoardView,
  JiraCommentAdd,
  JiraConnect,
  JiraDraftComment,
  JiraHand,
  JiraImportTokenFile,
  JiraIssueDetail,
  JiraIssueOpen,
  JiraMove,
  JiraProjectFolder,
  JiraRemove,
  JiraSetAsk,
  JiraSetInterval,
  JiraSync,
  JiraTest,
  JiraTransition,
  JiraTransitionApply,
  JiraTransitionsList,
  JiraUndo,
  JiraUnhand,
  JiraView,
} from "./jira.ts";
import { Layout } from "./layout.ts";
import { Budget, BudgetView, LedgerReport } from "./ledger.ts";
import { MachinesView, WorkerLinkView } from "./machines.ts";
import { MAIL_REQUESTS, MailView } from "./mail.ts";
import { McpServerApprove, McpServerCheck, McpServerDelete, McpServerSet, McpServerView } from "./mcp.ts";
import {
  MemoryDraft,
  MemoryEntry,
  MemoryExcerpt,
  MemoryKind,
  MemoryOrigin,
  MemoryRecall,
  MemoryRoute,
  RECALLERS_PER_CARD,
} from "./memory.ts";
import { Note, NoteHit, NoteSave, NoteSummary } from "./notes.ts";
import { PoolPage } from "./pool.ts";
import { Preferences } from "./preferences.ts";
import {
  DevScripts,
  DevServerView,
  LivePage,
  PREVIEW_REQUESTS,
  UiCallMessage,
  UiElement,
  UiFlow,
  UiFlowsMessage,
  UiPin,
  UiPinsMessage,
} from "./previews.ts";
import { PushSubscribe, PushTest, PushTopics, PushUnsubscribe, PushView } from "./push.ts";
import { ReachSettings, ReachView, ReportKind } from "./reach.ts";
import { CallEvent, RemoteView } from "./remote.ts";
import { request } from "./request.ts";
import { RetroFindingDecide, RetroFindingView, RetroRun, RetroView } from "./retro.ts";
import { RoomPage, RoomSend } from "./rooms.ts";
import {
  ContextBreakdown,
  EngineId,
  EngineInfo,
  PendingApproval,
  PendingQuestion,
  QueuedMessage,
  QueueMode,
  RunEvent,
  RunStatus,
  TodoItem,
} from "./runs.ts";
import { Schedule, ScheduleView } from "./schedules.ts";
import { TalkDrop, TalkResume, TalkSend, TalkView } from "./talk.ts";
import { InboxItem, Task, TaskStatus, TaskView } from "./tasks.ts";
import { InvitedRole, TeamView } from "./team.ts";
import { TestHost } from "./test-hosts.ts";
import {
  BotTesterCreate,
  FindingDecide,
  FindingView,
  SoulDraft,
  SoulSave,
  TesterEnvRequest,
  TesterRound,
  TesterSettingsSet,
  TesterView,
} from "./tester.ts";
import { TodayGet, TodayMake, TodayMessage, TodaySettingsSet } from "./today.ts";
import { ServiceUpdate } from "./updates.ts";
import { WakeCheck } from "./wake-check.ts";

export * from "./agents.ts";
export * from "./artifacts.ts";
export * from "./attachments.ts";
export * from "./boards.ts";
export * from "./bots.ts";
export * from "./canvas.ts";
export * from "./chats.ts";
export * from "./conveniences.ts";
export * from "./designs.ts";
export * from "./devices.ts";
export * from "./engineering.ts";
export * from "./failures.ts";
export * from "./field.ts";
export * from "./field-ops.ts";
export * from "./fresh-start.ts";
export * from "./gateways.ts";
export * from "./git.ts";
export * from "./github.ts";
export * from "./health.ts";
export * from "./imports.ts";
export * from "./infra.ts";
export * from "./jira.ts";
export * from "./layout.ts";
export * from "./ledger.ts";
export * from "./machines.ts";
export * from "./mail.ts";
export * from "./mcp.ts";
export * from "./memory.ts";
export * from "./model-lines.ts";
export * from "./notes.ts";
export * from "./pool.ts";
export * from "./preferences.ts";
export * from "./previews.ts";
export * from "./push.ts";
export * from "./quota-pacing.ts";
export * from "./reach.ts";
export * from "./remote.ts";
export * from "./retro.ts";
export * from "./rooms.ts";
export * from "./runs.ts";
export * from "./schedules.ts";
export * from "./talk.ts";
export * from "./tasks.ts";
export * from "./team.ts";
export * from "./test-hosts.ts";
export * from "./tester.ts";
export * from "./today.ts";
export * from "./updates.ts";
export * from "./wake-check.ts";

/**
 * The messages' version; bumped on every change to them. Each bump either keeps `MIN_CLIENT_PROTOCOL` or
 * raises it to the new version:
 *
 * - additive (kept): a new optional field, a new field in a message only the service sends (clients drop
 *   fields they do not know), a new request type, a new ack field, a new service message type;
 * - breaking (raised): a field removed or renamed, a field whose meaning changes, a request field that
 *   becomes required or changes shape, a new value in an enum an older client parses (its whole message
 *   would then fail to parse there).
 */
export const PROTOCOL_VERSION = 124;

/**
 * The oldest client protocol the service still serves: a `hello` from `MIN_CLIENT_PROTOCOL` up to
 * `PROTOCOL_VERSION` is welcomed, so an additive bump does not lock out an installed app until it is
 * rebuilt. 114 (`run_remove`, `RunSummary.scheduleId`, `MainRunStart.unattended`), 115 (`health`,
 * `health_dismiss`, `schedule_check`), 116 (`Look.crisp`, `Look.places`), 117 (step timing: `ms` and
 * `firstMs` on `usage`, `ms` on `tool_result`), 118 (model slots `helpers`, `summarizer` and
 * `reviewer` on the agent profile), 119 (`chat_fork`, `ChatSummary.forkedFrom`), 120
 * (`command_rules_set`, `WorkspaceState.commandRules`, `tool_result.permission`), 121
 * (`mcpServers`, `mcp_server_*`), 122 (`run_tool_cancel`, `chat_tool_cancel`, `tool_result.cancelled`),
 * 123 (`auto` thinking in a request's `ChatControls`) and 124 (wake checks: `check` on a bot, on `bot_set`
 * and on a schedule, `quietAt` on their views) only add.
 */
export const MIN_CLIENT_PROTOCOL = 113;

/** Default address of the local service. */
export const DEFAULT_SERVICE_PORT = 7420;

/** Default port of the remote listener (off until the user turns it on). */
export const DEFAULT_REMOTE_PORT = 7421;

export const ClientKind = z.enum(["desktop", "web", "cli"]);
export type ClientKind = z.infer<typeof ClientKind>;

// Client → service

export const HelloMessage = z.object({
  type: z.literal("hello"),
  protocolVersion: z.number().int(),
  client: ClientKind,
});

export const PingMessage = z.object({
  type: z.literal("ping"),
  id: z.string(),
});

export const ProjectAdd = request("project_add", { path: z.string().min(1) });
export const ProjectRemove = request("project_remove", { projectId: z.string() });
const GitTreeId = GitId;
const RepositoryPath = GitPath;
const RepositoryView = z.enum([
  "changes",
  "history",
  "tree",
  "refs",
  "worktrees",
  "stashes",
  "reflog",
  "github",
  "files",
  "reviews",
  "checks",
  "statuses",
  "apiQuota",
  /** A file's changes in the working tree and index against HEAD (`path`). */
  "diff",
  /** One commit's message and patch (`commit`). */
  "commit",
  /** Who last changed each line of a file at a commit (`commit`, `path`). */
  "blame",
  /** Lines of tracked files at HEAD that contain `text`, literally. */
  "search",
]);
export const RepositoryPage = z.object({
  view: RepositoryView,
  more: z.boolean(),
  rows: z.array(
    z.object({
      label: z.string(),
      pullNumber: z.number().int().positive().optional(),
      treeId: GitTreeId.optional(),
      /** Full commit id: opens the commit; with `path`, blames that file there. */
      commit: GitTreeId.optional(),
      /** Full parent ids of a history row, for its lane in the graph. */
      parents: z.array(GitTreeId).optional(),
      path: RepositoryPath.optional(),
      title: z.string(),
      detail: z.string(),
      url: z
        .string()
        .regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+$/i)
        .optional(),
    }),
  ),
});
const ProjectInspect = request("project_inspect", {
  projectId: z.string(),
  view: RepositoryView,
  page: z.number().int().min(0).max(100_000),
  pullNumber: z.number().int().positive().optional(),
  treeId: GitTreeId.optional(),
  commit: GitTreeId.optional(),
  path: RepositoryPath.optional(),
  text: z.string().min(2).max(200).optional(),
  /**
   * For `diff`: `worktree` compares the working tree with the index (what Stage hunk takes), `index` the
   * index with HEAD (what Unstage hunk takes); without it, everything against HEAD.
   */
  side: z.enum(["worktree", "index"]).optional(),
});
/**
 * One hunk of a file's diff, named by its position among the file's hunks and its exact `@@` header line;
 * the service refuses when the diff changed since the hunk was shown.
 */
const Hunk = {
  path: RepositoryPath,
  index: z.number().int().nonnegative(),
  header: z.string().startsWith("@@"),
};
/**
 * Local Git changes from the inspector: stage or unstage one file or one hunk, take one side of a conflicted
 * file, or commit what is staged. Nothing leaves the computer (no push, fetch or rewrite); the repository's
 * own hooks run as with `git commit`.
 */
const ProjectGit = request("project_git", {
  projectId: z.string(),
  change: z.discriminatedUnion("action", [
    z.object({ action: z.literal("stage"), path: RepositoryPath }),
    z.object({ action: z.literal("unstage"), path: RepositoryPath }),
    z.object({ action: z.literal("stage_hunk"), ...Hunk }),
    z.object({ action: z.literal("unstage_hunk"), ...Hunk }),
    /** Takes our or their version of a conflicted file and marks it resolved. */
    z.object({ action: z.literal("resolve"), path: RepositoryPath, side: z.enum(["ours", "theirs"]) }),
    z.object({ action: z.literal("commit"), message: z.string().trim().min(1).max(10_000) }),
  ]),
});
/**
 * Starts a run in a folder, like opening a terminal there. `cwd` wins; without it the run uses the
 * project's folder, and without either the user's home folder. A project is never required.
 */
export const RunStart = request("run_start", {
  cwd: z.string().min(1).optional(),
  projectId: z.string().optional(),
  engine: EngineId,
  prompt: z.string().min(1),
  model: z.string().optional(),
  /** Vidar engine only: a specific account, or omitted for the provider's rotation. */
  accountId: z.string().optional(),
  /** A joined worker to run on (owner only); this computer when omitted. `cwd` is then a folder there. */
  machineId: z.string().optional(),
  /**
   * Vidar engine on this computer only: approvals, thinking and an agent profile (looked up in the run's
   * folder) for its turns. Kept with the run, so a resumed run and messages without controls keep them.
   */
  controls: ChatControls.optional(),
});
/**
 * The next message of a run. At rest it starts a turn; a run whose engine was released (idle for a while,
 * the service restarted) resumes its engine first; a run on a worker that is offline is refused with a
 * message saying so. While a turn works it waits in the run's `queued` list: `mode` steer (the default)
 * or follow-up. `controls` replace the run's approvals and thinking from this message on; its profile
 * stays unless `controls.profile` names another. `model` (`provider/modelId`) and `accountId` (empty: the
 * provider's rotation) switch a Vidar run on this computer to another model from this message on, any
 * provider's; other engines pick their own model and refuse them.
 */
export const RunSend = request("run_send", {
  runId: z.string(),
  text: z.string(),
  /** Images and text files for the model; only Vidar's own engine takes them. With them the text may be empty. */
  attachments: Attachments.optional(),
  controls: ChatControls.optional(),
  mode: QueueMode.optional(),
  model: z.string().min(1).optional(),
  accountId: z.string().optional(),
});
/** Drops a message from the run's `queued` list before it reaches the agent. */
export const RunUnqueue = request("run_unqueue", { runId: z.string(), queuedId: z.string() });
export const RunAnswer = request("run_answer", {
  runId: z.string(),
  approvalId: z.string(),
  allow: z.boolean(),
  message: z.string().optional(),
});
/** Stops the run's current turn (status `cancelled`) and empties its queue; the run takes the next message. */
export const RunStop = request("run_stop", { runId: z.string() });
/**
 * Stops one tool call of the run's turn while it runs (`callId` of its `tool_call` event); the turn goes on
 * and the model reads that the call was cancelled. Vidar's own engine only; refused once the call ended.
 */
export const RunToolCancel = request("run_tool_cancel", { runId: z.string(), callId: z.string().min(1) });
/** Asks for a run's stored events; answered with `run_history`. */
export const RunOpen = request("run_open", { runId: z.string() });
/** Turns the raw frame stream of one run on or off for this client. */
export const RawWatch = request("raw_watch", { runId: z.string(), on: z.boolean() });
/** Answers a run's `question` event: one of its options or the user's own words. */
export const RunReplyQuestion = request("run_reply_question", {
  runId: z.string(),
  questionId: z.string(),
  answer: z.string().trim().min(1),
});
/**
 * Puts back the files of a `checkpoint` event (and of every later checkpoint of the run) as they were
 * before that turn. Only while the run is at rest, and only for checkpoints in its `undoable` list.
 */
export const RunUndo = request("run_undo", { runId: z.string(), checkpointId: z.string() });
/**
 * Sends the run's answers and finish to the paired Telegram and WhatsApp chats, or stops doing so. Its
 * approvals and questions are sent either way while the gateway's approvals switch is on.
 */
export const RunForward = request("run_forward", { runId: z.string(), forward: z.boolean() });
/**
 * Removes runs for good, with their events and their links to tasks (owner only). Refused whole while any
 * of them is on a turn (working or waiting on an answer); a loaded engine at rest is released first.
 */
export const RunRemove = request("run_remove", { runIds: z.array(z.string()).min(1) });

export const RotationMode = z.enum(["failover", "spread"]);
export type RotationMode = z.infer<typeof RotationMode>;

export const AccountAddKey = request("account_add_key", {
  provider: z.string(),
  label: z.string().min(1),
  key: z.string().min(1),
});
export const AccountAddLocal = request("account_add_local", { label: z.string().min(1), baseUrl: z.url() });
/**
 * Starts a provider login; the ack's `createdId` is the login id. Progress and questions arrive as
 * `login_event`s for that id, and the end as `login_done`. With `accountId` it re-logs-in that account.
 */
export const AccountLogin = request("account_login", {
  provider: z.string(),
  label: z.string().min(1),
  accountId: z.string().optional(),
});
export const LoginAnswer = request("login_answer", {
  loginId: z.string(),
  promptId: z.string(),
  value: z.string(),
});
export const LoginCancel = request("login_cancel", { loginId: z.string() });
export const AccountRemove = request("account_remove", { accountId: z.string() });
/** Gives an account another name (owner only); its key, login and order stay. */
export const AccountRename = request("account_rename", {
  accountId: z.string(),
  label: z.string().trim().min(1).max(80),
});
/** Moves an account among its provider's accounts; position 0 is tried first. */
export const AccountMove = request("account_move", {
  accountId: z.string(),
  position: z.number().int().min(0),
});
export const RotationSet = request("rotation_set", { provider: z.string(), mode: RotationMode });
/**
 * Sets the model (`provider/modelId` of another provider) a call moves to when every account of `provider`
 * is limited or needs a login; null clears it.
 */
export const ProviderFallbackSet = request("provider_fallback_set", {
  provider: z.string(),
  model: z.string().min(3).nullable(),
});
/** Opens an http(s) URL in the default browser on the service's machine (login pages). */
export const OpenExternal = request("open_external", { url: z.url({ protocol: /^https?$/ }) });
/** Lets members use an account for their own runs and chats (owner only). */
export const AccountShare = request("account_share", { accountId: z.string(), shared: z.boolean() });
/**
 * Reads the plan windows of subscription logins from their providers' usage endpoints now, rather than at the
 * next five-minute poll: one account, or every one the caller sees. Answers once the readings are stored.
 */
export const QuotaRefresh = request("quota_refresh", { accountId: z.string().optional() });

/**
 * Starts a chat with its first message; the ack's `createdId` is the chat id. The chat's agent works in
 * `cwd` (`~` is the home folder), the user's home folder when it is omitted.
 */
export const ChatCreate = request("chat_create", {
  model: z.string().min(1),
  accountId: z.string().optional(),
  cwd: z.string().min(1).optional(),
  controls: ChatControls.optional(),
  text: z.string(),
  /** Images and text files for the model, after the text. With them the text may be empty. */
  attachments: Attachments.optional(),
});
/**
 * The next message. `model` and `accountId` switch the chat to them from this message on; `cwd` too, but
 * only while the chat is idle. While a turn works the message waits in the chat's `queued` list: `mode`
 * steer (the default) or follow-up.
 */
export const ChatSend = request("chat_send", {
  chatId: z.string(),
  text: z.string(),
  /** Images and text files for the model, after the text. With them the text may be empty. */
  attachments: Attachments.optional(),
  model: z.string().min(1).optional(),
  /** Empty string returns the chat to the provider's rotation. */
  accountId: z.string().optional(),
  cwd: z.string().min(1).optional(),
  controls: ChatControls.optional(),
  mode: QueueMode.optional(),
});
/** Drops a message from the chat's `queued` list before it reaches the agent. */
export const ChatUnqueue = request("chat_unqueue", { chatId: z.string(), queuedId: z.string() });
/** Ends the turn being worked on and empties its queue; the part of the answer written so far is kept. */
export const ChatStop = request("chat_stop", { chatId: z.string() });
/** Stops one tool call of the chat's turn while it runs, like `run_tool_cancel`. */
export const ChatToolCancel = request("chat_tool_cancel", { chatId: z.string(), callId: z.string().min(1) });
/** Asks for a chat's messages; answered with `chat_history`. */
export const ChatOpen = request("chat_open", { chatId: z.string() });
export const ChatRename = request("chat_rename", { chatId: z.string(), title: z.string().trim().min(1) });
/** Puts a chat under a topic in its folder (a sidebar heading), or takes it out of any with `null`. */
export const ChatTopic = request("chat_topic", {
  chatId: z.string(),
  topic: z.string().trim().min(1).max(40).nullable(),
});
/** Keeps a chat on top of the sidebar's list, under Pinned, or puts it back among the others. */
export const ChatPin = request("chat_pin", { chatId: z.string(), pinned: z.boolean() });
export const ChatDelete = request("chat_delete", { chatId: z.string() });
/** Sends the chat's answers to the paired Telegram and WhatsApp chats, or stops doing so, like `run_forward`. */
export const ChatForward = request("chat_forward", { chatId: z.string(), forward: z.boolean() });
/**
 * Keeps the chat's prompt cache warm for `minutes` after each turn (0: off): shortly before the provider's
 * cache entry would expire, the agent sends its latest request again with no answer (ADR 0028).
 */
export const ChatKeepWarm = request("chat_keep_warm", {
  chatId: z.string(),
  minutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60),
});
/** Answers an `approval` event of a chat, like `run_answer`. */
export const ChatAnswer = request("chat_answer", {
  chatId: z.string(),
  approvalId: z.string(),
  allow: z.boolean(),
  message: z.string().optional(),
});
/** Answers a `question` event of a chat, like `run_reply_question`. */
export const ChatReplyQuestion = request("chat_reply_question", {
  chatId: z.string(),
  questionId: z.string(),
  answer: z.string().trim().min(1),
});
/**
 * Puts back the files of a chat's `checkpoint` event (and of every later one), like `run_undo`. Only while
 * the chat is idle, and only for checkpoints in its `undoable` list.
 */
export const ChatUndo = request("chat_undo", { chatId: z.string(), checkpointId: z.string() });
/**
 * Forks a chat at one of its messages (protocol 119): a new chat of the caller, in the same folder with the
 * same model, starts with the messages before `seq` when it is the user's message (the client then puts that
 * message's text in the new chat's box, to change and send), or up to and including `seq` when it is an
 * answer. The ack's `createdId` is the new chat. The chat it came from stays as it is.
 */
export const ChatFork = request("chat_fork", { chatId: z.string(), seq: z.number().int().nonnegative() });
/**
 * Compacts a chat's conversation now: what came before the latest message becomes a summary the model
 * writes, shown as a `compacted` event with `requested`. Only while the chat is idle; the ack comes when
 * the summary is done.
 */
export const ChatCompact = request("chat_compact", { chatId: z.string() });
/**
 * Clears a chat's conversation for its agent: the next message starts fresh (same folder, model and tools).
 * The messages stay visible above a `compacted` event with `cleared`. Only while the chat is idle.
 */
export const ChatClear = request("chat_clear", { chatId: z.string() });
/**
 * Replaces the plan of a chat's agent (its `todo` list) with the user's: steps edited, reordered, added,
 * removed or marked. The chat shows it as a `todo` event; the agent is told before its next step (a running
 * turn gets it after its current tool call, like a steer) and keeps working from it.
 */
export const ChatPlanSet = request("chat_plan_set", {
  chatId: z.string(),
  items: z.array(TodoItem.extend({ text: z.string().trim().min(1).max(500) })).max(100),
});
/**
 * The owner approves the plan a plan-mode turn proposed (ADR 0041 §3): the chat gets `text` (the app's words
 * in the owner's language; an English line when left out) as the next message, in `approvals`, and works on
 * the plan. Approvals are the owner's: an agent never sends this.
 */
export const ChatPlanApprove = request("chat_plan_approve", {
  chatId: z.string(),
  approvals: BuildMode,
  text: z.string().trim().min(1).max(500).optional(),
});
/** `chat_plan_approve` for a run of Vidar's own agent; the run keeps `approvals` from then on. */
export const RunPlanApprove = request("run_plan_approve", {
  runId: z.string(),
  approvals: BuildMode,
  text: z.string().trim().min(1).max(500).optional(),
});
/** `chat_compact` for a run of Vidar's own agent on this computer; a released agent wakes at rest first. */
export const RunCompact = request("run_compact", { runId: z.string() });
/** `chat_clear` for a run of Vidar's own agent on this computer. */
export const RunClear = request("run_clear", { runId: z.string() });
/** Adds a bot (owner only); it starts off, with its own chat and folder. The ack's `createdId` is its id. */
export const BotCreate = request("bot_create", { bot: BotDraft });
/**
 * Sets up a ready-made team, all off: the field operations team is a lead with a technician, an
 * infrastructure bot, an engineer and a field operations bot, each with its job written out. The ack's
 * `createdId` is the lead's id.
 */
export const BotTeamCreate = request("bot_team_create", {
  /** field_ops: the field operations team · github: the GitHub reviewer, triager and contributor (ADR 0034). */
  team: z.enum(["field_ops", "github"]),
  model: z.string().min(1),
  accountId: z.string().optional(),
});
/**
 * Changes a bot: what is given changes, `null` clears (lead, check, goal); a new goal turns it on and wakes
 * it. `accountId` "" returns it to the provider's rotation.
 */
export const BotSet = request("bot_set", {
  botId: z.string(),
  name: Bot.shape.name.optional(),
  handle: Bot.shape.handle.optional(),
  job: Bot.shape.job.optional(),
  instructions: Bot.shape.instructions.optional(),
  model: z.string().min(1).optional(),
  accountId: z.string().optional(),
  workspace: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  paused: z.boolean().optional(),
  leadId: z.string().nullable().optional(),
  intervalMinutes: z.number().int().min(1).max(1_440).nullable().optional(),
  /** The command its periodic check runs first; null: every periodic check wakes it again. */
  check: WakeCheck.nullable().optional(),
  /** The mail accounts it may use (ADR 0033); an empty list takes the mail tools away. */
  mailAccounts: z.array(z.string()).max(50).optional(),
  /** Its GitHub work (ADR 0034); null takes the GitHub tools away. */
  github: BotGithub.nullable().optional(),
  /** When it works on its own initiative. */
  hours: BotHours.optional(),
  /** Whether its box commands and mail changes wait for the owner's approval. */
  askFirst: z.boolean().optional(),
  goal: z.string().trim().min(1).max(4_000).nullable().optional(),
  /** With a new goal: what it must reach (ADR 0038). */
  criteria: GoalCriteria.optional(),
  /** With a new goal: a test run, done by itself once every criterion is proven. */
  test: z.boolean().optional(),
});
/**
 * The owner's word on a goal in review or stuck (ADR 0038): approve closes one in review; back sends it to
 * the bot again with the note (a stuck goal goes on).
 */
export const GoalReview = request("goal_review", {
  botId: z.string(),
  decision: z.enum(["approve", "back"]),
  note: z.string().trim().max(4_000).optional(),
});
/** Saves a goal template (no `id`: a new one); the ack's `createdId` is its id. */
export const GoalTemplateSave = request("goal_template_save", {
  template: GoalTemplate.extend({ id: z.string().optional() }),
});
export const GoalTemplateRemove = request("goal_template_remove", { templateId: z.string() });
/** Removes a bot; its chat, lessons and recipes stay readable in its folder, its cards lose it. */
export const BotRemove = request("bot_remove", { botId: z.string() });
/** Forgets one thing the user taught a bot. */
export const BotLessonRemove = request("bot_lesson_remove", { botId: z.string(), lessonId: z.string() });
/** A bot whose last turn stopped on an error goes on now instead of at its retry time (or after it gave up). */
export const BotRetry = request("bot_retry", { botId: z.string() });
/** Adds a site (no `id`) or replaces one; the ack's `createdId` is its id. */
export const SiteSave = request("site_save", { site: SiteDraft });
/** Removes a site; its boxes stay, without a site. */
export const SiteRemove = request("site_remove", { siteId: z.string() });
/** Changes a box's identity card: what is given changes, `null` clears. */
export const BoxProfileSet = request("box_profile_set", {
  deviceId: z.string(),
  siteId: z.string().nullable().optional(),
  system: z.string().max(200).optional(),
  installedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  notes: z.string().max(8_000).optional(),
});
/** Starts a maintenance window on a site or a box for `hours`; the ack's `createdId` is its id. */
export const MaintenanceStart = request("maintenance_start", {
  target: FieldTarget,
  hours: z.number().positive().max(MAINTENANCE_MAX_HOURS),
  reason: z.string().trim().max(500),
});
export const MaintenanceEnd = request("maintenance_end", { maintenanceId: z.string() });
/** Opens an incident by hand; with `botId` that bot takes it. The ack's `createdId` is its id. */
export const IncidentOpen = request("incident_open", {
  title: z.string().trim().min(1).max(200),
  severity: IncidentSeverity,
  siteId: z.string().optional(),
  deviceId: z.string().optional(),
  detail: z.string().max(8_000).optional(),
  botId: z.string().optional(),
});
/** Changes an incident: its status, a note in its log, the bot on it (`null`: none), its issue link. */
export const IncidentUpdate = request("incident_update", {
  incidentId: z.string(),
  status: IncidentStatus.optional(),
  note: z.string().trim().min(1).max(4_000).optional(),
  botId: z.string().nullable().optional(),
  issueUrl: z.string().url().nullable().optional(),
});
/** Asks for a box's history; answered in the ack's `deviceEvents`. */
export const DeviceEventsList = request("device_events_list", {
  deviceId: z.string(),
  limit: z.number().int().min(1).max(2_000).optional(),
});
/**
 * Every box's history since `from` in cells of `cellMinutes` up to now, and its reading of the last hours;
 * answered in the ack's `deviceHistory`.
 */
export const DeviceHistoryList = request("device_history", {
  from: z.iso.datetime(),
  cellMinutes: z.number().int().min(30).max(1_440),
});
/** Changes the health rules' limits (only what is given); the next check uses them. */
export const FieldSettingsSet = request("field_settings_set", { settings: FieldSettings.partial() });
/** Runs the health rules now instead of at the next check. */
export const FieldScan = request("field_scan", {});
/** Backs up a box's status and Wi-Fi networks now; the ack's `createdId` is the backup's id. */
export const BoxSnapshotTake = request("box_snapshot_take", { deviceId: z.string() });
/** A box's backups, newest first; answered in the ack's `boxSnapshots`. */
export const BoxSnapshotsList = request("box_snapshots_list", { deviceId: z.string() });
/**
 * Starts a staged rollout of the release `version` of `kind` from the releases folder: the boxes given (all
 * that take such an image when omitted), the first one alone. The ack's `createdId` is its id.
 */
export const RolloutStart = request("rollout_start", {
  kind: z.enum(["esp", "stm"]),
  version: z.string().min(1),
  deviceIds: z.array(z.string()).min(1).optional(),
  batchSize: z.number().int().min(1).max(50).optional(),
  watchMinutes: z.number().int().min(1).max(1_440).optional(),
});
export const RolloutControl = request("rollout_control", {
  rolloutId: z.string(),
  action: z.enum(["pause", "resume", "stop"]),
});
/** One of an incident's photos; answered in the ack's `photo`. */
export const IncidentPhoto = request("incident_photo", {
  incidentId: z.string(),
  index: z.number().int().nonnegative(),
});
/** Changes the infrastructure checks' limits (only what is given). */
export const InfraSettingsSet = request("infra_settings_set", { settings: InfraSettings.partial() });
/** Changes the engineering watcher's settings (only what is given). */
export const EngineeringSettingsSet = request("engineering_settings_set", {
  settings: EngineeringSettings.omit({ workingCopy: true }).partial(),
});
/**
 * Gives a bot a working copy of a repository on a `bot/<handle>` branch: `source` is a local git repository
 * (a worktree of it is made in the bot's folder) or a GitHub `owner/name` (cloned there). The bot then works
 * in it, and the watcher follows that repository.
 */
export const EngineeringLink = request("engineering_link", {
  botId: z.string(),
  source: z.string().trim().min(1).max(1_000),
});
/** Looks at GitHub now instead of at the next poll. */
export const EngineeringPoll = request("engineering_poll", {});
/** Writes a work order (no `id`) or changes one; it goes on the board for its technician. The ack's `createdId` is its id. */
export const WorkOrderSave = request("work_order_save", { order: WorkOrderDraft });
/** The technician (or the owner) reports on a work order: scheduled, done with what was found and done, or cancelled. */
export const WorkOrderReport = request("work_order_report", {
  workOrderId: z.string(),
  status: WorkOrderStatus.exclude(["open"]),
  result: z.string().trim().max(8_000).optional(),
  visitAt: z.iso.datetime().optional(),
});
/** The owner decides on a customer notice: approve (optionally with changed text), reject, or mark it sent. */
export const NoticeDecide = request("notice_decide", {
  noticeId: z.string(),
  status: NoticeStatus.exclude(["draft"]),
  body: z.string().trim().min(1).max(4_000).optional(),
  note: z.string().trim().max(1_000).optional(),
});
/** Adds a stock item (no `id`) or replaces one. */
export const StockSave = request("stock_save", { item: StockDraft });
export const StockRemove = request("stock_remove", { itemId: z.string() });
/** Runs the infrastructure probes and rules now. */
export const InfraScan = request("infra_scan", {});
/** Changes the reports, quiet hours and escalation (phase 7). */
export const ReachSettingsSet = request("reach_settings_set", { settings: ReachSettings.partial() });
/** Makes a report now, whatever the time; the lead writes it when it is on. The ack's `createdId` is its id. */
export const ReportMake = request("report_make", { kind: ReportKind });
/** The owner takes up an incident: its escalation stops. */
export const IncidentAck = request("incident_ack", { incidentId: z.string() });
/** Replaces the workspace layout (tabs and panes); every window gets it back in `state`. */
export const LayoutSet = request("layout_set", { layout: Layout });
/** Replaces the asker's own preferences; every window and device of theirs gets them back in `state`. */
export const PreferencesSet = request("preferences_set", { preferences: Preferences });
/** Asks for the ledger hour by hour since `from`; answered with `ledger_report` to this client. */
export const LedgerQuery = request("ledger_query", { from: z.iso.datetime() });
/** Adds a budget, or replaces the one with the same id. */
export const BudgetSet = request("budget_set", { budget: Budget });
export const BudgetRemove = request("budget_remove", { budgetId: z.string() });
/**
 * Stores a Telegram bot token (from @BotFather) in the OS credential store after Telegram confirmed it, and
 * starts the gateway. A token of another bot forgets the paired chat.
 */
export const TelegramSetToken = request("telegram_set_token", { token: z.string().trim().min(1) });
/** Stops the gateway and deletes the token and the pairing. */
export const TelegramRemove = request("telegram_remove", {});
/** Opens a one-time pairing code, shown in the gateway's view; the first private chat that sends it is paired. */
export const GatewayPair = request("gateway_pair", { gateway: GatewayId });
/** Forgets the paired chat (WhatsApp through Baileys falls back to the account's own chat). */
export const GatewayUnpair = request("gateway_unpair", { gateway: GatewayId });
/** Sends a test message to the gateway's owner. */
export const GatewayTest = request("gateway_test", { gateway: GatewayId });
export const GatewayNotifySet = request("gateway_notify", { gateway: GatewayId, notify: GatewayNotify });
/** Answers to messages from the gateway also come as voice notes, or stop doing so. */
export const GatewayVoiceReplies = request("gateway_voice_replies", { gateway: GatewayId, on: z.boolean() });
/** Whether new runs and chats are sent to the gateways (`forward`) unless changed; shared by every gateway. */
export const GatewayForwardDefault = request("gateway_forward_default", { forward: z.boolean() });
/**
 * Connects WhatsApp with an adapter. Baileys starts linking (a QR code appears in `state.whatsapp`); the
 * Cloud API is checked with Meta first, then its secrets go to the credential store.
 */
export const WhatsAppConnectRequest = request("whatsapp_connect", { connect: WhatsAppConnect });
/** Stops WhatsApp, unlinks Baileys' session or deletes the Cloud API's secrets, and forgets the owner. */
export const WhatsAppRemove = request("whatsapp_remove", {});
/** Chooses the whisper model and the Windows voice (empty: the system's default voice). */
export const VoiceSet = request("voice_set", {
  model: WhisperModel.optional(),
  voice: z.string().optional(),
});
/** Downloads whatever speech to text still misses (ffmpeg, whisper.cpp, the model); progress in `state.voice`. */
export const VoicePrepare = request("voice_prepare", {});
/** Turns recorded audio (base64) into text; the ack's `text` holds it. Downloads what is missing first. */
export const VoiceTranscribe = request("voice_transcribe", {
  audio: z.string().min(1).max(16_000_000),
  mime: z.string(),
});
/** Speaks text with the chosen Windows voice; the ack's `audio` holds it (OGG/Opus, or WAV without ffmpeg). */
export const VoiceSpeak = request("voice_speak", { text: z.string().trim().min(1).max(20_000) });
/** Speaks a sentence and transcribes it again; the ack's `text` is what whisper heard. */
export const VoiceTest = request("voice_test", {});
/** Adds a schedule, or replaces the one with the same id. A spec the service cannot read is refused. */
export const ScheduleSet = request("schedule_set", { schedule: Schedule });
export const ScheduleRemove = request("schedule_remove", { scheduleId: z.string() });
/** Fires a schedule now, on or off; the ack's `createdId` is the run or chat it started. */
export const ScheduleRunNow = request("schedule_run_now", { scheduleId: z.string() });
/**
 * Checks a schedule without storing or firing it (the schedule dialog's Check): engine, model, account,
 * folder and chat. The ack's `scheduleProblems` lists what would keep it from firing; empty when it is ready.
 */
export const ScheduleCheck = request("schedule_check", { schedule: Schedule });
/** Adds a task, or replaces the one with the same id. A folder that does not exist is refused. */
export const TaskSet = request("task_set", { task: Task });
/** Moves a task to another column of the board (a drag), keeping everything else. */
export const TaskMove = request("task_move", { taskId: z.string(), status: TaskStatus });
/** Deletes the task; its runs stay in the run list. */
export const TaskRemove = request("task_remove", { taskId: z.string() });
/**
 * Deletes several of Vidar's own tasks at once (the board's selection, a column cleared), in one go. Refused
 * whole when any of them is linked to a Jira issue. Owner only.
 */
export const TaskRemoveMany = request("task_remove_many", { taskIds: z.array(z.string()).min(1) });
/**
 * Starts a run for the task with its engine, folder and model, the prompt built from its title and
 * description; the task moves to In progress. The ack's `createdId` is the run.
 */
export const TaskStart = request("task_start", { taskId: z.string() });
/** Marks inbox items read or unread. */
export const InboxRead = request("inbox_read", { itemIds: z.array(z.string()).min(1), read: z.boolean() });
/** Archives inbox items (they leave the inbox, read) or brings them back. */
export const InboxArchive = request("inbox_archive", {
  itemIds: z.array(z.string()).min(1),
  archived: z.boolean(),
});
/**
 * Turns the remote listener on or off, on an address and port (0 picks a free one). Only the computer's
 * own app may change remote access, pair devices and revoke them.
 */
export const RemoteSet = request("remote_set", {
  enabled: z.boolean(),
  host: z.string().trim().min(1),
  port: z.number().int().min(0).max(65_535),
});
/**
 * Opens a one-time code that pairs one device, shown with a QR code of the pairing page at `baseUrl` (one
 * of `state.remote.addresses`; the first one when omitted). The device belongs to `userId`, the owner when
 * omitted.
 */
export const RemotePair = request("remote_pair", {
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
  userId: z.string().optional(),
});
/** Forgets a device: its token stops working at once and its open connections close. */
export const RemoteRevoke = request("remote_revoke", { deviceId: z.string() });
/** Starts or stops Cloudflare's quick tunnel to the remote listener (cloudflared must be installed). */
export const RemoteTunnel = request("remote_tunnel", { on: z.boolean() });
/**
 * Invites someone: creates a user with a role and opens a pairing code bound to that user (in
 * `state.remote.pairing`). The ack's `createdId` is the user. Like every team change, only from the
 * computer's own app.
 */
export const TeamInvite = request("team_invite", {
  name: z.string().trim().min(1).max(60),
  role: InvitedRole,
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
});
export const TeamSetRole = request("team_set_role", { userId: z.string(), role: InvitedRole });
/** Removes a user: their devices are revoked; their chats, runs and tasks pass to the owner. */
export const TeamRemove = request("team_remove", { userId: z.string() });
/** Which engines members may use with this computer's own logins (Claude Code, omp). */
export const TeamShareEngines = request("team_share_engines", { engines: z.array(EngineId) });
/** Opens the one-time code a second PC joins with as a worker (`state.machines.pairing`). */
export const WorkerPair = request("worker_pair", { baseUrl: z.url({ protocol: /^https?$/ }).optional() });
/** Forgets a worker: its token stops working, its connection closes, its live runs are interrupted. */
export const WorkerRemove = request("worker_remove", { workerId: z.string() });
/** Which of this computer's projects a worker's agents may consult, read only (owner, this computer only). */
export const MachineConsultSet = request("machine_consult_set", {
  machineId: z.string(),
  projectIds: z.array(z.string()).max(50),
});
/**
 * Which of this computer's projects a worker's agents may start tasks in (owner, this computer only). Apart
 * from consulting: a task changes files here, a consultation only reads.
 */
export const MachineTaskSet = request("machine_task_set", {
  machineId: z.string(),
  projectIds: z.array(z.string()).max(50),
});
/**
 * On the second PC: joins the main service at `url` (its remote address) with the code it showed, then
 * keeps a connection to it. Replaces an earlier join.
 */
export const WorkerJoin = request("worker_join", {
  url: z.url({ protocol: /^https?$/ }),
  code: z.string().trim().min(1),
  name: z.string().trim().min(1).max(60).optional(),
});
/** On the second PC: stops working for the main service and forgets its token. */
export const WorkerLeave = request("worker_leave", {});
/**
 * Starts a call with a chat's agent; the ack's `createdId` is the call id. Events arrive as `call_event`
 * to this client only. A client has one call at a time: a new one ends the last.
 */
export const CallStart = request("call_start", { chatId: z.string() });
/**
 * Microphone audio of the call (base64 PCM, see `CALL_SAMPLE_RATE`), sent while the user speaks; `final`
 * ends the utterance, which is then transcribed and handled like a typed message.
 */
export const CallAudio = request("call_audio", {
  callId: z.string(),
  audio: z.string().max(2_000_000),
  final: z.boolean(),
});
/** The user talks over the answer: the rest of it is not spoken. */
export const CallBarge = request("call_barge", { callId: z.string() });
export const CallEnd = request("call_end", { callId: z.string() });
/**
 * Reads a document for the Markdown reader: a file on the service's machine (`~` is the home folder) of at
 * most `DOC_MAX_BYTES`. The ack's `doc` holds its canonical path, text and modification time. Owner only.
 */
export const DocRead = request("doc_read", { path: z.string().trim().min(1) });
/**
 * Reads an image a document shows (png, jpg, gif, svg, webp) of at most `DOC_ASSET_MAX_BYTES`; the ack's
 * `dataUrl` holds it, because the desktop app may only show `data:` images. Owner only.
 */
export const DocAsset = request("doc_asset", { path: z.string().trim().min(1) });
/**
 * Files under `cwd` (`~` is the home folder) whose path matches `query`, for the composer's @ list: at most
 * `FILES_SUGGEST_LIMIT` paths relative to `cwd`, with `/`, best match first. The walk is bounded and skips
 * `.git`, `node_modules` and other generated folders. The ack's `files` holds them. Owner only.
 */
export const FilesSuggest = request("files_suggest", {
  cwd: z.string().trim().min(1),
  query: z.string().max(FILES_SUGGEST_QUERY_MAX),
});
export const DOC_MAX_BYTES = 5 * 1024 * 1024;
export const DOC_ASSET_MAX_BYTES = 5 * 1024 * 1024;

export const ClientMessage = z.discriminatedUnion("type", [
  HelloMessage,
  PingMessage,
  ProjectAdd,
  ProjectRemove,
  ProjectInspect,
  ProjectGit,
  GitRead,
  GitRun,
  GitCancel,
  request("design_create", DESIGN_REQUESTS.design_create),
  request("design_read", DESIGN_REQUESTS.design_read),
  request("design_save", DESIGN_REQUESTS.design_save),
  request("design_set", DESIGN_REQUESTS.design_set),
  request("design_delete", DESIGN_REQUESTS.design_delete),
  request("design_restore", DESIGN_REQUESTS.design_restore),
  request("cad_prepare", DESIGN_REQUESTS.cad_prepare),
  request("cad_attach", DESIGN_REQUESTS.cad_attach),
  request("cad_detach", DESIGN_REQUESTS.cad_detach),
  request("cad_result", DESIGN_REQUESTS.cad_result),
  request("design_comments_list", DESIGN_REQUESTS.design_comments_list),
  request("design_comment_add", DESIGN_REQUESTS.design_comment_add),
  request("design_comment_reply", DESIGN_REQUESTS.design_comment_reply),
  request("design_comment_resolve", DESIGN_REQUESTS.design_comment_resolve),
  request("design_comment_delete", DESIGN_REQUESTS.design_comment_delete),
  request("design_fix", DESIGN_REQUESTS.design_fix),
  request("design_export", DESIGN_REQUESTS.design_export),
  request("design_import", DESIGN_REQUESTS.design_import),
  request("board_view", BOARD_REQUESTS.board_view),
  request("board_edit", BOARD_REQUESTS.board_edit),
  request("board_model", BOARD_REQUESTS.board_model),
  request("board_simulate", BOARD_REQUESTS.board_simulate),
  request("board_export", BOARD_REQUESTS.board_export),
  request("board_kicad_check", BOARD_REQUESTS.board_kicad_check),
  request("board_import", BOARD_REQUESTS.board_import),
  request("part_list", PART_REQUESTS.part_list),
  request("part_search", PART_REQUESTS.part_search),
  request("part_import", PART_REQUESTS.part_import),
  request("part_save", PART_REQUESTS.part_save),
  request("part_delete", PART_REQUESTS.part_delete),
  request("part_image", PART_REQUESTS.part_image),
  request("part_sources", PART_REQUESTS.part_sources),
  request("part_keys", PART_REQUESTS.part_keys),
  request("part_model", PART_REQUESTS.part_model),
  request("import_upload", IMPORT_REQUESTS.import_upload),
  request("claude_import", IMPORT_REQUESTS.claude_import),
  request("claude_code_import", IMPORT_REQUESTS.claude_code_import),
  request("claude_code_sync", IMPORT_REQUESTS.claude_code_sync),
  request("chat_search", IMPORT_REQUESTS.chat_search),
  request("claude_code_session", IMPORT_REQUESTS.claude_code_session),
  request("fresh_start_counts", FRESH_START_REQUESTS.fresh_start_counts),
  request("fresh_start_distill", FRESH_START_REQUESTS.fresh_start_distill),
  request("fresh_start_stop", FRESH_START_REQUESTS.fresh_start_stop),
  request("fresh_start_clear", FRESH_START_REQUESTS.fresh_start_clear),
  request("mail_client_set", MAIL_REQUESTS.mail_client_set),
  request("mail_login", MAIL_REQUESTS.mail_login),
  request("mail_imap_add", MAIL_REQUESTS.mail_imap_add),
  request("mail_account_rename", MAIL_REQUESTS.mail_account_rename),
  request("mail_account_remove", MAIL_REQUESTS.mail_account_remove),
  request("mail_account_test", MAIL_REQUESTS.mail_account_test),
  request("github_app_create", GITHUB_REQUESTS.github_app_create),
  request("github_app_set", GITHUB_REQUESTS.github_app_set),
  request("github_app_remove", GITHUB_REQUESTS.github_app_remove),
  request("github_refresh", GITHUB_REQUESTS.github_refresh),
  request("github_settings_set", GITHUB_REQUESTS.github_settings_set),
  GithubPrs,
  GithubPrMerge,
  request("note_list", {}),
  request("note_read", { noteId: z.string().min(1) }),
  request("note_save", NoteSave.shape),
  request("note_delete", { noteId: z.string().min(1) }),
  request("note_pin", { noteId: z.string().min(1), pinned: z.boolean() }),
  /** The caller's notes whose title or whole text has every word of `query` (case, accents and ı/i folded). */
  request("note_search", { query: z.string().trim().min(1).max(200) }),
  /** Hosts a page (or an image wrapped in one) for an artifact preview; `createdId` is its address token. */
  request("artifact_preview", {
    html: z
      .string()
      .min(1)
      .max(ARTIFACT_CHARS + 10_000),
  }),
  /** The latest version of every artifact in the caller's conversations, newest first. */
  request("artifact_list", {}),
  request("preview_open", PREVIEW_REQUESTS.preview_open),
  request("ui_attach", PREVIEW_REQUESTS.ui_attach),
  request("ui_detach", PREVIEW_REQUESTS.ui_detach),
  request("ui_result", PREVIEW_REQUESTS.ui_result),
  request("ui_pin_list", PREVIEW_REQUESTS.ui_pin_list),
  request("ui_pin_add", PREVIEW_REQUESTS.ui_pin_add),
  request("ui_pin_set", PREVIEW_REQUESTS.ui_pin_set),
  request("ui_pin_delete", PREVIEW_REQUESTS.ui_pin_delete),
  request("ui_pin_send", PREVIEW_REQUESTS.ui_pin_send),
  request("ui_pin_clear", PREVIEW_REQUESTS.ui_pin_clear),
  request("preview_live", PREVIEW_REQUESTS.preview_live),
  request("preview_input", PREVIEW_REQUESTS.preview_input),
  request("preview_describe", PREVIEW_REQUESTS.preview_describe),
  request("dev_server_scripts", PREVIEW_REQUESTS.dev_server_scripts),
  request("dev_server_start", PREVIEW_REQUESTS.dev_server_start),
  request("dev_server_stop", PREVIEW_REQUESTS.dev_server_stop),
  request("dev_server_logs", PREVIEW_REQUESTS.dev_server_logs),
  request("ui_flow_list", PREVIEW_REQUESTS.ui_flow_list),
  request("ui_flow_save", PREVIEW_REQUESTS.ui_flow_save),
  request("ui_flow_delete", PREVIEW_REQUESTS.ui_flow_delete),
  request("ui_flow_run", PREVIEW_REQUESTS.ui_flow_run),
  request("memory_list", {
    query: z.string().max(200),
    projectId: z.string().optional(),
    /** Only the cards from there (ADR 0047). */
    origin: MemoryOrigin.optional(),
    /** Only the cards of this kind; a card without one is a fact. */
    kind: MemoryKind.optional(),
  }),
  request("memory_save", { draft: MemoryDraft }),
  request("memory_forget", { memoryId: MemoryDraft.shape.id, revision: z.number().int().positive() }),
  request("memory_route_set", { route: MemoryRoute.nullable() }),
  request("memory_digest", {
    query: z.string().trim().min(1).max(200),
    projectId: z.string().optional(),
    route: MemoryRoute,
  }),
  request("room_read", { projectId: z.string().min(1), before: z.number().int().positive().optional() }),
  request("room_membership", { projectId: z.string().min(1), userId: z.string().min(1), join: z.boolean() }),
  request("room_send", { post: RoomSend }),
  request("room_retract", { projectId: z.string().min(1), seq: z.number().int().positive() }),
  request("pool_list", { query: z.string().max(200), projectId: z.string().optional() }),
  /** Offers one revision of the asker's own memory to the team; the owner reviews it before anyone else reads it. */
  request("pool_propose", {
    memoryId: MemoryDraft.shape.id,
    revision: z.number().int().positive(),
    projectId: z.string().optional(),
  }),
  request("pool_review", {
    itemId: z.uuid(),
    approve: z.boolean(),
    note: z.string().trim().max(500).optional(),
  }),
  request("pool_delete", { itemId: z.uuid() }),
  /** Detects app-test hosts on the service computer; answered in the ack's `testHosts` (owner only). */
  request("test_hosts", {}),
  RunStart,
  RunSend,
  RunPlanApprove,
  RunUnqueue,
  RunAnswer,
  RunStop,
  RunToolCancel,
  RunOpen,
  RawWatch,
  RunReplyQuestion,
  RunUndo,
  RunForward,
  RunRemove,
  AccountAddKey,
  AccountAddLocal,
  AccountLogin,
  LoginAnswer,
  LoginCancel,
  AccountRemove,
  AccountMove,
  AccountRename,
  RotationSet,
  ProviderFallbackSet,
  OpenExternal,
  AccountShare,
  QuotaRefresh,
  ChatCreate,
  ChatSend,
  ChatUnqueue,
  ChatStop,
  ChatToolCancel,
  ChatOpen,
  ChatRename,
  ChatTopic,
  ChatPin,
  ChatDelete,
  ChatForward,
  ChatKeepWarm,
  ChatAnswer,
  ChatReplyQuestion,
  ChatUndo,
  ChatFork,
  ChatCompact,
  ChatClear,
  ChatPlanSet,
  ChatPlanApprove,
  RunCompact,
  RunClear,
  BotCreate,
  BotTeamCreate,
  BotSet,
  GoalReview,
  GoalTemplateSave,
  GoalTemplateRemove,
  BotRemove,
  BotLessonRemove,
  BotRetry,
  TalkSend,
  TalkResume,
  TalkDrop,
  SiteSave,
  SiteRemove,
  BoxProfileSet,
  MaintenanceStart,
  MaintenanceEnd,
  IncidentOpen,
  IncidentUpdate,
  DeviceEventsList,
  DeviceHistoryList,
  FieldSettingsSet,
  FieldScan,
  BoxSnapshotTake,
  BoxSnapshotsList,
  RolloutStart,
  RolloutControl,
  IncidentPhoto,
  InfraSettingsSet,
  InfraScan,
  ReachSettingsSet,
  ReportMake,
  IncidentAck,
  WorkOrderSave,
  WorkOrderReport,
  NoticeDecide,
  StockSave,
  StockRemove,
  EngineeringSettingsSet,
  EngineeringLink,
  EngineeringPoll,
  LayoutSet,
  PreferencesSet,
  LedgerQuery,
  BudgetSet,
  BudgetRemove,
  TelegramSetToken,
  TelegramRemove,
  GatewayPair,
  GatewayUnpair,
  GatewayTest,
  GatewayNotifySet,
  GatewayVoiceReplies,
  GatewayForwardDefault,
  WhatsAppConnectRequest,
  WhatsAppRemove,
  VoiceSet,
  VoicePrepare,
  VoiceTranscribe,
  VoiceSpeak,
  VoiceTest,
  ScheduleSet,
  ScheduleRemove,
  ScheduleRunNow,
  ScheduleCheck,
  HealthDismiss,
  TaskSet,
  TaskMove,
  TaskRemove,
  TaskRemoveMany,
  TaskStart,
  InboxRead,
  InboxArchive,
  RemoteSet,
  RemotePair,
  RemoteRevoke,
  RemoteTunnel,
  PushSubscribe,
  PushUnsubscribe,
  PushTopics,
  PushTest,
  TeamInvite,
  TeamSetRole,
  TeamRemove,
  TeamShareEngines,
  WorkerPair,
  WorkerRemove,
  MachineConsultSet,
  MachineTaskSet,
  WorkerJoin,
  WorkerLeave,
  CallStart,
  CallAudio,
  CallBarge,
  CallEnd,
  DocRead,
  FilesSuggest,
  DocAsset,
  DeviceAdd,
  DeviceImport,
  DeviceGenerate,
  DeviceRemove,
  DeviceRename,
  DeviceCommand,
  DeviceChat,
  DeviceHomeOpen,
  DeviceHomeList,
  DeviceHomeRead,
  DeviceWorklogQuery,
  DeviceCamerasSet,
  DeviceCameraSnapshot,
  DevicePortLink,
  DeviceUsbIdentify,
  DeviceSerialSend,
  DeviceSerialReset,
  DeviceSerialRead,
  DeviceRefresh,
  DeviceRequest,
  DeviceCamera,
  DeviceReleases,
  DeviceFirmware,
  DeviceFirmwareCancel,
  DeviceFirmwareSettings,
  DeviceAgentSet,
  DeviceNotesRead,
  ProtocolCardList,
  ProtocolViewList,
  JiraConnect,
  JiraImportTokenFile,
  JiraTest,
  JiraRemove,
  JiraSync,
  JiraSetInterval,
  JiraProjectFolder,
  JiraBoardOpen,
  JiraBacklogOpen,
  JiraBoardSet,
  JiraIssueOpen,
  JiraCommentAdd,
  JiraMove,
  JiraTransitionApply,
  JiraTransitionsList,
  JiraDraftComment,
  JiraAssign,
  JiraHand,
  JiraUnhand,
  JiraSetAsk,
  JiraUndo,
  QuickActionSave,
  QuickActionDelete,
  LayoutTemplateSave,
  LayoutTemplateApply,
  LayoutTemplateDelete,
  LayoutTemplateExport,
  LayoutSnapshotRestore,
  StatusWidgetSet,
  PlanRemindersSet,
  GatesSet,
  CommandRulesSet,
  McpServerSet,
  McpServerApprove,
  McpServerDelete,
  McpServerCheck,
  TesterSettingsSet,
  TesterEnvRequest,
  TesterRound,
  ServiceUpdate,
  BotTesterCreate,
  SoulDraft,
  SoulSave,
  FindingDecide,
  RetroFindingDecide,
  RetroRun,
  AgentProfilesList,
  AgentProfileSave,
  AgentProfileDelete,
  MemoryDelete,
  MemoryClear,
  MemoryUndo,
  TodayGet,
  TodayMake,
  TodaySettingsSet,
]);
export type ClientMessage = z.infer<typeof ClientMessage>;
export type ClientRequest = Exclude<ClientMessage, { type: "hello" } | { type: "ping" }>;

// Service → client

export const ServiceStatus = z.object({
  serviceVersion: z.string(),
  startedAt: z.iso.datetime(),
  /** Measured by the service when the frame is sent. */
  uptimeMs: z.number().int().nonnegative(),
  database: z.object({
    schemaVersion: z.number().int(),
    workspaces: z.number().int().nonnegative(),
  }),
  clients: z.number().int().nonnegative(),
  /** Messaging gateways that are set up, e.g. `telegram`, `whatsapp`. */
  gateways: z.array(GatewayId),
});
export type ServiceStatus = z.infer<typeof ServiceStatus>;

export const WelcomeMessage = z.object({
  type: z.literal("welcome"),
  protocolVersion: z.number().int(),
  status: ServiceStatus,
});

export const StatusMessage = z.object({
  type: z.literal("status"),
  status: ServiceStatus,
});

export const PongMessage = z.object({
  type: z.literal("pong"),
  id: z.string(),
});

export const ErrorMessage = z.object({
  type: z.literal("error"),
  code: z.enum(["bad_frame", "protocol_mismatch", "not_greeted"]),
  message: z.string(),
});

export const AckMessage = z.object({
  type: z.literal("ack"),
  id: z.string(),
  ok: z.boolean(),
  error: z.string().optional(),
  /** Set by `run_start`, `task_start`, `project_add`, `account_login`, `chat_create`, `call_start`, `team_invite` and `jira_draft_comment`: the id of what was created; by `jira_hand`: the chat that got the issue. */
  createdId: z.string().optional(),
  repository: RepositoryPage.optional(),
  /** Set by `git_read` (what was asked) and `git_run` (the command's output). */
  git: GitReply.optional(),
  /** Set by `note_list`. */
  notes: z.array(NoteSummary).optional(),
  /** Set by `note_read` and `note_save` (the saved note, or with `noteConflict` the newer one). */
  note: Note.optional(),
  noteConflict: z.literal(true).optional(),
  /** Set by `note_search`: the matching notes, pinned first, then the most recent. */
  noteHits: z.array(NoteHit).optional(),
  /** Set by `design_read`, `design_save` and `design_restore` (with `designConflict`, the newer design). */
  design: DesignDetail.optional(),
  designConflict: z.literal(true).optional(),
  /** Set by `board_view` and `board_edit`: a board revision compiled (ADR 0027). */
  boardView: BoardView.optional(),
  /** Set by `board_model`: the board in 3D, binary glTF in base64. */
  boardModel: z.string().optional(),
  /** Set by `board_simulate`. */
  boardSimulation: SimulationResult.optional(),
  /** Set by `board_kicad_check`: KiCad's DRC and ERC findings. */
  kicadIssues: z.array(BoardIssue).optional(),
  /** Set by `part_list`, `part_search`, `part_image` and `part_sources` (ADR 0027, phase 5). */
  parts: z.array(LibraryPart).optional(),
  partHits: z.array(PartHit).optional(),
  partImage: z.string().optional(),
  partSources: PartSources.optional(),
  /** Set by `design_comments_list`. */
  designComments: z.array(DesignComment).optional(),
  /** Set by `ui_pin_list`. */
  uiPins: z.array(UiPin).optional(),
  /** Set by `ui_flow_list`. */
  uiFlows: z.array(UiFlow).optional(),
  /** Set by `preview_live` and `preview_input`. */
  livePage: LivePage.optional(),
  /** Set by `preview_describe`: the element at the point, or none. */
  liveElement: UiElement.nullable().optional(),
  /** Set by `dev_server_scripts`. */
  devScripts: DevScripts.optional(),
  /** Set by `dev_server_logs`. */
  devLogs: z.array(z.string()).optional(),
  /** Set by `artifact_list`. */
  artifacts: z.array(ArtifactSummary).optional(),
  /** Set by `claude_import`: what the export holds (dry run) or what was brought in. */
  claudeImport: ClaudeImportReport.optional(),
  /** Set by `claude_code_import`. */
  claudeCodeImport: ClaudeCodeImportReport.optional(),
  /** Set by `claude_code_session`: the read-only chat the session is kept as. */
  sessionChatId: z.string().optional(),
  /** Set by `chat_search`. */
  chatHits: z.array(ChatSearchHit).optional(),
  /** Set by `fresh_start_counts`. */
  freshStartCounts: FreshStartCounts.optional(),
  /** Set by `fresh_start_counts`: distilling everything as it last stood, once it ran since the service started. */
  freshStart: FreshStartProgress.optional(),
  /** Set by `fresh_start_clear`. */
  freshStartClear: FreshStartClearReport.optional(),
  memories: z.array(MemoryEntry).max(30).optional(),
  /** Set by `memory_list`: who recalled the cards in `memories`, at most `RECALLERS_PER_CARD` each. */
  memoryRecalls: z
    .array(MemoryRecall)
    .max(30 * RECALLERS_PER_CARD)
    .optional(),
  memoryRoute: MemoryRoute.nullable().optional(),
  memoryDigest: z.array(MemoryExcerpt).max(3).optional(),
  room: RoomPage.optional(),
  pool: PoolPage.optional(),
  testHosts: z.array(TestHost).optional(),
  /** Set by `voice_transcribe` and `voice_test`: what was heard; by `jira_test`: who Jira says the account is; by `jira_assign`: a warning about the repository. */
  text: z.string().optional(),
  /** Set by `voice_speak`: the spoken text, base64. */
  audio: z.object({ mime: z.string(), data: z.string() }).optional(),
  /** Set by `doc_read`: the document, at its canonical path. */
  doc: z.object({ path: z.string(), text: z.string(), mtime: z.iso.datetime() }).optional(),
  /** Set by `doc_asset`: the image as a `data:` URL. */
  dataUrl: z.string().optional(),
  /** Set by `files_suggest`: paths relative to the folder asked about, best match first. */
  files: z.array(z.string()).optional(),
  /** Set by `device_generate`: the new device's key (64 hex), sent this once and never stored outside the credential store. */
  deviceKey: z.string().optional(),
  /** Set by `device_import`: the devices it added or updated. */
  deviceIds: z.array(z.string()).optional(),
  /** Set by `device_notes_read`: the device notebook (or the asked revision). */
  deviceNotes: DeviceNotes.optional(),
  /** Set by `device_events_list`: the box's events and samples, newest first. */
  deviceEvents: z.array(DeviceEventRecord).optional(),
  /** Set by `device_history`: each box's history strip and reading. */
  deviceHistory: z.array(DeviceHistory).optional(),
  /** Set by `schedule_check`: what would keep the schedule from firing; empty when it is ready. */
  scheduleProblems: z.array(z.string()).optional(),
  /** Set by `box_snapshots_list`: the box's backups, newest first. */
  boxSnapshots: z.array(BoxSnapshot).optional(),
  /** Set by `protocol_card_list`: the device's protocol cards, newest first. */
  protocolCards: z.array(ProtocolCard).optional(),
  /** Set by `device_home_list`: one folder of the device's home, newest first. */
  homeFiles: z.array(HomeFile).optional(),
  /** Set by `device_home_read`: the file. */
  homeFile: HomeFileContent.optional(),
  /** Set by `device_worklog`: the part of the box's work done that was asked for. */
  worklog: DeviceWorklog.optional(),
  /** Set by `protocol_view_list`: the device's protocol cards from Vidar and its home, by title. */
  protocolViews: z.array(ProtocolView).optional(),
  /** Set by `device_serial_read`: the last lines of the device's serial port, oldest first. */
  serialLines: z.array(SerialLine).optional(),
  /** Set by `device_camera`: the photo. */
  photo: DevicePhoto.optional(),
  /** Set by `device_releases`: signed images that fit the device. */
  releases: z.array(FirmwareRelease).optional(),
  /** Set by `device_command`, `device_refresh` and `device_request`: what the board answered. */
  reply: z.record(z.string(), z.unknown()).optional(),
  /** Set by `jira_issue`: the issue as Jira has it now. */
  jiraIssue: JiraIssueDetail.optional(),
  /** Set by `jira_board`: the Jira page's board. */
  jiraBoard: JiraBoardView.optional(),
  /** Set by `jira_backlog`: the board's backlog. */
  jiraBacklog: z.array(JiraBoardIssue).optional(),
  /**
   * Set by `jira_transitions` (every transition allowed now) and by `jira_move` when several transitions
   * lead into the column (nothing moved yet: pick one).
   */
  transitions: z.array(JiraTransition).optional(),
  /** Set by `github_prs`: the owner's pull requests on their way to the installed app. */
  githubPrs: GithubPrsView.optional(),
});
export type Ack = z.infer<typeof AckMessage>;

export const Project = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  addedAt: z.iso.datetime(),
});
export type Project = z.infer<typeof Project>;

export const RunSummary = z.object({
  id: z.string(),
  /** The folder the engine works in (canonical path). */
  cwd: z.string(),
  /** The project whose folder holds `cwd`, if any; derived, so adding a project later groups old runs too. */
  projectId: z.string().optional(),
  engine: EngineId,
  /** The user who started the run (a task's run: who started the task). */
  ownerUserId: z.string(),
  /** The worker it runs on; this computer when absent. */
  machineId: z.string().optional(),
  /** First line of the first prompt. */
  title: z.string(),
  status: RunStatus,
  model: z.string().optional(),
  /** A Vidar run's `provider/modelId` for the next turns (`run_send` changes it). */
  modelRef: z.string().optional(),
  /** A Vidar run's chosen account; omitted for the provider's rotation. */
  accountId: z.string().optional(),
  /**
   * Prompt tokens of the agent's latest model call: how full its context is. Omitted until a call was made
   * since the service started, and for engines that report no usage.
   */
  contextTokens: z.number().int().nonnegative().optional(),
  /** Where the latest call's prompt tokens went (ADR 0028); omitted like `contextTokens`. */
  contextBreakdown: ContextBreakdown.optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /**
   * Approvals the run waits for. An `approval` event that is neither resolved nor listed here expired: the
   * engine that asked was released (e.g. the service restarted); it blocks nothing.
   */
  pendingApprovals: z.array(PendingApproval),
  /** Questions the run asked the user that have no answer yet; unanswered ones not listed here expired. */
  pendingQuestions: z.array(PendingQuestion),
  /** Checkpoints `run_undo` still accepts: the engine keeps them only while it is loaded. */
  undoable: z.array(z.string()),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  costIsEstimate: z.boolean(),
  /** Part of `inputTokens` read back from the provider's prompt cache, billed at a fraction (ADR 0028). */
  cacheReadTokens: z.number().int().nonnegative().optional(),
  /** Its answers and finish are sent to the paired gateways (`run_forward`); approvals go either way. */
  forward: z.boolean(),
  /**
   * The schedule whose fires drive this run: a run schedule keeps one conversation and sends each fire's
   * prompt into it; an autopilot's task runs carry it too. It may name a schedule removed since.
   */
  scheduleId: z.string().optional(),
  /** Helper agents of the current turn and those that just finished. */
  helpers: z.array(HelperView),
  /** Set while the run's last turn failed: its class, message and automatic retries. */
  failure: RunFailure.optional(),
  /** Messages sent while a turn worked that have not reached the agent yet, oldest first. */
  queued: z.array(QueuedMessage),
  /** The turn in progress; omitted at rest. */
  turn: LiveTurn.optional(),
  /** Omitted until the agent answered with text. */
  lastAnswer: LastAnswer.optional(),
});
export type RunSummary = z.infer<typeof RunSummary>;

const PlanWindow = z.object({
  minutes: z.number().int().positive(),
  usedPercent: z.number().min(0).max(100),
  resetAt: z.iso.datetime().optional(),
});
/**
 * A subscription's plan windows at `observedAt`: from the plan's usage endpoint, polled every five minutes
 * (`plan-usage.ts`), or from a call's response headers. `windows` are the account's own (5-hour, weekly);
 * `modelWindows` count one model family only (Claude's weekly Opus), and only the usage endpoint names them.
 * A window past its `resetAt` has started over: its `usedPercent` is the old window's.
 */
export const PlanQuota = z.object({
  observedAt: z.iso.datetime(),
  windows: z.array(PlanWindow).max(2),
  modelWindows: z
    .array(PlanWindow.extend({ model: z.string().min(1) }))
    .max(4)
    .optional(),
});
/** An account as clients see it: never the secret. Mirrors `Account` in packages/llm, plus `shared`. */
export const AccountView = z.object({
  id: z.string(),
  provider: z.string(),
  label: z.string(),
  kind: z.enum(["api_key", "oauth", "local"]),
  order: z.number().int(),
  baseUrl: z.string().optional(),
  createdAt: z.string(),
  limitedUntil: z.string().optional(),
  needsLogin: z.boolean().optional(),
  quota: PlanQuota.optional(),
  /** Members may use it for their own runs and chats. */
  shared: z.boolean(),
});
export type AccountView = z.infer<typeof AccountView>;

export const ProviderView = z.object({
  id: z.string(),
  name: z.string(),
  methods: z.array(z.enum(["api_key", "oauth", "local"])),
  rotation: RotationMode,
  /** Where calls go when all of this provider's accounts are spent; see `provider_fallback_set`. */
  fallbackModel: z.string().optional(),
});
export type ProviderView = z.infer<typeof ProviderView>;

export const ModelView = z.object({
  ref: z.string(),
  provider: z.string(),
  id: z.string(),
  name: z.string(),
  contextWindow: z.number().optional(),
  reasoning: z.boolean().optional(),
  thinkingLevels: z.array(ThinkingEffort).optional(),
});
export type ModelView = z.infer<typeof ModelView>;

/** Everything the UI lists. Sent after `welcome` and again, whole, whenever any of it changes. */
export const WorkspaceState = z.object({
  projects: z.array(Project),
  /**
   * Newest first: the newest runs plus, apart from them, the newest few that failed without using a token
   * (so a burst of dead starts cannot push real conversations out of the list).
   */
  runs: z.array(RunSummary),
  engines: z.array(EngineInfo),
  /** Git repositories found under the project roots that are not projects yet. */
  suggestions: z.array(z.string()),
  /** The user's home folder on the service's machine: where a run or chat works when no folder is chosen. */
  homeDir: z.string(),
  /** Folders of recent runs, newest first, for the folder picker. */
  recentFolders: z.array(z.string()),
  providers: z.array(ProviderView),
  accounts: z.array(AccountView),
  /** Newest message first; the most recent chats. */
  chats: z.array(ChatSummary),
  /** Tabs and panes; absent until a window first saves one. */
  layout: Layout.optional(),
  /** The asker's own look and keys (defaults until they change one). */
  preferences: Preferences,
  /** Every budget with today's spend. */
  budgets: z.array(BudgetView),
  /** Today's spend over every source, for the status bar. */
  spendToday: z.object({ billedUsd: z.number().nonnegative(), estimatedUsd: z.number().nonnegative() }),
  /** Every schedule with its next fire time and last fires, ordered by name. */
  schedules: z.array(ScheduleView),
  /** What is broken right now, errors first, newest first (the strip on Home); the owner's only (others get none). */
  health: z.array(HealthItem),
  telegram: TelegramView,
  whatsapp: WhatsAppView,
  voice: VoiceView,
  /** New runs and chats start with this `forward` (`gateway_forward_default`); on unless the owner turned it off. */
  forwardByDefault: z.boolean(),
  /** Every task with its runs, newest change first. */
  tasks: z.array(TaskView),
  /** Items still in the inbox, newest first, then the most recently archived ones. */
  inbox: z.array(InboxItem),
  /** Unread items still in the inbox, for the sidebar badge. */
  inboxUnread: z.number().int().nonnegative(),
  remote: RemoteView,
  /** Web Push to the asker's phones (ADR 0039). */
  push: PushView,
  /** Who this connection is, everyone on the team, and what the owner shares. */
  team: TeamView,
  /** Second PCs joined as workers. */
  machines: MachinesView,
  /** This service as a worker of another one; `off` unless it joined one. */
  worker: WorkerLinkView,
  /** ESP devices and the broker connections that reach them; the owner's only. */
  devices: DevicesView,
  /** The Jira connection; the owner's only (others get `off`). */
  jira: JiraView,
  /** Mail accounts (ADR 0033); the owner's only (others get none). */
  mail: MailView,
  /** Vidar's GitHub App (ADR 0034); the owner's only (others get none). */
  github: GithubView,
  /** The caller's quick actions and those others shared. */
  quickActions: z.array(QuickAction),
  /** The caller's saved layouts and the service's snapshots of its last ones, newest first. */
  layoutTemplates: z.array(LayoutTemplateView),
  layoutSnapshots: z.array(LayoutSnapshotView),
  /** The owner's status bar command; absent for everyone else and while it is off. */
  statusWidget: StatusWidgetView.optional(),
  /** The owner's plan reminder settings; absent for everyone else. */
  planReminders: PlanRemindersView.optional(),
  /** The owner's gate settings (ADR 0041); absent for everyone else. */
  gates: GatesView.optional(),
  /** The owner's command rules (protocol 120); absent for everyone else. */
  commandRules: z.array(CommandRule).optional(),
  /** The owner's MCP servers and those projects propose (ADR 0051); absent for everyone else. */
  mcpServers: z.array(McpServerView).optional(),
  /** The tester bot's test Vidar and settings (ADR 0042); absent for everyone else. */
  tester: TesterView.optional(),
  /** The tester's findings, newest seen first (ADR 0042 §5); absent for everyone else. */
  findings: z.array(FindingView).optional(),
  /** The retro (ADR 0050); absent for everyone else. */
  retro: RetroView.optional(),
  /** The retro's findings, newest seen first (ADR 0050); absent for everyone else. */
  retroFindings: z.array(RetroFindingView).optional(),
  /** What the agent remembers for the caller, newest change first. */
  memories: z.array(MemoryView),
  /** The caller's latest memory changes, newest first, with undo (ADR 0028). */
  memoryChanges: z.array(MemoryChange).default([]),
  /** The owner's: whether Claude Code is followed live (ADR 0029 §4). */
  claudeCodeSync: ClaudeCodeSyncSettings.optional(),
  /** The owner's agents at work and what passes between them (the Agents canvas); empty for others. */
  agentGraph: AgentGraph,
  /** The owner's bots (ADR 0022), leads first; empty for others. */
  bots: z.array(BotView),
  /** Goals saved to run again, as tests (ADR 0038); empty for others than the owner. */
  goalTemplates: z.array(GoalTemplate),
  /** The engineer's repository and its CI and pull requests (phase 5); the owner's only. */
  engineering: EngineeringView,
  /** Sites, box identity cards, maintenance windows and incidents; the owner's only (others get them empty). */
  field: FieldView,
  /** Reports, quiet hours and escalations (phase 7); the owner's only. */
  reach: ReachView,
  /** The designs the caller may open (their own and those shared with the team), newest change first. */
  designs: z.array(DesignSummary),
  /** The SolidCraft editor the CAD pane shows: downloaded yet or not. */
  cad: CadView,
  /** Dev servers started from Vidar (ADR 0026, phase 4); the owner's only. */
  devServers: z.array(DevServerView).optional(),
  /** Conversations between the owner's agents, and the agents that can talk; the owner's only (others get none). */
  talk: TalkView,
});
export type WorkspaceState = z.infer<typeof WorkspaceState>;

export const StateMessage = z.object({ type: z.literal("state"), state: WorkspaceState });

export const StoredRunEvent = z.object({ seq: z.number().int(), at: z.iso.datetime(), event: RunEvent });
export type StoredRunEvent = z.infer<typeof StoredRunEvent>;

/** Broadcast to every client as it happens. */
export const RunEventMessage = z.object({
  type: z.literal("run_event"),
  runId: z.string(),
  seq: z.number().int(),
  at: z.iso.datetime(),
  event: RunEvent,
});

export const RunHistoryMessage = z.object({
  type: z.literal("run_history"),
  runId: z.string(),
  events: z.array(StoredRunEvent),
});

export const RunRawMessage = z.object({ type: z.literal("run_raw"), runId: z.string(), line: z.string() });

/** Models the Vidar engine can use; sent after `welcome` and whenever accounts change. Kept out of `state` for size. */
export const ModelsMessage = z.object({ type: z.literal("models"), models: z.array(ModelView) });

/**
 * Answer to `chat_open`. `draft` is the answer being written right now, if the chat is working; `chat` is
 * the chat itself, so a pane can show one older than `state.chats` lists (an imported one, say).
 */
export const ChatHistoryMessage = z.object({
  type: z.literal("chat_history"),
  chatId: z.string(),
  messages: z.array(ChatMessage),
  draft: z.string().optional(),
  chat: ChatSummary.optional(),
});

/** A stored chat message, broadcast to every client as it is saved. */
export const ChatMessageMessage = z.object({
  type: z.literal("chat_message"),
  chatId: z.string(),
  message: ChatMessage,
});

/** Text the model just wrote, appended to the chat's draft. Not stored; the final answer arrives as `chat_message`. */
export const ChatDeltaMessage = z.object({
  type: z.literal("chat_delta"),
  chatId: z.string(),
  text: z.string(),
});

/** A chat was deleted; clients drop what they hold of it. */
export const ChatDeletedMessage = z.object({ type: z.literal("chat_deleted"), chatId: z.string() });

/** Answer to `ledger_query`. */
export const LedgerReportMessage = z.object({ type: z.literal("ledger_report"), report: LedgerReport });

/** A step of a login flow, sent only to the client that started it. */
export const LoginEventMessage = z.object({
  type: z.literal("login_event"),
  loginId: z.string(),
  event: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("info"), message: z.string() }),
    z.object({ kind: z.literal("progress"), message: z.string() }),
    /** Open this page to log in. */
    z.object({ kind: z.literal("auth_url"), url: z.string(), instructions: z.string().optional() }),
    /** Enter this code at that page. */
    z.object({ kind: z.literal("device_code"), userCode: z.string(), verificationUri: z.string() }),
    /** The flow needs an answer: reply with `login_answer` and this `promptId`. */
    z.object({
      kind: z.literal("prompt"),
      promptId: z.string(),
      input: z.enum(["text", "secret", "select", "manual_code"]),
      message: z.string(),
      placeholder: z.string().optional(),
      options: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
    }),
    /** A prompt no longer needs an answer (e.g. the browser callback arrived first). */
    z.object({ kind: z.literal("prompt_closed"), promptId: z.string() }),
  ]),
});
export type LoginEvent = z.infer<typeof LoginEventMessage>["event"];

export const LoginDoneMessage = z.object({
  type: z.literal("login_done"),
  loginId: z.string(),
  ok: z.boolean(),
  accountId: z.string().optional(),
  error: z.string().optional(),
});

/** Something about a call, sent only to the client that started it. */
export const CallEventMessage = z.object({
  type: z.literal("call_event"),
  callId: z.string(),
  event: CallEvent,
});

export const ServiceMessage = z.discriminatedUnion("type", [
  WelcomeMessage,
  StatusMessage,
  PongMessage,
  ErrorMessage,
  AckMessage,
  StateMessage,
  RunEventMessage,
  RunHistoryMessage,
  RunRawMessage,
  ModelsMessage,
  LoginEventMessage,
  LoginDoneMessage,
  ChatHistoryMessage,
  ChatMessageMessage,
  ChatDeltaMessage,
  ChatDeletedMessage,
  LedgerReportMessage,
  CallEventMessage,
  DeviceEventMessage,
  DeviceSerialMessage,
  LayoutTemplateMessage,
  AgentProfilesMessage,
  AgentStreamMessage,
  CadCallMessage,
  UiCallMessage,
  UiPinsMessage,
  UiFlowsMessage,
  TodayMessage,
  FreshStartMessage,
]);
export type ServiceMessage = z.infer<typeof ServiceMessage>;

/** Parses one text frame; returns `undefined` for anything that is not valid JSON matching the schema. */
export function parseFrame<T>(schema: z.ZodType<T>, raw: string): T | undefined {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const result = schema.safeParse(json);
  return result.success ? result.data : undefined;
}

/** Longest request type a refusal repeats back; the type came from the client. */
const MAX_TYPE_ECHO = 60;

/**
 * Why `raw` is not a valid client message, and the request id it carried, so the service can answer that id
 * with a failed ack instead of leaving the client to time out. Names the request type and the first problem
 * the schema found (`Bad ledger_query request: from: Invalid input: expected string, received number.`).
 */
export function clientFrameProblem(raw: string): { id?: string; problem: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { problem: "Frame is not JSON." };
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return { problem: "Frame is not a JSON object." };
  }
  const { id: rawId, type } = json as Record<string, unknown>;
  const id = typeof rawId === "string" ? rawId : undefined;
  if (typeof type !== "string") return { id, problem: "Frame has no request type." };
  const schema = ClientMessage.options.find((option) => option.shape.type.value === type);
  if (!schema) return { id, problem: `Unknown request type "${type.slice(0, MAX_TYPE_ECHO)}".` };
  const issue = schema.safeParse(json).error?.issues[0];
  const where = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
  return { id, problem: `Bad ${type} request: ${where}${issue?.message ?? "invalid"}.` };
}

/** Every request a client may send, by type (`hello` and `ping` are the connection's own). */
const REQUEST_SCHEMAS = new Map<string, z.ZodObject>(
  ClientMessage.options
    .filter((schema) => schema.shape.type.value !== "hello" && schema.shape.type.value !== "ping")
    .map((schema) => [schema.shape.type.value, schema as unknown as z.ZodObject]),
);

/** The request types, in the order the protocol lists them. */
export const REQUEST_TYPES: readonly string[] = [...REQUEST_SCHEMAS.keys()];

/** A request's fields (without `type` and `id`) as JSON Schema; undefined for an unknown type. */
export function requestFields(type: string): Record<string, unknown> | undefined {
  const schema = REQUEST_SCHEMAS.get(type);
  if (!schema) return undefined;
  return z.toJSONSchema(schema.omit({ type: true, id: true }), {
    unrepresentable: "any",
    io: "input",
  }) as Record<string, unknown>;
}

/** Checks a request made outside a window (an agent's, ADR 0031): the parsed request, or what is wrong. */
export function parseRequest(value: unknown): { request: ClientRequest } | { error: string } {
  const result = ClientMessage.safeParse(value);
  if (result.success) {
    const request = result.data;
    if (request.type === "hello" || request.type === "ping") return { error: "Not a request." };
    return { request };
  }
  return { error: z.prettifyError(result.error) };
}
