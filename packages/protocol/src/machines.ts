/**
 * Machines: a second PC that runs work for this one (ADR 0016). Another Vidar service joins as a worker
 * with a one-time code, then keeps one WebSocket open to the main service's remote listener (outbound from
 * the worker, so it works through a tunnel). It tells which engines and folders it has, sends a heartbeat,
 * runs the runs the main service forwards, and streams their events back.
 *
 * The frames between the two services are defined here, like every client frame: the worker sends
 * `WorkerToMain`, the main service sends `MainToWorker`.
 */
import { z } from "zod";
import { Attachments } from "./attachments.ts";
import { ApprovalMode, ThinkingEffort } from "./chats.ts";
import { EngineId, EngineInfo, RunEvent, RunStatus } from "./runs.ts";
import { TaskStatus } from "./tasks.ts";

/** Where a worker trades its one-time code for a token (POST, JSON `{ code, name }`). */
export const WORKER_JOIN_PATH = "/worker/join";
/** The worker's WebSocket on the main service's remote listener (`Authorization: Bearer cpw_…`). */
export const WORKER_SOCKET_PATH = "/worker";

/** What a worker answers a good join with; the token is shown once and kept in its credential store. */
export const WorkerJoined = z.object({ workerId: z.string(), token: z.string() });
export type WorkerJoined = z.infer<typeof WorkerJoined>;

/** A saved folder (project) on a machine. */
export const MachineFolder = z.object({ name: z.string(), path: z.string() });
export type MachineFolder = z.infer<typeof MachineFolder>;

/**
 * A model a machine can run with Vidar's own engine, as its accounts offer it: the `provider/modelId`
 * reference that engine takes and the thinking levels the model has.
 */
export const MachineModel = z.object({
  ref: z.string(),
  name: z.string(),
  thinkingLevels: z.array(ThinkingEffort).optional(),
});
export type MachineModel = z.infer<typeof MachineModel>;

/** What a worker offers: its engines, its models, its home folder, its projects and recent run folders. */
export const MachineInfo = z.object({
  version: z.string(),
  engines: z.array(EngineInfo),
  /** Vidar's engine's models there; absent from a machine that did not say (then a model is not checked). */
  models: z.array(MachineModel).optional(),
  homeDir: z.string(),
  projects: z.array(MachineFolder),
  recentFolders: z.array(z.string()),
});
export type MachineInfo = z.infer<typeof MachineInfo>;

export const MachineView = z.object({
  id: z.string(),
  name: z.string(),
  /** Its WebSocket is open and its heartbeat is current. */
  online: z.boolean(),
  pairedAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime().optional(),
  /** What it offered when it was last online. */
  info: MachineInfo.optional(),
  /** Projects of this computer the machine's agents may consult (read only), by project id. */
  consultProjectIds: z.array(z.string()),
  /**
   * Projects of this computer the machine's agents may start tasks in (they run here and change files),
   * by project id. Separate from consulting: one never grants the other. Empty until the owner opens one.
   */
  taskProjectIds: z.array(z.string()),
});
export type MachineView = z.infer<typeof MachineView>;

export const MachinesView = z.object({
  /** Workers joined to this service, oldest first. Runs without a machine run on this computer. */
  list: z.array(MachineView),
  /** The one-time code a worker joins with, while one is open; only the computer's own app gets it. */
  pairing: z
    .object({
      code: z.string(),
      expiresAt: z.iso.datetime(),
      /** The command to run on the second PC. */
      command: z.string(),
    })
    .optional(),
});
export type MachinesView = z.infer<typeof MachinesView>;

// Tasks one computer's agent hands to another (docs/learn/how-does-an-agent-hand-a-task-to-another-computer.md).

/** The approval mode and thinking a task's run gets on the computer that runs it. */
export const PeerTaskControls = z.object({ approvals: ApprovalMode, thinking: ThinkingEffort.optional() });
export type PeerTaskControls = z.infer<typeof PeerTaskControls>;

/**
 * A task one agent handed to another computer, as both computers and the asking agent see it: who asked
 * from where (`source`, `agent`), where it runs (`target`), with what, and how far it is.
 */
