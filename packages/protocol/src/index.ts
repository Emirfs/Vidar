/**
 * WebSocket messages between the cockpit service and its clients.
 * This file is the single source of truth: the service and every client import these schemas,
 * and every frame is parsed with them on arrival.
 */
import { z } from "zod";
import {
  AgentProfileDelete,
  AgentProfileSave,
  AgentProfilesList,
  AgentProfilesMessage,
  MemoryClear,
  MemoryDelete,
  MemoryView,
} from "./agents.ts";
import { ChatControls, ChatMessage, ChatSummary, ThinkingEffort } from "./chats.ts";
import {
  HelperView,
  LayoutSnapshotRestore,
  LayoutSnapshotView,
  LayoutTemplateApply,
  LayoutTemplateDelete,
  LayoutTemplateExport,
  LayoutTemplateMessage,
  LayoutTemplateSave,
  LayoutTemplateView,
  QuickAction,
  QuickActionDelete,
  QuickActionSave,
  StatusWidgetSet,
  StatusWidgetView,
} from "./conveniences.ts";
import {
  DeviceAdd,
  DeviceCamera,
  DeviceChat,
  DeviceCommand,
  DeviceEventMessage,
  DeviceFirmware,
  DeviceFirmwareCancel,
  DeviceFirmwareSettings,
  DeviceGenerate,
  DeviceImport,
  DevicePhoto,
  DeviceRefresh,
  DeviceReleases,
  DeviceRemove,
  DeviceRename,
  DeviceRequest,
  DevicesView,
  FirmwareRelease,
} from "./devices.ts";
import { RunFailure } from "./failures.ts";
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
import {
  JiraCommentAdd,
  JiraConnect,
  JiraDraftComment,
  JiraImportTokenFile,
  JiraIssueDetail,
  JiraIssueOpen,
  JiraMove,
  JiraProjectFolder,
  JiraRemove,
  JiraSetInterval,
  JiraSync,
  JiraTest,
  JiraTransition,
  JiraTransitionApply,
  JiraTransitionsList,
  JiraView,
} from "./jira.ts";
import { Layout } from "./layout.ts";
import { Budget, BudgetView, LedgerReport } from "./ledger.ts";
import { MachinesView, WorkerLinkView } from "./machines.ts";
import { MemoryDraft, MemoryEntry, MemoryExcerpt, MemoryRoute } from "./memory.ts";
import { PoolPage } from "./pool.ts";
import { Preferences } from "./preferences.ts";
import { CallEvent, RemoteView } from "./remote.ts";
import { request } from "./request.ts";
import { RoomPage, RoomSend } from "./rooms.ts";
import {
  EngineId,
  EngineInfo,
  PendingApproval,
  PendingQuestion,
  QueuedMessage,
  QueueMode,
  RunEvent,
  RunStatus,
} from "./runs.ts";
import { Schedule, ScheduleView } from "./schedules.ts";
import { InboxItem, Task, TaskStatus, TaskView } from "./tasks.ts";
import { InvitedRole, TeamView } from "./team.ts";
import { TestHost } from "./test-hosts.ts";

export * from "./agents.ts";
export * from "./chats.ts";
export * from "./conveniences.ts";
export * from "./devices.ts";
export * from "./failures.ts";
export * from "./gateways.ts";
export * from "./git.ts";
export * from "./jira.ts";
export * from "./layout.ts";
export * from "./ledger.ts";
export * from "./machines.ts";
export * from "./memory.ts";
export * from "./pool.ts";
export * from "./preferences.ts";
export * from "./quota-pacing.ts";
export * from "./remote.ts";
export * from "./rooms.ts";
export * from "./runs.ts";
export * from "./schedules.ts";
export * from "./tasks.ts";
export * from "./team.ts";
export * from "./test-hosts.ts";

/** Bumped on any breaking change to the messages below. */
export const PROTOCOL_VERSION = 35;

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
export const Notebook = z.object({ revision: z.number().int().nonnegative(), text: z.string().max(100_000) });
export type Notebook = z.infer<typeof Notebook>;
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
  /** cockpit engine only: a specific account, or omitted for the provider's rotation. */
  accountId: z.string().optional(),
  /** A joined worker to run on (owner only); this computer when omitted. `cwd` is then a folder there. */
  machineId: z.string().optional(),
  /**
   * cockpit engine on this computer only: approvals, thinking and an agent profile (looked up in the run's
   * folder) for its turns. Kept with the run, so a resumed run and messages without controls keep them.
   */
  controls: ChatControls.optional(),
});
/**
 * The next message of a run. At rest it starts a turn; a run whose engine was released (idle for a while,
 * the service restarted) resumes its engine first; a run on a worker that is offline is refused with a
 * message saying so. While a turn works it waits in the run's `queued` list: `mode` steer (the default)
 * or follow-up. `controls` replace the run's approvals and thinking from this message on; its profile
 * stays unless `controls.profile` names another.
 */
