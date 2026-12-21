/**
 * This service as a worker of another Vidar (ADR 0016). `worker_join` (from the app or `bun run vidar
 * worker join <url> <code>`) trades the main service's one-time code for a worker token, keeps it in the OS
 * credential store and the main service's address in the `worker` row of `gateways`, then holds one
 * WebSocket open to the main service's remote listener, reconnecting with backoff.
 *
 * Over it the worker says what it offers (engines, home folder, projects, recent folders), sends a heartbeat,
 * and runs what the main service forwards with its own `RunManager`: a forwarded run is an ordinary run here
 * too, under the main service's run id, so it shows in this computer's app and the main service can resume
 * it later (ADR 0018). Its events go back; the prompts are not sent back, since the main service records
 * them itself. When the connection drops, the forwarded runs' engines are released here: the main service
 * has marked them interrupted, and the next message it forwards resumes them.
 */

import type { PeerListing } from "@vidar/harness";
import type { SecretStore } from "@vidar/llm";
import {
  type EngineInfo,
  type MachineFolder,
  type MachineInfo,
  type MachineModel,
  MainToWorker,
  type PeerTaskAction,
  type PeerTaskControls,
  type PeerTaskView,
  PROTOCOL_VERSION,
  parseFrame,
  type RunEvent,
  WORKER_JOIN_PATH,
  WORKER_SOCKET_PATH,
  WorkerJoined,
  type WorkerLinkView,
  type WorkerToMain,
} from "@vidar/protocol";
import type { Consultations } from "./consultations.ts";
import type { ServiceDatabase } from "./db.ts";
import { errorText } from "./gateway.ts";
import { CLOSE_PROTOCOL_MISMATCH, CLOSE_REMOVED } from "./machines.ts";
import { RequestError, type RunManager } from "./runs.ts";

const SETTINGS_ID = "worker";
const SECRET_ID = "worker:main";
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** How long a task request waits for the main computer's answer. */
const PEER_TASK_ANSWER_MS = 30_000;
/** Handed-over tasks the link view keeps. */
const TASKS_SHOWN = 20;
/** How this computer's consultations name the main computer (one link, so one peer). */
export const MAIN_PEER = "main";

interface Settings {
  url: string;
  name: string;
}

export interface WorkerLinkDeps {
  db: ServiceDatabase;
  secrets: SecretStore;
  runs: RunManager;
  consultations: Consultations;
  /** What this computer offers right now. */
  info(): MachineInfo;
  changed(): void;
  /** Stores a forwarded run's approval mode and thinking under its id before it starts (`RunControls.pin`). */
  pinControls?: (
    runId: string,
    params: { engine: MachineInfo["engines"][number]["id"]; cwd?: string },
    controls: PeerTaskControls,
  ) => Promise<void>;
}