export const PeerTaskView = z.object({
  taskId: z.string(),
  runId: z.string().optional(),
  title: z.string(),
  /** The computer whose agent asked. */
  source: z.string(),
  /** The agent that asked, e.g. `chat:…` or `@lead`. */
  agent: z.string(),
  /** The computer the task runs on. */
  target: z.string(),
  engine: EngineId,
  model: z.string().optional(),
  cwd: z.string(),
  controls: PeerTaskControls.optional(),
  column: TaskStatus,
  /** The run's status; absent before its run started. */
  status: RunStatus.optional(),
  /** The last answer of its run. */
  answer: z.string().optional(),
  error: z.string().optional(),
  /** What its run waits for (an approval's action or a question) while `status` is waiting. */
  waiting: z.string().optional(),
  /** The start found the same task already working and returned it instead of starting another. */
  existing: z.boolean().optional(),
});
export type PeerTaskView = z.infer<typeof PeerTaskView>;

/** off: this service is no worker · connecting · online: joined and connected · error: see `error`. */
export const WorkerLinkState = z.enum(["off", "connecting", "online", "error"]);
export type WorkerLinkState = z.infer<typeof WorkerLinkState>;

/** This service as a worker of another one: the main service it joined, and how the link is. */
export const WorkerLinkView = z.object({
  state: WorkerLinkState,
  /** The main service's remote address. */
  url: z.string().optional(),
  /** The name the main service knows this computer by. */
  name: z.string().optional(),
  error: z.string().optional(),
  /** Folders of the main computer this computer's agents may consult; the main computer's owner opens them. */
  consultable: z.array(MachineFolder).optional(),
  /** Folders of the main computer this computer's agents may start tasks in; opened apart from consulting. */
  taskable: z.array(MachineFolder).optional(),
  /** The main computer's engines and models, for tasks this computer's agents start there. */
  mainEngines: z.array(EngineInfo).optional(),
  mainModels: z.array(MachineModel).optional(),
  /** Tasks this computer's agents handed to the main computer, newest first, as it last reported them. */
  tasks: z.array(PeerTaskView).optional(),
});
export type WorkerLinkView = z.infer<typeof WorkerLinkView>;

// Consultations, both directions (docs/learn/how-do-two-computers-consult.md).

/**
 * Longest a consultation may run before the asker cancels it. A 4B local model on a CPU took 231 s for a
 * one-file answer, so two minutes would refuse local models outright.
 */
export const CONSULT_DEADLINE_MS = 300_000;
/**
 * One bounded question to the other computer's agent about one of its folders. The answering agent reads
 * and searches that folder only and has no consult tools, so a consultation can never start another one.
 */
export const ConsultAsk = z.object({
  type: z.literal("consult"),
  consultId: z.uuid(),
  folder: z.string().min(1),
  question: z.string().trim().min(1),
  model: z.string().regex(/^[^/\s]+\/\S+$/),
  deadlineMs: z.number().int().min(1_000).max(CONSULT_DEADLINE_MS),
});
export type ConsultAsk = z.infer<typeof ConsultAsk>;
export const ConsultReply = z.object({
  type: z.literal("consult_reply"),
  consultId: z.uuid(),
  ok: z.boolean(),
  answer: z.string().optional(),
  error: z.string().optional(),
});
export type ConsultReply = z.infer<typeof ConsultReply>;
/** The asker gave up (stopped, deadline): the answering agent stops. */
export const ConsultCancel = z.object({ type: z.literal("consult_cancel"), consultId: z.uuid() });
export type ConsultCancel = z.infer<typeof ConsultCancel>;

// Worker → main

export const WorkerHello = z.object({
  type: z.literal("hello"),
  protocolVersion: z.number().int(),
  info: MachineInfo,
});
/** Sent every few seconds; a worker silent for three of them is offline. Carries the current offer. */
export const WorkerHeartbeat = z.object({ type: z.literal("heartbeat"), info: MachineInfo });
/** An event of a forwarded run, by the main service's run id. The user's own prompts are not sent back. */
export const WorkerRunEvent = z.object({ type: z.literal("run_event"), runId: z.string(), event: RunEvent });
export const WorkerRunRaw = z.object({ type: z.literal("run_raw"), runId: z.string(), line: z.string() });
/** The answer to a `MainToWorker` frame that carries a `requestId`. */
export const WorkerResult = z.object({
  type: z.literal("result"),
  requestId: z.string(),
  ok: z.boolean(),
  error: z.string().optional(),
});
/** What the asking agent wants a task to run with on the other computer. */
export const PeerTaskStart = z.object({
  folder: z.string().min(1),
  engine: EngineId,
  model: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(20_000),
  controls: PeerTaskControls.optional(),
  agent: z.string().min(1).max(120),
});
export type PeerTaskStart = z.infer<typeof PeerTaskStart>;

