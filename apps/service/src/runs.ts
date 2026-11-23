import type { Engine, RunHandle, RunResume, TranscriptMessage } from "@cockpit/engines";
import {
  type ApprovalDecision,
  type EngineId,
  isBusy,
  OWNER_USER_ID,
  type PendingApproval,
  type PendingQuestion,
  type RunEvent,
  type RunSummary,
  type StoredRunEvent,
} from "@cockpit/protocol";
import type { RunRow, ServiceDatabase } from "./db.ts";
import { projectFor, resolveFolder } from "./projects.ts";

/** How many runs the workspace state lists: the newest ones up to this count. */
const LISTED_RUNS = 50;
/** How long a run's engine stays loaded once its turn is over; the next message after that resumes it. */
export const RELEASE_AFTER_MS = 10 * 60_000;

/** A run whose engine is loaded: it works, waits, or was at rest for less than the release delay. */
interface LoadedRun {
  row: RunRow;
  handle: RunHandle;
  seq: number;
  pending: Map<string, PendingApproval>;
  questions: Map<string, PendingQuestion>;
  /** Checkpoints the engine still holds. */
  undoable: Set<string>;
  release?: ReturnType<typeof setTimeout>;
}

export interface RunListener {
  event(runId: string, stored: StoredRunEvent): void;
  raw(runId: string, line: string): void;
  /** The run list (statuses, approvals, totals) changed. */
  changed(): void;
}

/** Thrown for requests the user can fix; the message is shown next to the button that sent it. */
export class RequestError extends Error {}

/** Engines on joined workers (ADR 0016): a run there is a run here whose engine forwards to the worker. */
export interface MachineEngines {
  /** The engine on that machine and its home folder; throws a `RequestError` while it is offline. */
  engine(machineId: string, engineId: EngineId): { engine: Engine; homeDir: string };
}

/**
 * What a new run needs; `ownerUserId` is the owner when omitted, `machineId` this computer, `forward` the
 * gateways' default for new conversations.
 */
export interface RunParams {
  cwd?: string;
  projectId?: string;
  engine: EngineId;
  prompt: string;
  model?: string;
  accountId?: string;
  ownerUserId?: string;
  machineId?: string;
  forward?: boolean;
  /** The run's id; a worker uses the main service's, so the main service can resume it later. */
  id?: string;
}

export interface RunManagerOptions {
  /** How long an engine stays loaded after its turn (tests use a short one). */
  releaseAfterMs?: number;
}

/** The model a run from before ADR 0018 goes on with: the last one its engine reported. */
function legacyModel(row: RunRow, events: readonly StoredRunEvent[]): string | undefined {
  if (row.engine === "claude") return row.model;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]?.event;
    if (event?.kind !== "model") continue;
    return event.provider === undefined ? event.model : `${event.provider}/${event.model}`;
  }
  return row.model;
}

/**
 * Owns every run: starts and resumes engines, persists each event before forwarding it, and keeps the
 * summary (status, pending approvals, token totals) that the run list shows. A run never ends (ADR 0018):
 * its engine is released after a while at rest, on failure or when the service stops, and the next
 * message starts a new one that goes on with the conversation.
 */
export class RunManager {
  readonly #loaded = new Map<string, LoadedRun>();
  readonly #engines: Map<EngineId, Engine>;
  readonly #releaseAfterMs: number;

  constructor(
    private readonly db: ServiceDatabase,
    engines: readonly Engine[],
    private readonly listener: RunListener,
    /** Where a run starts when neither a folder nor a project is given. */
    private readonly homeDir: string,
    /** Whether a new run is sent to the gateways when its starter does not say. */
    private readonly forwardByDefault: () => boolean,
    private readonly machines?: MachineEngines,
    options: RunManagerOptions = {},
  ) {
    this.#engines = new Map(engines.map((engine) => [engine.id, engine]));
    this.#releaseAfterMs = options.releaseAfterMs ?? RELEASE_AFTER_MS;
  }

