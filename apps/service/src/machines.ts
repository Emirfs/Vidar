/**
 * Machines (ADR 0016): second PCs joined to this service as workers. The owner opens a one-time code; the
 * other PC's Vidar trades it at the remote listener's join endpoint for a worker token (stored here only
 * as its SHA-256), then keeps a WebSocket open to the remote listener: outbound from the worker, so it
 * works through Tailscale or a Cloudflare tunnel without an open port there.
 *
 * A run on a worker is an ordinary run of this service whose engine forwards to the worker: the
 * `RunManager` stores its events, the board and inbox follow it, and approvals answered here go back. The
 * worker runs the real engine under the same run id and streams the events back. A worker that closes its
 * socket or misses three heartbeats is offline: its loaded runs are marked interrupted, and sending to one
 * is refused until the worker is back, when the worker resumes the run itself (ADR 0018).
 */
import { createHash, randomBytes } from "node:crypto";
import type { Engine, RunHandle, RunSink, RunStart } from "@vidar/engines";
import {
  type EngineId,
  type MachineFolder,
  type MachineInfo,
  type MachinesView,
  type MainToWorker,
  PROTOCOL_VERSION,
  parseFrame,
  WorkerToMain,
} from "@vidar/protocol";
import type { ServerWebSocket } from "bun";
import type { Consultations } from "./consultations.ts";
import type { ServiceDatabase, WorkerRow } from "./db.ts";
import { PairingCode } from "./gateway.ts";
import { type MachineEngines, RequestError } from "./runs.ts";
import type { Connection } from "./server.ts";

/** Marks Vidar's worker tokens, so one is recognisable when it leaks into a log or a paste. */
const TOKEN_PREFIX = "cpw_";
/** How often a worker sends a heartbeat; three missed ones make it offline. */
export const HEARTBEAT_MS = 15_000;
const MISSED_BEATS = 3;
/** How long a stop or an undo waits for the worker's answer. */
const ANSWER_MS = 30_000;
/** How often a connected worker's last-seen time is written. */
const SEEN_EVERY_MS = 60_000;
const NAME_CHARS = 60;

/** Close codes the main service ends a worker's socket with (4000-4999 are the application's). */
export const CLOSE_PROTOCOL_MISMATCH = 4001;
export const CLOSE_REMOVED = 4003;
export const CLOSE_SILENT = 4008;
export const CLOSE_REPLACED = 4009;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export interface MachinesOptions {
  /** How often workers send a heartbeat (tests use a short one). */
  heartbeatMs?: number;
}

interface Link {
  ws: ServerWebSocket<Connection>;
  /** The worker said hello: it is online. */
  greeted: boolean;
  lastBeat: number;
  info?: MachineInfo;
}

interface Forwarded {
  workerId: string;
  sink: RunSink;
}