export class WorkerLink {
  readonly #deps: WorkerLinkDeps;
  #settings: Settings | undefined;
  #token: string | undefined;
  #socket: WebSocket | undefined;
  #state: WorkerLinkView["state"] = "off";
  #error: string | undefined;
  #retryMs = RETRY_MIN_MS;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #heartbeat: ReturnType<typeof setInterval> | undefined;
  #stopped = false;
  /** Runs the main service forwarded over the current connection; their events go back. */
  readonly #forwarded = new Set<string>();
  /** Folders of the main computer this computer's agents may consult, as it last said. */
  #consultable: MachineFolder[] = [];
  /** Folders of the main computer this computer's agents may start tasks in, and what runs there. */
  #taskable: { folders: MachineFolder[]; engines: EngineInfo[]; models?: MachineModel[] } = {
    folders: [],
    engines: [],
  };
  /** Task requests waiting for the main computer's answer, by request id. */
  readonly #taskRequests = new Map<string, { done: (task?: PeerTaskView, error?: string) => void }>();
  /** Tasks this computer's agents handed to the main computer, as last reported, newest first. */
  #tasks: PeerTaskView[] = [];

  constructor(deps: WorkerLinkDeps) {
    this.#deps = deps;
    const stored = deps.db.getGatewayConfig(SETTINGS_ID) as Partial<Settings> | undefined;
    if (typeof stored?.url === "string" && typeof stored.name === "string")
      this.#settings = { url: stored.url, name: stored.name };
  }

  async start(): Promise<void> {
    if (!this.#settings) return;
    this.#token = (await this.#deps.secrets.get(SECRET_ID)) ?? undefined;
    if (this.#token && !this.#stopped) this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#disconnect();
  }

  view(): WorkerLinkView {
    return {
      state: this.#state,
      ...(this.#settings ? { url: this.#settings.url, name: this.#settings.name } : {}),
      ...(this.#error ? { error: this.#error } : {}),
      ...(this.#state === "online"
        ? {
            consultable: this.#consultable,
            taskable: this.#taskable.folders,
            mainEngines: this.#taskable.engines,
            ...(this.#taskable.models ? { mainModels: this.#taskable.models } : {}),
          }
        : {}),
      ...(this.#tasks.length > 0 ? { tasks: this.#tasks } : {}),
    };
  }

  /** The main computer as an agent here sees it; empty when this computer is no worker. */
  peers(): PeerListing[] {
    if (!this.#settings) return [];
    const online = this.#state === "online";
    const { folders, engines, models } = this.#taskable;
    return [
      {
        id: MAIN_PEER,
        name: `Main computer (${new URL(this.#settings.url).host})`,
        online,
        folders: this.#consultable,
        // Tasks only where the main computer's owner opened folders for them; consulting grants none.
        ...(online && folders.length > 0
          ? { engines, ...(models ? { models } : {}), tasks: { anyFolder: false, folders } }
          : {}),
      },
    ];
  }

  /** Whether a task id is one this computer's agents handed to the main computer. */
  handedOver(taskId: string): boolean {
    return this.#tasks.some((t) => t.taskId === taskId);
  }

  /** Asks the main computer to start, follow, message or stop a task there; resolves with the task as it is. */
  peerTask(request: PeerTaskAction): Promise<PeerTaskView> {
    if (this.#state !== "online") return Promise.reject(new Error("The main computer is not connected."));
    const requestId = crypto.randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<PeerTaskView>();
    const timer = setTimeout(() => {
      this.#taskRequests.delete(requestId);
      reject(new Error("The main computer did not answer."));
    }, PEER_TASK_ANSWER_MS);
    this.#taskRequests.set(requestId, {
      done: (task, error) => {
        clearTimeout(timer);
        if (task) {
          this.#remember(task);
          resolve(task);
        } else reject(new Error(error ?? "The main computer refused."));
      },
    });
    this.#send({ type: "peer_task", requestId, request });
    return promise;
  }

  #remember(task: PeerTaskView): void {
    const { existing: _existing, ...kept } = task;
    this.#tasks = [kept, ...this.#tasks.filter((t) => t.taskId !== task.taskId)].slice(0, TASKS_SHOWN);
    this.#deps.changed();
  }

  /** Asks the main computer's agent one question about one of the folders it opened for this computer. */
  consult(
    request: { folder: string; question: string; model: string },
    signal: AbortSignal,
  ): Promise<string> {
    if (this.#state !== "online") return Promise.reject(new Error("The main computer is not connected."));
    return this.#deps.consultations.ask(MAIN_PEER, (frame) => this.#send(frame), request, signal);
  }

  /** Joins the main service at `url` with its one-time code; replaces an earlier join. */
  async join(url: string, code: string, name: string): Promise<void> {
    const base = url.replace(/\/+$/, "");
    let response: Response;
    try {
      response = await fetch(new URL(WORKER_JOIN_PATH, `${base}/`), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: code.trim(), name }),
      });
    } catch (error) {
      throw new RequestError(`Could not reach ${base}: ${errorText(error)}`);
    }
    const body: unknown = await response.json().catch(() => undefined);
    const joined = WorkerJoined.safeParse(body);
    if (!response.ok || !joined.success) {
      const reason = (body as { error?: unknown } | undefined)?.error;
      throw new RequestError(
        typeof reason === "string" ? reason : `The main service answered ${response.status}.`,
      );
    }
    this.#disconnect();
    this.#settings = { url: base, name };
    this.#token = joined.data.token;
    await this.#deps.secrets.set(SECRET_ID, joined.data.token);
    this.#deps.db.setGatewayConfig(SETTINGS_ID, this.#settings);
    this.#error = undefined;
    this.#retryMs = RETRY_MIN_MS;
    this.#connect();
  }

  /** Stops working for the main service and forgets its token. */
  async leave(): Promise<void> {
    this.#disconnect();
    this.#settings = undefined;
    this.#token = undefined;
    this.#error = undefined;
    this.#state = "off";
    await this.#deps.secrets.delete(SECRET_ID);
    this.#deps.db.setGatewayConfig(SETTINGS_ID, {});
    this.#deps.changed();
  }

  /** An event of a run here: sent back when the main service forwarded it. */
  runEvent(runId: string, event: RunEvent): void {
    if (!this.#forwarded.has(runId)) return;
    // The main service records the prompts it sent itself.
    if (event.kind !== "message" || event.role !== "user") this.#send({ type: "run_event", runId, event });
  }

  runRaw(runId: string, line: string): void {
    if (this.#forwarded.has(runId)) this.#send({ type: "run_raw", runId, line });
  }

  #connect(): void {
    const settings = this.#settings;
    const token = this.#token;
    if (!settings || !token || this.#stopped) return;
    const target = new URL(WORKER_SOCKET_PATH, `${settings.url}/`);
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    this.#setState("connecting");
    const socket = new WebSocket(target.href, { headers: { authorization: `Bearer ${token}` } });
    this.#socket = socket;
    socket.addEventListener("open", () => {
      this.#send({ type: "hello", protocolVersion: PROTOCOL_VERSION, info: this.#deps.info() });
    });
    socket.addEventListener("message", (event) => {
      const message = parseFrame(MainToWorker, String(event.data));
      if (message) void this.#handle(message);
    });
    socket.addEventListener("close", (event) => {
      if (this.#socket !== socket) return;
      this.#socket = undefined;
      this.#dropped();
      if (event.code === CLOSE_REMOVED) {
        this.#error = `The main service at ${settings.url} removed this computer. Join it again with a new code.`;
        this.#setState("error");
        return;
      }
      if (event.code === CLOSE_PROTOCOL_MISMATCH) {
        this.#error = "The main service runs another version of Vidar. Update both to the same version.";
        this.#setState("error");
        return;
      }
      this.#error = `Not connected to ${settings.url}; trying again.`;
      this.#setState("error");
      this.#retry = setTimeout(() => this.#connect(), this.#retryMs);
      this.#retryMs = Math.min(this.#retryMs * 2, RETRY_MAX_MS);
    });
  }

  /** Closes the connection on purpose: no reconnect. */
  #disconnect(): void {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
    this.#dropped();
  }

  /** The connection is gone: the main service marked the forwarded runs interrupted, so they rest here too. */
  #dropped(): void {
    clearInterval(this.#heartbeat);
    this.#heartbeat = undefined;
    const forwarded = [...this.#forwarded];
    this.#forwarded.clear();
    for (const runId of forwarded) {
      void this.#deps.runs.release(runId, "The main service disconnected during this turn.").catch(() => {});
    }
    this.#consultable = [];
    this.#taskable = { folders: [], engines: [] };
    for (const [requestId, waiting] of this.#taskRequests) {
      this.#taskRequests.delete(requestId);
      waiting.done(undefined, "The main computer disconnected.");
    }
    this.#deps.consultations.drop(MAIN_PEER, "The main computer disconnected.");
  }

  async #handle(message: MainToWorker): Promise<void> {
    const { runs } = this.#deps;
    switch (message.type) {
      case "welcome":
        this.#error = undefined;
        this.#retryMs = RETRY_MIN_MS;
        clearInterval(this.#heartbeat);
        this.#heartbeat = setInterval(
          () => this.#send({ type: "heartbeat", info: this.#deps.info() }),
          message.heartbeatMs,
        );
        this.#setState("online");
        return;
      case "run_start":
        // Added first: the run reports while it starts.
        this.#forwarded.add(message.runId);
        try {
          if (message.resume) {
            // The run is stored here under the main service's id; this computer resumes its own engine.
            runs.send(message.runId, message.prompt);
          } else {
            // A handed-over task's approval mode and thinking are stored under the run's id first.
            if (message.controls) {
              if (!this.#deps.pinControls)
                throw new RequestError("This computer cannot take a run's controls.");
              await this.#deps.pinControls(
                message.runId,
                { engine: message.engine, ...(message.cwd === undefined ? {} : { cwd: message.cwd }) },
                message.controls,
              );
            }
            runs.start({
              id: message.runId,
              engine: message.engine,
              prompt: message.prompt,
              ...(message.cwd === undefined ? {} : { cwd: message.cwd }),
              ...(message.model === undefined ? {} : { model: message.model }),
              ...(message.unattended ? { unattended: true } : {}),
            });
          }
        } catch (error) {
          this.#send({
            type: "run_event",
            runId: message.runId,
            event: { kind: "error", message: errorText(error) },
          });
          this.#send({
            type: "run_event",
            runId: message.runId,
            event: { kind: "status", status: "failed" },
          });
        }
        return;
      case "run_send":
        this.#try(message.runId, (runId) =>
          runs.send(runId, message.text, undefined, undefined, message.attachments),
        );
        return;
      case "run_answer":
        this.#try(message.runId, (runId) =>
          runs.answer(runId, message.approvalId, {
            allow: message.allow,
            ...(message.message === undefined ? {} : { message: message.message }),
          }),
        );
        return;
      case "run_reply":
        this.#try(message.runId, (runId) => runs.reply(runId, message.questionId, message.answer));
        return;
      case "run_undo":
      case "run_tool_cancel":
      case "run_stop": {
        try {
          if (!this.#forwarded.has(message.runId))
            throw new RequestError("This conversation is not running on this computer.");
          if (message.type === "run_undo") await runs.undo(message.runId, message.checkpointId);
          else if (message.type === "run_tool_cancel") await runs.cancelTool(message.runId, message.callId);
          else await runs.stop(message.runId);
          this.#send({ type: "result", requestId: message.requestId, ok: true });
        } catch (error) {
          this.#send({ type: "result", requestId: message.requestId, ok: false, error: errorText(error) });
        }
        return;
      }
      case "consultable":
        this.#consultable = message.folders;
        this.#deps.changed();
        return;
      case "taskable":
        this.#taskable = {
          folders: message.folders,
          engines: message.engines,
          ...(message.models ? { models: message.models } : {}),
        };
        this.#deps.changed();
        return;
      case "peer_task_result": {
        const waiting = this.#taskRequests.get(message.requestId);
        if (!waiting) return;
        this.#taskRequests.delete(message.requestId);
        waiting.done(message.ok ? message.task : undefined, message.error);
        return;
      }
      case "peer_task_update":
        // Only tasks this computer handed over are followed here.
        if (this.handedOver(message.task.taskId)) this.#remember(message.task);
        return;
      case "consult":
      case "consult_reply":
      case "consult_cancel":
        // The main computer may consult this computer's own projects: it already runs work here.
        this.#deps.consultations.receive(
          MAIN_PEER,
          message,
          (frame) => this.#send(frame),
          this.#deps.info().projects,
        );
        return;
    }
  }

  /** Runs a step on a forwarded run; a refusal goes back as the run's error. */
  #try(runId: string, step: (runId: string) => void): void {
    if (!this.#forwarded.has(runId)) return;
    try {
      step(runId);
    } catch (error) {
      this.#send({ type: "run_event", runId, event: { kind: "error", message: errorText(error) } });
    }
  }

  #send(message: WorkerToMain): void {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }

  #setState(state: WorkerLinkView["state"]): void {
    this.#state = state;
    this.#deps.changed();
  }
}