  start(params: RunParams): string {
    let engine: Engine | undefined;
    let cwd: string;
    if (params.machineId !== undefined) {
      if (!this.machines) throw new RequestError("This service has no other machines.");
      if (params.projectId !== undefined)
        throw new RequestError("Projects are folders on this computer; give a folder on the other machine.");
      const remote = this.machines.engine(params.machineId, params.engine);
      engine = remote.engine;
      // The worker checks the folder; it is stored as given.
      cwd = params.cwd?.trim() || remote.homeDir;
    } else {
      engine = this.#engines.get(params.engine);
      if (!engine) throw new RequestError(`Engine ${params.engine} is not installed in this service.`);
      let folder = params.cwd;
      if (folder === undefined && params.projectId !== undefined) {
        folder = this.db.listProjects().find((p) => p.id === params.projectId)?.path;
        if (folder === undefined) throw new RequestError("That project no longer exists.");
      }
      cwd = resolveFolder(folder ?? this.homeDir);
    }

    const now = new Date().toISOString();
    const row: RunRow = {
      id: params.id ?? crypto.randomUUID(),
      cwd,
      engine: params.engine,
      ownerUserId: params.ownerUserId ?? OWNER_USER_ID,
      ...(params.machineId === undefined ? {} : { machineId: params.machineId }),
      title: params.prompt.trim().split("\n")[0]?.slice(0, 120) || "Untitled run",
      status: "starting",
      model: params.model,
      ...(params.model === undefined ? {} : { requestedModel: params.model }),
      ...(params.accountId === undefined ? {} : { accountId: params.accountId }),
      createdAt: now,
      updatedAt: now,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costIsEstimate: false,
      forward: params.forward ?? this.forwardByDefault(),
    };
    this.db.insertRun(row);
    this.#load(row, engine, params.prompt, 0, params.model);
    return row.id;
  }

  /** The next message; a run whose engine was released resumes it first. */
  send(runId: string, text: string): void {
    const loaded = this.#loaded.get(runId);
    if (loaded) {
      if (isBusy(loaded.row.status))
        throw new RequestError("The agent is still working; wait for it or stop the turn.");
      clearTimeout(loaded.release);
      this.#record(loaded, { kind: "message", role: "user", text });
      loaded.handle.send(text);
      return;
    }
    const row = this.db.getRun(runId);
    if (!row) throw new RequestError("This conversation no longer exists.");
    const engine = this.#engineFor(row);
    const events = this.db.listEvents(runId);
    const transcript = events.flatMap(({ event }): TranscriptMessage[] =>
      event.kind === "message" ? [{ role: event.role, text: event.text }] : [],
    );
    const resume: RunResume = {
      ...(row.session === undefined ? {} : { session: row.session }),
      context: this.db.listRunContext(runId),
      transcript,
      turns: transcript.filter((message) => message.role === "user").length,
    };
    const model = row.requestedModel ?? legacyModel(row, events);
    this.#load(row, engine, text, events.at(-1)?.seq ?? 0, model, resume);
  }

  answer(runId: string, approvalId: string, decision: ApprovalDecision): void {
    const loaded = this.#loaded.get(runId);
    if (!loaded?.pending.has(approvalId))
      throw new RequestError(
        "This approval was already answered, or it expired when the agent was restarted.",
      );
    loaded.handle.answer(approvalId, decision);
  }

  reply(runId: string, questionId: string, answer: string): void {
    const loaded = this.#loaded.get(runId);
    if (!loaded?.questions.has(questionId))
      throw new RequestError(
        "This question was already answered, or it expired when the agent was restarted.",
      );
    if (loaded.handle.reply === undefined) throw new RequestError("This engine does not ask questions.");
    loaded.handle.reply(questionId, answer);
  }