export const PeerTaskAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), start: PeerTaskStart }),
  z.object({ action: z.literal("status"), taskId: z.string() }),
  z.object({ action: z.literal("send"), taskId: z.string(), text: z.string().trim().min(1) }),
  z.object({ action: z.literal("stop"), taskId: z.string() }),
]);
export type PeerTaskAction = z.infer<typeof PeerTaskAction>;

/** A worker's agent asks the main computer to start, follow, message or stop a task there. */
export const WorkerPeerTask = z.object({
  type: z.literal("peer_task"),
  requestId: z.string(),
  request: PeerTaskAction,
});

export const WorkerToMain = z.discriminatedUnion("type", [
  WorkerHello,
  WorkerHeartbeat,
  WorkerRunEvent,
  WorkerRunRaw,
  WorkerResult,
  WorkerPeerTask,
  ConsultAsk,
  ConsultReply,
  ConsultCancel,
]);
export type WorkerToMain = z.infer<typeof WorkerToMain>;

// Main → worker

export const MainWelcome = z.object({
  type: z.literal("welcome"),
  workerId: z.string(),
  name: z.string(),
  /** How often the worker sends a heartbeat. */
  heartbeatMs: z.number().int().positive(),
});
/**
 * Starts a run on the worker under the main service's run id. `cwd` is a folder on the worker; its home
 * folder when omitted. With `resume`, the worker's run with that id goes on instead (its engine was
 * released; ADR 0018) and `prompt` is its next message.
 */
export const MainRunStart = z.object({
  type: z.literal("run_start"),
  runId: z.string(),
  cwd: z.string().optional(),
  engine: EngineId,
  prompt: z.string(),
  model: z.string().optional(),
  resume: z.boolean().optional(),
  /** The approval mode and thinking the run gets there (a task an agent handed over); always-ask when absent. */
  controls: PeerTaskControls.optional(),
  /** Nobody watches its turns start (a schedule's or a task's run): `RunStart.unattended`. */
  unattended: z.boolean().optional(),
});
export const MainRunSend = z.object({
  type: z.literal("run_send"),
  runId: z.string(),
  text: z.string(),
  attachments: Attachments.optional(),
});
export const MainRunAnswer = z.object({
  type: z.literal("run_answer"),
  runId: z.string(),
  approvalId: z.string(),
  allow: z.boolean(),
  message: z.string().optional(),
});
export const MainRunReply = z.object({
  type: z.literal("run_reply"),
  runId: z.string(),
  questionId: z.string(),
  answer: z.string(),
});
export const MainRunUndo = z.object({
  type: z.literal("run_undo"),
  requestId: z.string(),
  runId: z.string(),
  checkpointId: z.string(),
});
export const MainRunStop = z.object({
  type: z.literal("run_stop"),
  requestId: z.string(),
  runId: z.string(),
});
/** Stops one running tool call of the run's turn there (`run_tool_cancel`). */
export const MainRunToolCancel = z.object({
  type: z.literal("run_tool_cancel"),
  requestId: z.string(),
  runId: z.string(),
  callId: z.string(),
});
/** The main computer's folders this worker may consult; sent after `welcome` and whenever they change. */
export const MainConsultable = z.object({ type: z.literal("consultable"), folders: z.array(MachineFolder) });
/**
 * The main computer's folders this worker's agents may start tasks in, with the engines and models a task
 * can run with there; sent like `consultable`.
 */
export const MainTaskable = z.object({
  type: z.literal("taskable"),
  folders: z.array(MachineFolder),
  engines: z.array(EngineInfo),
  models: z.array(MachineModel).optional(),
});
/** The answer to a `peer_task`: the task as it is now, or why not. */
export const MainPeerTaskResult = z.object({
  type: z.literal("peer_task_result"),
  requestId: z.string(),
  ok: z.boolean(),
  error: z.string().optional(),
  task: PeerTaskView.optional(),
});
/** A task this worker's agent handed to the main computer moved on (its run's status changed). */
export const MainPeerTaskUpdate = z.object({ type: z.literal("peer_task_update"), task: PeerTaskView });

export const MainToWorker = z.discriminatedUnion("type", [
  MainWelcome,
  MainRunStart,
  MainRunSend,
  MainRunAnswer,
  MainRunReply,
  MainRunUndo,
  MainRunStop,
  MainRunToolCancel,
  MainConsultable,
  MainTaskable,
  MainPeerTaskResult,
  MainPeerTaskUpdate,
  ConsultAsk,
  ConsultReply,
  ConsultCancel,
]);
export type MainToWorker = z.infer<typeof MainToWorker>;
