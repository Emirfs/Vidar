/**
 * WebSocket messages between the cockpit service and its clients.
 * This file is the single source of truth: the service and every client import these schemas,
 * and every frame is parsed with them on arrival.
 */
import { z } from "zod";
import { EngineId, RunEvent, RunStatus } from "./runs.ts";

export * from "./runs.ts";

/** Bumped on any breaking change to the messages below. */
export const PROTOCOL_VERSION = 2;

/** Default address of the local service. */
export const DEFAULT_SERVICE_PORT = 7420;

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

/**
 * Requests that change state carry an `id`; the service answers each with exactly one `ack`
 * carrying the same id, so a button can show progress and the error in place.
 */
const request = <Type extends string, Shape extends z.ZodRawShape>(type: Type, shape: Shape) =>
  z.object({ type: z.literal(type), id: z.string(), ...shape });

export const ProjectAdd = request("project_add", { path: z.string().min(1) });
export const ProjectRemove = request("project_remove", { projectId: z.string() });
export const RunStart = request("run_start", {
  projectId: z.string(),
  engine: EngineId,
  prompt: z.string().min(1),
  model: z.string().optional(),
});
export const RunSend = request("run_send", { runId: z.string(), text: z.string().min(1) });
export const RunAnswer = request("run_answer", {
  runId: z.string(),
  approvalId: z.string(),
  allow: z.boolean(),
  message: z.string().optional(),
});
export const RunStop = request("run_stop", { runId: z.string() });
/** Asks for a run's stored events; answered with `run_history`. */
export const RunOpen = request("run_open", { runId: z.string() });
/** Turns the raw frame stream of one run on or off for this client. */
export const RawWatch = request("raw_watch", { runId: z.string(), on: z.boolean() });

export const ClientMessage = z.discriminatedUnion("type", [
  HelloMessage,
  PingMessage,
  ProjectAdd,
  ProjectRemove,
  RunStart,
  RunSend,
  RunAnswer,
  RunStop,
  RunOpen,
  RawWatch,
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
  /** Messaging gateways that are configured; empty until F3. */
  gateways: z.array(z.string()),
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
  /** Set by `run_start` and `project_add`: the id of what was created. */
  createdId: z.string().optional(),
});
export type Ack = z.infer<typeof AckMessage>;

export const Project = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  addedAt: z.iso.datetime(),
});
export type Project = z.infer<typeof Project>;

export const PendingApproval = z.object({ approvalId: z.string(), tool: z.string(), summary: z.string() });
export type PendingApproval = z.infer<typeof PendingApproval>;

export const RunSummary = z.object({
  id: z.string(),
  projectId: z.string(),
  engine: EngineId,
  /** First line of the first prompt. */
  title: z.string(),
  status: RunStatus,
  model: z.string().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  pendingApprovals: z.array(PendingApproval),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  costIsEstimate: z.boolean(),
});
export type RunSummary = z.infer<typeof RunSummary>;

export const EngineInfo = z.object({
  id: EngineId,
  label: z.string(),
  ok: z.boolean(),
  reason: z.string().optional(),
  version: z.string().optional(),
});
export type EngineInfo = z.infer<typeof EngineInfo>;

/** Everything the UI lists. Sent after `welcome` and again, whole, whenever any of it changes. */
export const WorkspaceState = z.object({
  projects: z.array(Project),
  /** Newest first; live runs plus the most recent finished ones. */
  runs: z.array(RunSummary),
  engines: z.array(EngineInfo),
  /** Git repositories found under the project roots that are not projects yet. */
  suggestions: z.array(z.string()),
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