export class Machines implements MachineEngines {
  readonly #db: ServiceDatabase;
  readonly #consultations: Consultations;
  readonly #changed: () => void;
  readonly #heartbeatMs: number;
  readonly #rows = new Map<string, WorkerRow>();
  readonly #pairing: PairingCode;
  /** The command shown with the open code. */
  #command = "";
  readonly #links = new Map<string, Link>();
  /** Live runs forwarded to a worker, by run id. */
  readonly #runs = new Map<string, Forwarded>();
  /** Stops and undos waiting for the worker's answer. */
  readonly #answers = new Map<string, { workerId: string; done: (error?: string) => void }>();
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    db: ServiceDatabase,
    changed: () => void,
    consultations: Consultations,
    options: MachinesOptions = {},
  ) {
    this.#db = db;
    this.#consultations = consultations;
    this.#changed = changed;
    this.#heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
    this.#pairing = new PairingCode(changed);
    for (const row of db.listWorkers()) this.#rows.set(row.id, row);
  }

  start(): void {
    this.#timer ??= setInterval(() => this.#checkBeats(), this.#heartbeatMs);
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** `local`: for the computer's own app, the only one shown the join code. */
  view(local: boolean): MachinesView {
    const pairing = this.#pairing.view();
    return {
      list: [...this.#rows.values()].map((row) => {
        const link = this.#links.get(row.id);
        const info = link?.info ?? row.info;
        return {
          id: row.id,
          name: row.name,
          online: link?.greeted === true,
          pairedAt: row.pairedAt,
          ...(row.lastSeenAt ? { lastSeenAt: row.lastSeenAt } : {}),
          ...(info ? { info } : {}),
          consultProjectIds: row.consultProjects,
        };
      }),
      ...(local && "pairingCode" in pairing
        ? {
            pairing: {
              code: pairing.pairingCode,
              expiresAt: pairing.pairingExpiresAt,
              command: this.#command,
            },
          }
        : {}),
    };
  }

  /** Opens a one-time code for a worker to join through `baseUrl`, the remote listener's address. */
  openPairing(baseUrl: string): void {
    this.#pairing.open();
    const code = this.#pairing.view();
    this.#command =
      "pairingCode" in code
        ? `bun run vidar worker join ${baseUrl.replace(/\/+$/, "")} ${code.pairingCode}`
        : "";
    this.#changed();
  }

  /** Trades the open code for a worker token, shown once and never stored. */
  join(code: string, name: string): { workerId: string; token: string } | undefined {
    if (!this.#pairing.claim(code)) return undefined;
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const row: WorkerRow = {
      id: crypto.randomUUID(),
      name:
        name
          .replace(/[\p{Cc}\s]+/gu, " ")
          .trim()
          .slice(0, NAME_CHARS) || "Second PC",
      tokenHash: hashToken(token),
      pairedAt: new Date().toISOString(),
      consultProjects: [],
    };
    this.#db.addWorker(row);
    this.#rows.set(row.id, row);
    this.#changed();
    return { workerId: row.id, token };
  }

  /** The worker a token belongs to; undefined for anything else. */
  authenticate(token: string | undefined): WorkerRow | undefined {
    if (!token?.startsWith(TOKEN_PREFIX)) return undefined;
    const hash = hashToken(token);
    for (const row of this.#rows.values()) if (row.tokenHash === hash) return row;
    return undefined;
  }

  /** Forgets a worker: its token stops working, its socket closes and its live runs are interrupted. */
  remove(workerId: string): void {
    const row = this.#rows.get(workerId);
    if (!row) throw new RequestError("This machine is no longer joined.");
    this.#rows.delete(workerId);
    this.#db.removeWorker(workerId);
    const link = this.#links.get(workerId);
    this.#offline(workerId, `${row.name} was removed from this service.`);
    link?.ws.close(CLOSE_REMOVED, "worker removed");
    this.#changed();
  }

  name(machineId: string): string | undefined {
    return this.#rows.get(machineId)?.name;
  }

  engine(machineId: string, engineId: EngineId): { engine: Engine; homeDir: string } {
    const row = this.#rows.get(machineId);
    if (!row) throw new RequestError("That machine is no longer joined.");
    const link = this.#links.get(machineId);
    if (!link?.greeted || !link.info) throw new RequestError(`${row.name} is offline.`);
    const offered = link.info.engines.find((e) => e.id === engineId);
    if (!offered?.ok)
      throw new RequestError(
        `That engine is not available on ${row.name}${offered?.reason ? `: ${offered.reason}` : "."}`,
      );
    const engine: Engine = {
      id: engineId,
      label: offered.label,
      available: async () => ({ ok: true }),
      start: (run, sink) => this.#forward(machineId, engineId, run, sink),
    };
    return { engine, homeDir: link.info.homeDir };
  }

  /** The other computers as a consulting agent here sees them: each with the folders it offers. */
  peers(): { id: string; name: string; online: boolean; folders: MachineFolder[] }[] {
    return [...this.#rows.values()].map((row) => {
      const link = this.#links.get(row.id);
      return {
        id: row.id,
        name: row.name,
        online: link?.greeted === true,
        folders: (link?.info ?? row.info)?.projects ?? [],
      };
    });
  }

  /** Asks a worker's agent one question about one of its projects. */
  consult(
    workerId: string,
    request: { folder: string; question: string; model: string },
    signal: AbortSignal,
  ): Promise<string> {
    const row = this.#rows.get(workerId);
    const link = this.#links.get(workerId);
    if (!row || !link?.greeted)
      return Promise.reject(new Error(`${row?.name ?? "That machine"} is offline.`));
    return this.#consultations.ask(workerId, (frame) => this.#send(link.ws, frame), request, signal);
  }

  /** Which projects of this computer a worker's agents may consult; it learns the change at once. */
  setConsult(workerId: string, projectIds: readonly string[]): void {
    const row = this.#rows.get(workerId);
    if (!row) throw new RequestError("This machine is no longer joined.");
    const known = new Set(this.#db.listProjects().map((p) => p.id));
    const ids = [...new Set(projectIds)];
    if (ids.some((id) => !known.has(id))) throw new RequestError("One of those projects no longer exists.");
    row.consultProjects = ids;
    this.#db.setWorkerConsult(workerId, ids);
    this.#announceConsultable(workerId);
    this.#changed();
  }

  /** Projects changed: every online worker learns which folders it may still consult. */
  projectsChanged(): void {
    for (const workerId of this.#links.keys()) this.#announceConsultable(workerId);
  }

  /** The folders a worker may consult here, from the projects that still exist. */
  #consultable(workerId: string): MachineFolder[] {
    const allowed = new Set(this.#rows.get(workerId)?.consultProjects ?? []);
    return this.#db
      .listProjects()
      .filter((p) => allowed.has(p.id))
      .map(({ name, path }) => ({ name, path }));
  }

  #announceConsultable(workerId: string): void {
    const link = this.#links.get(workerId);
    if (link?.greeted) this.#send(link.ws, { type: "consultable", folders: this.#consultable(workerId) });
  }

  // The worker's WebSocket on the remote listener.

  open(ws: ServerWebSocket<Connection>): void {
    const workerId = ws.data.workerId as string;
    const old = this.#links.get(workerId);
    if (old) {
      // The same worker connected again (a network change): the old socket is done.
      this.#offline(workerId, `${this.name(workerId) ?? "The machine"} reconnected.`);
      old.ws.close(CLOSE_REPLACED, "replaced by a new connection");
    }
    this.#links.set(workerId, { ws, greeted: false, lastBeat: Date.now() });
  }

  message(ws: ServerWebSocket<Connection>, raw: string | Buffer): void {
    const workerId = ws.data.workerId as string;
    const link = this.#links.get(workerId);
    if (link?.ws !== ws) return;
    const message = typeof raw === "string" ? parseFrame(WorkerToMain, raw) : undefined;
    if (!message) return;
    const now = Date.now();
    link.lastBeat = now;
    switch (message.type) {
      case "hello": {
        if (message.protocolVersion !== PROTOCOL_VERSION) {
          ws.close(CLOSE_PROTOCOL_MISMATCH, `main service speaks protocol v${PROTOCOL_VERSION}`);
          return;
        }
        link.greeted = true;
        this.#offer(workerId, link, message.info, now, true);
        const row = this.#rows.get(workerId);
        this.#send(ws, { type: "welcome", workerId, name: row?.name ?? "", heartbeatMs: this.#heartbeatMs });
        this.#announceConsultable(workerId);
        return;
      }
      case "heartbeat":
        if (link.greeted) this.#offer(workerId, link, message.info, now, false);
        return;
      case "run_event": {
        const run = this.#runs.get(message.runId);
        // A worker reports only the runs it was given: never another machine's.
        if (run?.workerId !== workerId) return;
        // Events flow until this service stops the run's engine here (released, failed, interrupted).
        run.sink.emit(message.event);
        return;
      }
      case "run_raw": {
        const run = this.#runs.get(message.runId);
        if (run?.workerId === workerId) run.sink.raw(message.line);
        return;
      }
      case "result": {
        const waiting = this.#answers.get(message.requestId);
        if (waiting?.workerId !== workerId) return;
        this.#answers.delete(message.requestId);
        waiting.done(message.ok ? undefined : (message.error ?? "The machine refused."));
        return;
      }
      case "consult":
      case "consult_reply":
      case "consult_cancel":
        // Checked against this computer's current projects on every question.
        if (link.greeted)
          this.#consultations.receive(
            workerId,
            message,
            (frame) => this.#send(ws, frame),
            this.#consultable(workerId),
          );
        return;
    }
  }

  close(ws: ServerWebSocket<Connection>): void {
    const workerId = ws.data.workerId as string;
    if (this.#links.get(workerId)?.ws !== ws) return;
    this.#offline(workerId, `${this.name(workerId) ?? "The machine"} went offline.`);
  }

  #offer(workerId: string, link: Link, info: MachineInfo, now: number, hello: boolean): void {
    const row = this.#rows.get(workerId);
    const changed = hello || JSON.stringify(info) !== JSON.stringify(link.info);
    link.info = info;
    if (!row) return;
    const due = row.lastSeenAt === undefined || now - Date.parse(row.lastSeenAt) >= SEEN_EVERY_MS;
    if (!changed && !due) return;
    row.lastSeenAt = new Date(now).toISOString();
    row.info = info;
    this.#db.setWorkerSeen(workerId, row.lastSeenAt, changed ? info : undefined);
    this.#changed();
  }

  /**
   * Drops a worker's link: its forwarded runs are interrupted (here; the worker releases its side) and its
   * pending answers fail.
   */
  #offline(workerId: string, reason: string): void {
    const link = this.#links.get(workerId);
    this.#links.delete(workerId);
    for (const [runId, run] of this.#runs) {
      if (run.workerId !== workerId) continue;
      this.#runs.delete(runId);
      run.sink.emit({ kind: "status", status: "interrupted", detail: reason });
    }
    for (const [requestId, waiting] of this.#answers) {
      if (waiting.workerId !== workerId) continue;
      this.#answers.delete(requestId);
      waiting.done(reason);
    }
    this.#consultations.drop(workerId, reason);
    if (link?.greeted) this.#changed();
  }

  #checkBeats(): void {
    const now = Date.now();
    for (const [workerId, link] of this.#links) {
      if (now - link.lastBeat <= this.#heartbeatMs * MISSED_BEATS) continue;
      this.#offline(workerId, `${this.name(workerId) ?? "The machine"} stopped answering.`);
      link.ws.close(CLOSE_SILENT, "heartbeat missed");
    }
  }

  #forward(workerId: string, engine: EngineId, run: RunStart, sink: RunSink): RunHandle {
    const { runId } = run;
    this.#runs.set(runId, { workerId, sink });
    const send = (message: MainToWorker) => {
      const link = this.#links.get(workerId);
      if (link) this.#send(link.ws, message);
    };
    send({
      type: "run_start",
      runId,
      cwd: run.cwd,
      engine,
      prompt: run.prompt,
      ...(run.model === undefined ? {} : { model: run.model }),
      // The worker keeps the run's own session; it only needs to know the run goes on.
      ...(run.resume === undefined ? {} : { resume: true }),
    });
    return {
      send: (text, _controls, _queue, attachments) =>
        send({
          type: "run_send",
          runId,
          text,
          ...(attachments?.length ? { attachments: [...attachments] } : {}),
        }),
      answer: (approvalId, decision) =>
        send({
          type: "run_answer",
          runId,
          approvalId,
          allow: decision.allow,
          ...(decision.message === undefined ? {} : { message: decision.message }),
        }),
      reply: (questionId, answer) => send({ type: "run_reply", runId, questionId, answer }),
      undo: (checkpointId) => this.#ask(workerId, { type: "run_undo", requestId: "", runId, checkpointId }),
      stop: async () => {
        try {
          // Ends the turn there if one is in progress; at rest the worker releases its engine by itself.
          await this.#ask(workerId, { type: "run_stop", requestId: "", runId });
        } catch {
          // The worker is gone or no longer has the run: nothing runs there to stop.
        }
        if (this.#runs.get(runId)?.sink === sink) this.#runs.delete(runId);
      },
    };
  }

  /** Sends a frame that the worker answers with a `result`; rejects with the worker's reason. */
  #ask(workerId: string, message: Extract<MainToWorker, { requestId: string }>): Promise<void> {
    const link = this.#links.get(workerId);
    if (!link) return Promise.reject(new Error(`${this.name(workerId) ?? "The machine"} is offline.`));
    const requestId = crypto.randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const timer = setTimeout(() => {
      this.#answers.delete(requestId);
      reject(new Error(`${this.name(workerId) ?? "The machine"} did not answer.`));
    }, ANSWER_MS);
    this.#answers.set(requestId, {
      workerId,
      done: (error) => {
        clearTimeout(timer);
        if (error === undefined) resolve();
        else reject(new Error(error));
      },
    });
    this.#send(link.ws, { ...message, requestId });
    return promise;
  }

  #send(ws: ServerWebSocket<Connection>, message: MainToWorker): void {
    ws.send(JSON.stringify(message));
  }
}