  /** Puts back the files a checkpoint recorded; the engine keeps the snapshots, so only while it is loaded. */
  async undo(runId: string, checkpointId: string): Promise<void> {
    const loaded = this.#loaded.get(runId);
    if (loaded !== undefined && isBusy(loaded.row.status)) {
      throw new RequestError("Changes can be undone only once the agent has finished its turn.");
    }
    const undo = loaded?.handle.undo;
    if (loaded !== undefined && undo === undefined)
      throw new RequestError("This engine keeps no checkpoints.");
    if (undo === undefined || !loaded?.undoable.has(checkpointId)) {
      throw new RequestError(
        "These changes were already undone, or the agent was restarted since and no longer holds them.",
      );
    }
    try {
      await loaded.handle.undo?.(checkpointId);
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
  }

  /** Stops the turn in progress (`cancelled`); the run stays and the next message resumes it. */
  async stop(runId: string): Promise<void> {
    const loaded = this.#loaded.get(runId);
    if (!loaded) {
      if (!this.db.getRun(runId)) throw new RequestError("This conversation no longer exists.");
      return;
    }
    if (!isBusy(loaded.row.status)) return;
    await loaded.handle.stop();
    if (this.#loaded.get(runId) !== loaded) return;
    // A forwarded run already reported the worker's own `cancelled`.
    if (isBusy(loaded.row.status)) this.#record(loaded, { kind: "status", status: "cancelled" });
    await this.#unload(loaded);
  }

  /**
   * Ends the run's engine and keeps the run: the next message resumes it. A turn in progress is cut off
   * and marked `interrupted` with `detail`. Unknown or released runs are left alone.
   */
  async release(runId: string, detail = "The agent was released during this turn."): Promise<void> {
    const loaded = this.#loaded.get(runId);
    if (!loaded) return;
    if (isBusy(loaded.row.status)) {
      // Recording `interrupted` unloads the run and stops its engine.
      this.#record(loaded, { kind: "status", status: "interrupted", detail });
      await loaded.handle.stop().catch(() => {});
      return;
    }
    await this.#unload(loaded);
  }

  /** The service is stopping: every engine ends, every run stays. */
  async stopAll(): Promise<void> {
    await Promise.allSettled(
      [...this.#loaded.keys()].map((runId) => this.release(runId, "The service stopped during this turn.")),
    );
  }

  /** The run list; with `visibleTo`, as a member or viewer sees it (`ServiceDatabase.listRuns`). */
  summaries(visibleTo?: string): RunSummary[] {
    const projects = this.db.listProjects();
    return this.db.listRuns(LISTED_RUNS, visibleTo).map((stored) => {
      const loaded = this.#loaded.get(stored.id);
      // Resume details stay in the service.
      const { session: _s, requestedModel: _m, accountId: _a, ...row } = loaded?.row ?? stored;
      // Projects are folders on this computer; a worker's folders are its own.
      const projectId = row.machineId === undefined ? projectFor(row.cwd, projects)?.id : undefined;
      return {
        ...row,
        ...(projectId === undefined ? {} : { projectId }),
        pendingApprovals: loaded ? [...loaded.pending.values()] : [],
        pendingQuestions: loaded ? [...loaded.questions.values()] : [],
        undoable: loaded ? [...loaded.undoable] : [],
      };
    });
  }

  /** Who started a run, loaded or stored; undefined for an unknown id. */
  ownerOf(runId: string): string | undefined {
    return (this.#loaded.get(runId)?.row ?? this.db.getRun(runId))?.ownerUserId;
  }

  /** Whether the run's answers and finish go to the gateways; false for an unknown id. */
  forwards(runId: string): boolean {
    return (this.#loaded.get(runId)?.row ?? this.db.getRun(runId))?.forward ?? false;
  }

  /** Sends the run's answers and finish to the gateways, or stops doing so. */
  setForward(runId: string, forward: boolean): void {
    const row = this.#loaded.get(runId)?.row ?? this.db.getRun(runId);
    if (!row) throw new RequestError("This conversation no longer exists.");
    row.forward = forward;
    this.db.updateRun(row);
    this.listener.changed();
  }

  /** A removed user's loaded runs pass to `to`, as their stored rows already did. */
  handOver(from: string, to: string): void {
    for (const loaded of this.#loaded.values())
      if (loaded.row.ownerUserId === from) loaded.row.ownerUserId = to;
  }

  /** The engine that resumes a stored run: on its machine, which must be online. */
  #engineFor(row: RunRow): Engine {
    if (row.machineId === undefined) {
      const engine = this.#engines.get(row.engine);
      if (!engine) throw new RequestError(`Engine ${row.engine} is not installed in this service.`);
      return engine;
    }
    if (!this.machines) throw new RequestError("This conversation ran on another machine, which left.");
    try {
      return this.machines.engine(row.machineId, row.engine).engine;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new RequestError(`${reason} This conversation goes on there once it is back.`);
    }
  }

  /** Starts an engine for the run with `prompt` as its next turn and keeps it loaded. */
  #load(
    row: RunRow,
    engine: Engine,
    prompt: string,
    seq: number,
    model: string | undefined,
    resume?: RunResume,
  ): void {
    const loaded: LoadedRun = {
      row,
      handle: undefined as unknown as RunHandle,
      seq,
      pending: new Map(),
      questions: new Map(),
      undoable: new Set(),
    };
    this.#loaded.set(row.id, loaded);
    this.#record(loaded, { kind: "message", role: "user", text: prompt });
    // An engine released since may still report; only the loaded one may change the run.
    const current = () => this.#loaded.get(row.id) === loaded;
    const handle = engine.start(
      {
        runId: row.id,
        cwd: row.cwd,
        prompt,
        ...(model === undefined ? {} : { model }),
        ...(row.accountId === undefined ? {} : { accountId: row.accountId }),
        ...(resume === undefined ? {} : { resume }),
      },
      {
        emit: (event) => {
          if (current()) this.#record(loaded, event);
        },
        raw: (line) => this.listener.raw(row.id, line),
        session: (ref) => {
          if (!current() || row.session === ref) return;
          row.session = ref;
          this.db.updateRun(row);
        },
        context: (entry) => {
          if (current()) this.db.appendRunContext(row.id, entry);
        },
      },
    );
    loaded.handle = handle;
    // An engine can fail while starting (e.g. no model): it is spent before its handle was known here.
    if (!current()) void handle.stop().catch(() => {});
    this.listener.changed();
  }

  /** Forgets the run's engine and stops it; the stored run stays. */
  #unload(loaded: LoadedRun): Promise<void> {
    if (this.#loaded.get(loaded.row.id) === loaded) this.#loaded.delete(loaded.row.id);
    clearTimeout(loaded.release);
    loaded.pending.clear();
    loaded.questions.clear();
    loaded.undoable.clear();
    this.listener.changed();
    // Undefined only while the engine is still starting; `#load` stops it then.
    return loaded.handle === undefined ? Promise.resolve() : loaded.handle.stop().catch(() => {});
  }

  #record(loaded: LoadedRun, event: RunEvent): void {
    const at = new Date().toISOString();
    const stored: StoredRunEvent = { seq: ++loaded.seq, at, event };
    const { row } = loaded;
    this.db.appendEvent(row.id, stored);

    let summaryChanged = false;
    switch (event.kind) {
      case "status":
        row.status = event.status;
        summaryChanged = true;
        break;
      case "approval":
        loaded.pending.set(event.approvalId, {
          approvalId: event.approvalId,
          tool: event.tool,
          summary: event.summary,
        });
        summaryChanged = true;
        break;
      case "approval_resolved":
        summaryChanged = loaded.pending.delete(event.approvalId);
        break;
      case "question":
        loaded.questions.set(event.questionId, {
          questionId: event.questionId,
          question: event.question,
          options: event.options,
          allowText: event.allowText,
        });
        summaryChanged = true;
        break;
      case "question_answered":
        summaryChanged = loaded.questions.delete(event.questionId);
        break;
      case "checkpoint":
        loaded.undoable.add(event.checkpointId);
        summaryChanged = true;
        break;
      case "checkpoint_undone":
        summaryChanged = loaded.undoable.delete(event.checkpointId);
        break;
      case "usage":
        row.inputTokens += event.inputTokens + event.cacheReadTokens + event.cacheWriteTokens;
        row.outputTokens += event.outputTokens;
        row.costUsd += event.costUsd ?? 0;
        row.costIsEstimate ||= event.costIsEstimate;
        row.model = event.model;
        summaryChanged = true;
        break;
      case "model":
        row.model = event.model;
        summaryChanged = true;
        break;
    }
    row.updatedAt = at;
    this.db.updateRun(row);
    this.listener.event(row.id, stored);

    if (event.kind === "status" && this.#loaded.get(row.id) === loaded) {
      if (event.status === "failed" || event.status === "interrupted") {
        // The engine is spent or gone; the next message starts a new one.
        void this.#unload(loaded);
      } else if (isBusy(event.status)) {
        clearTimeout(loaded.release);
      } else {
        // At rest: nothing can wait for an answer any more.
        loaded.pending.clear();
        loaded.questions.clear();
        clearTimeout(loaded.release);
        loaded.release = setTimeout(() => void this.release(row.id), this.#releaseAfterMs);
        loaded.release.unref?.();
      }
    }
    if (summaryChanged) this.listener.changed();
  }
}
