/**
 * Machines: a second PC that runs work for this one (ADR 0016). Another cockpit service joins as a worker
 * with a one-time code, then keeps one WebSocket open to the main service's remote listener (outbound from
 * the worker, so it works through a tunnel). It tells which engines and folders it has, sends a heartbeat,
 * runs the runs the main service forwards, and streams their events back.
 *
 * The frames between the two services are defined here, like every client frame: the worker sends
 * `WorkerToMain`, the main service sends `MainToWorker`.
 */
import { z } from "zod";
import { EngineId, EngineInfo, RunEvent } from "./runs.ts";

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

/** What a worker offers: its engines, its home folder, its projects and recent run folders. */
export const MachineInfo = z.object({
  version: z.string(),
  engines: z.array(EngineInfo),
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
});
export type WorkerLinkView = z.infer<typeof WorkerLinkView>;

// Consultations, both directions (docs/learn/how-do-two-computers-consult.md).

/** Longest question an agent may send to another computer. */
export const CONSULT_QUESTION_CHARS = 2_000;
/** Longest answer that comes back. */
export const CONSULT_ANSWER_CHARS = 4_000;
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
  question: z.string().trim().min(1).max(CONSULT_QUESTION_CHARS),
  model: z.string().regex(/^[^/\s]+\/\S+$/),
  deadlineMs: z.number().int().min(1_000).max(CONSULT_DEADLINE_MS),
});
export type ConsultAsk = z.infer<typeof ConsultAsk>;
export const ConsultReply = z.object({
  type: z.literal("consult_reply"),
  consultId: z.uuid(),
  ok: z.boolean(),
  answer: z.string().max(CONSULT_ANSWER_CHARS).optional(),
  error: z.string().max(500).optional(),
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

export const WorkerToMain = z.discriminatedUnion("type", [
  WorkerHello,
  WorkerHeartbeat,
  WorkerRunEvent,
  WorkerRunRaw,
  WorkerResult,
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
});
export const MainRunSend = z.object({ type: z.literal("run_send"), runId: z.string(), text: z.string() });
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
/** The main computer's folders this worker may consult; sent after `welcome` and whenever they change. */
export const MainConsultable = z.object({ type: z.literal("consultable"), folders: z.array(MachineFolder) });

export const MainToWorker = z.discriminatedUnion("type", [
  MainWelcome,
  MainRunStart,
  MainRunSend,
  MainRunAnswer,
  MainRunReply,
  MainRunUndo,
  MainRunStop,
  MainConsultable,
  ConsultAsk,
  ConsultReply,
  ConsultCancel,
]);
export type MainToWorker = z.infer<typeof MainToWorker>;