export const RunSend = request("run_send", {
  runId: z.string(),
  text: z.string().min(1),
  controls: ChatControls.optional(),
  mode: QueueMode.optional(),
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
 * Starts a chat with its first message; the ack's `createdId` is the chat id. The chat's agent works in
 * `cwd` (`~` is the home folder), the user's home folder when it is omitted.
 */
export const ChatCreate = request("chat_create", {
  model: z.string().min(1),
  accountId: z.string().optional(),
  cwd: z.string().min(1).optional(),
  controls: ChatControls.optional(),
  text: z.string().min(1),
});
/**
 * The next message. `model` and `accountId` switch the chat to them from this message on; `cwd` too, but
 * only while the chat is idle. While a turn works the message waits in the chat's `queued` list: `mode`
 * steer (the default) or follow-up.
 */
export const ChatSend = request("chat_send", {
  chatId: z.string(),
  text: z.string().min(1),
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
/** Asks for a chat's messages; answered with `chat_history`. */
export const ChatOpen = request("chat_open", { chatId: z.string() });
export const ChatRename = request("chat_rename", { chatId: z.string(), title: z.string().trim().min(1) });
export const ChatDelete = request("chat_delete", { chatId: z.string() });
/** Sends the chat's answers to the paired Telegram and WhatsApp chats, or stops doing so, like `run_forward`. */
export const ChatForward = request("chat_forward", { chatId: z.string(), forward: z.boolean() });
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
/** Replaces the workspace layout (tabs and panes); every window gets it back in `state`. */
export const LayoutSet = request("layout_set", { layout: Layout });
/** Replaces the asker's own preferences; every window and device of theirs gets them back in `state`. */
export const PreferencesSet = request("preferences_set", { preferences: Preferences });
const LocalDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Asks for the ledger between two local days (inclusive); answered with `ledger_report` to this client. */
export const LedgerQuery = request("ledger_query", { from: LocalDay, to: LocalDay });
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
/** Adds a task, or replaces the one with the same id. A folder that does not exist is refused. */
export const TaskSet = request("task_set", { task: Task });
/** Moves a task to another column of the board (a drag), keeping everything else. */
export const TaskMove = request("task_move", { taskId: z.string(), status: TaskStatus });
/** Deletes the task; its runs stay in the run list. */
export const TaskRemove = request("task_remove", { taskId: z.string() });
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
  request("notebook_read", {}),
  request("notebook_save", Notebook.shape),
  request("memory_list", { query: z.string().max(200), projectId: z.string().optional() }),
  request("memory_save", { draft: MemoryDraft }),
  request("memory_forget", { memoryId: z.uuid(), revision: z.number().int().positive() }),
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
    memoryId: z.uuid(),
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
  RunUnqueue,
  RunAnswer,
  RunStop,
  RunOpen,
  RawWatch,
  RunReplyQuestion,
  RunUndo,
  RunForward,
  AccountAddKey,
  AccountAddLocal,
  AccountLogin,
  LoginAnswer,
  LoginCancel,
  AccountRemove,
  AccountMove,
  RotationSet,
  ProviderFallbackSet,
  OpenExternal,
  AccountShare,
  ChatCreate,
  ChatSend,
  ChatUnqueue,
  ChatStop,
  ChatOpen,
  ChatRename,
  ChatDelete,
  ChatForward,
  ChatAnswer,
  ChatReplyQuestion,
  ChatUndo,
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
  TaskSet,
  TaskMove,
  TaskRemove,
  TaskStart,
  InboxRead,
  InboxArchive,
  RemoteSet,
  RemotePair,
  RemoteRevoke,
  RemoteTunnel,
  TeamInvite,
  TeamSetRole,
  TeamRemove,
  TeamShareEngines,
  WorkerPair,
  WorkerRemove,
  MachineConsultSet,
  WorkerJoin,
  WorkerLeave,
  CallStart,
  CallAudio,
  CallBarge,
  CallEnd,
  DocRead,
  DocAsset,
  DeviceAdd,
  DeviceImport,
  DeviceGenerate,
  DeviceRemove,
  DeviceRename,
  DeviceCommand,
  DeviceChat,
  DeviceRefresh,
  DeviceRequest,
  DeviceCamera,
  DeviceReleases,
  DeviceFirmware,
  DeviceFirmwareCancel,
  DeviceFirmwareSettings,
  JiraConnect,
  JiraImportTokenFile,
  JiraTest,
  JiraRemove,
  JiraSync,
  JiraSetInterval,
  JiraProjectFolder,
  JiraIssueOpen,
  JiraCommentAdd,
  JiraMove,
  JiraTransitionApply,
  JiraTransitionsList,
  JiraDraftComment,
  QuickActionSave,
  QuickActionDelete,
  LayoutTemplateSave,
  LayoutTemplateApply,
  LayoutTemplateDelete,
  LayoutTemplateExport,
  LayoutSnapshotRestore,
  StatusWidgetSet,
  AgentProfilesList,
  AgentProfileSave,
  AgentProfileDelete,
  MemoryDelete,
  MemoryClear,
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
  /** Set by `run_start`, `task_start`, `project_add`, `account_login`, `chat_create`, `call_start`, `team_invite` and `jira_draft_comment`: the id of what was created. */
  createdId: z.string().optional(),
  repository: RepositoryPage.optional(),
  /** Set by `git_read` (what was asked) and `git_run` (the command's output). */
  git: GitReply.optional(),
  notebook: Notebook.optional(),
  notebookConflict: z.literal(true).optional(),
  memories: z.array(MemoryEntry).max(30).optional(),
  memoryRoute: MemoryRoute.nullable().optional(),
  memoryDigest: z.array(MemoryExcerpt).max(3).optional(),
  room: RoomPage.optional(),
  pool: PoolPage.optional(),
  testHosts: z.array(TestHost).optional(),
  /** Set by `voice_transcribe` and `voice_test`: what was heard; by `jira_test`: who Jira says the account is. */
  text: z.string().optional(),
  /** Set by `voice_speak`: the spoken text, base64. */
  audio: z.object({ mime: z.string(), data: z.string() }).optional(),
  /** Set by `doc_read`: the document, at its canonical path. */
  doc: z.object({ path: z.string(), text: z.string(), mtime: z.iso.datetime() }).optional(),
  /** Set by `doc_asset`: the image as a `data:` URL. */
  dataUrl: z.string().optional(),
  /** Set by `device_generate`: the new device's key (64 hex), sent this once and never stored outside the credential store. */
  deviceKey: z.string().optional(),
  /** Set by `device_import`: the devices it added or updated. */
  deviceIds: z.array(z.string()).optional(),
  /** Set by `device_camera`: the photo. */
  photo: DevicePhoto.optional(),
  /** Set by `device_releases`: signed images that fit the device. */
  releases: z.array(FirmwareRelease).optional(),
  /** Set by `device_command`, `device_refresh` and `device_request`: what the board answered. */
  reply: z.record(z.string(), z.unknown()).optional(),
  /** Set by `jira_issue`: the issue as Jira has it now. */
  jiraIssue: JiraIssueDetail.optional(),
  /**
   * Set by `jira_transitions` (every transition allowed now) and by `jira_move` when several transitions
   * lead into the column (nothing moved yet: pick one).
   */
  transitions: z.array(JiraTransition).optional(),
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
  /** Its answers and finish are sent to the paired gateways (`run_forward`); approvals go either way. */
  forward: z.boolean(),
  /** Helper agents of the current turn and those that just finished. */
  helpers: z.array(HelperView),
  /** Set while the run's last turn failed: its class, message and automatic retries. */
  failure: RunFailure.optional(),
  /** Messages sent while a turn worked that have not reached the agent yet, oldest first. */
  queued: z.array(QueuedMessage),
});
export type RunSummary = z.infer<typeof RunSummary>;

export const PlanQuota = z.object({
  observedAt: z.iso.datetime(),
  windows: z
    .array(
      z.object({
        minutes: z.number().int().positive(),
        usedPercent: z.number().min(0).max(100),
        resetAt: z.iso.datetime().optional(),
      }),
    )
    .max(2),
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
  /** Newest first; live runs plus the most recent finished ones. */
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
  /** The caller's quick actions and those others shared. */
  quickActions: z.array(QuickAction),
  /** The caller's saved layouts and the service's snapshots of its last ones, newest first. */
  layoutTemplates: z.array(LayoutTemplateView),
  layoutSnapshots: z.array(LayoutSnapshotView),
  /** The owner's status bar command; absent for everyone else and while it is off. */
  statusWidget: StatusWidgetView.optional(),
  /** What the agent remembers for the caller, newest change first. */
  memories: z.array(MemoryView),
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

/** Models the cockpit engine can use; sent after `welcome` and whenever accounts change. Kept out of `state` for size. */
export const ModelsMessage = z.object({ type: z.literal("models"), models: z.array(ModelView) });

/** Answer to `chat_open`. `draft` is the answer being written right now, if the chat is working. */
export const ChatHistoryMessage = z.object({
  type: z.literal("chat_history"),
  chatId: z.string(),
  messages: z.array(ChatMessage),
  draft: z.string().optional(),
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
  LayoutTemplateMessage,
  AgentProfilesMessage,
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
