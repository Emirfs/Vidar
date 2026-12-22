import type { CompactOutcome, Engine, RunHandle, RunResume, TranscriptMessage } from "@vidar/engines";
import { keptCheckpoints } from "@vidar/harness";
import {
  type ApprovalDecision,
  ApprovalMode,
  type Attachment,
  attachmentRefs,
  classifyFailure,
  type EngineId,
  isBusy,
  OWNER_USER_ID,
  type PendingApproval,
  type PendingQuestion,
  type QueuedMessage,
  type QueueMode,
  type RunEvent,
  type RunFailure,
  type RunSummary,
  type StoredRunEvent,
  TRANSIENT_FAILURES,
} from "@vidar/protocol";
import type { RunRow, ServiceDatabase } from "./db.ts";
import { HelperTracker } from "./helpers.ts";
import { logFailure } from "./log.ts";
import { projectFor, resolveFolder } from "./projects.ts";
import { TurnTracker } from "./turn-tracker.ts";

/** How many runs the workspace state lists: the newest ones up to this count, unused failures apart. */
const LISTED_RUNS = 50;
/**
 * How many runs that failed without using a token the list adds apart from `LISTED_RUNS`: enough to see
 * that something keeps failing, never so many that they push real conversations out.
 */
const LISTED_UNUSED_FAILURES = 20;
/** How many days a run that failed without using a token is kept; the service deletes older ones daily. */
export const UNUSED_FAILURE_DAYS = 7;
/** How long a run's engine stays loaded once its turn is over; the next message after that resumes it. */
export const RELEASE_AFTER_MS = 10 * 60_000;
/** How long a transient failure waits before its automatic retry. */
export const RETRY_AFTER_MS = 5_000;
/** Automatic retries per user turn: one, so a failure that does not clear by itself reaches the user soon. */
const MAX_RETRIES = 1;
/**
 * Starts the detail of the `working` status that marks an automatic retry. A worker's runs report their
 * retries the same way, which is how the main service counts them.
 */
export const RETRY_NOTE = "Retrying once after a temporary failure: ";
/** The follow-up an automatic retry sends: neutral, so the agent simply goes on. */
export const RETRY_PROMPT =
  "The last attempt stopped on a temporary error. Please continue where you left off.";

/** The stored event of a user's message: its text and, by name, what it carried. */
function userMessage(text: string, files: readonly Attachment[] | undefined): RunEvent {
  const attachments = attachmentRefs(files);
  return { kind: "message", role: "user", text, ...(attachments ? { attachments } : {}) };
}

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
  /** Helper agents of Vidar's own engine (its `task` tool). */
  helpers: HelperTracker;
  /** Automatic retries of the current user turn. */
  retries: number;
  /** The last error since the agent's last message: what the turn failed with, if it ends now. */
  turnError?: string;
  /** An automatic retry waiting to start. */
  retry?: ReturnType<typeof setTimeout>;
  /** Messages sent while a turn worked that have not reached the model, oldest first. */
  queue: QueuedRunMessage[];
}

/**
 * A queued message of a run. `handed`: the engine holds it and reports its delivery (Vidar's own);
 * otherwise the service keeps it and sends it once the run is at rest.
 */
interface QueuedRunMessage extends QueuedMessage {
  controls?: unknown;
  handed: boolean;
  /** What the message carries to the model; `attachments` (the refs) is what the queue shows. */
  files?: readonly Attachment[];
}

export interface RunListener {
  event(runId: string, stored: StoredRunEvent): void;
  raw(runId: string, line: string): void;
  /** Live text of a Vidar run's agent (its answer or thinking), not stored. */
  stream?(runId: string, stream: "text" | "thinking", text: string): void;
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
  /** The schedule whose fires drive the run (`RunSummary.scheduleId`). */
  scheduleId?: string;
  /**
   * Nobody watches its turns start: a schedule's or a task's run. Kept with the run, so every engine it
   * gets, resumes included, hears it (`RunStart.unattended`).
   */
  unattended?: boolean;
}

export interface RunManagerOptions {
  /** How long an engine stays loaded after its turn (tests use a short one). */
  releaseAfterMs?: number;
  /** How long a transient failure waits before it is retried (tests use a short one). */
  retryAfterMs?: number;
  /**
   * The run's turn controls (`RunControls`), sent with every message its engine gets; engines other than
   * Vidar's ignore them.
   */
  controls?: (runId: string) => unknown;
  /** The model a run of Vidar's own agent on this computer takes when its starter names none. */
  defaultModel?: () => string | undefined;
}

const MODEL_REF = /^[^/\s]+\/\S+$/;

/** Everything a model call read: how full the context was. */
function promptTokensOf(usage: Extract<RunEvent, { kind: "usage" }>): number {
  return usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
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
 * A run's failure read back from its last turn's events, for runs that ended before this service started:
 * the same rule `#settle` follows. The retry prompt does not start a turn; the retry marks are its retries.
 */
function failureFrom(events: readonly StoredRunEvent[], failed: boolean): RunFailure | null {
  let detail: string | undefined;
  let lastError: string | undefined;
  /** Something later than an error went on with the turn (an answer, a retry): that error no longer counts. */
  let goneOn = false;
  let retries = 0;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]?.event;
    if (event === undefined) continue;
    if (event.kind === "message") {
      if (event.role === "user" && event.text !== RETRY_PROMPT) break;
      goneOn = true;
    } else if (event.kind === "status" && event.detail?.startsWith(RETRY_NOTE)) {
      retries++;
      goneOn = true;
    } else if (event.kind === "status" && event.status === "failed") {
      detail ??= event.detail;
    } else if (event.kind === "error" && !goneOn) {
      lastError ??= event.message;
    }
  }
  const message = detail ?? lastError ?? (failed ? "The turn failed." : undefined);
  return message === undefined ? null : { class: classifyFailure(message), message, retries };
}

/**
 * Owns every run: starts and resumes engines, persists each event before forwarding it, and keeps the
 * summary (status, pending approvals, token totals) that the run list shows. A run never ends (ADR 0018):
 * its engine is released after a while at rest, on failure or when the service stops, and the next
 * message starts a new one that goes on with the conversation.
 */
/** The approval mode in a run's stored controls, as `RunStart.approvals` (Claude Code reads it there). */
function approvalsFrom(controls: unknown): { approvals?: ApprovalMode } {
  if (typeof controls !== "object" || controls === null || !("approvals" in controls)) return {};
  const parsed = ApprovalMode.safeParse((controls as { approvals: unknown }).approvals);
  return parsed.success ? { approvals: parsed.data } : {};
}

export class RunManager {
  readonly #loaded = new Map<string, LoadedRun>();
  /** Queued messages whose sender wants to know whether they reached the model, by queue id. */
  readonly #tracked = new Map<string, (reached: boolean) => void>();
  readonly #engines: Map<EngineId, Engine>;
  readonly #releaseAfterMs: number;
  readonly #retryAfterMs: number;
  readonly #controls: (runId: string) => unknown;
  readonly #defaultModel: () => string | undefined;
  /** Each run's last failure; null once known to have none (`#failureOf` reads older runs' back once). */
  readonly #failures = new Map<string, RunFailure | null>();
  /** Each run's latest main-agent usage; null when it reported none (`#contextOf`). */
  readonly #contextTokens = new Map<string, Extract<RunEvent, { kind: "usage" }> | null>();
  /** Each run's turn in progress and last answer, for Home (`RunSummary.turn`, `lastAnswer`). */
  readonly #turns = new TurnTracker();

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
    this.#retryAfterMs = options.retryAfterMs ?? RETRY_AFTER_MS;
    this.#controls = options.controls ?? (() => undefined);
    this.#defaultModel = options.defaultModel ?? (() => undefined);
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
    // Vidar's own agent with no model named takes the default one; another computer picks from its own.
    const model =
      params.model ??
      (params.engine === "vidar" && params.machineId === undefined ? this.#defaultModel() : undefined);
    // Refused before a row exists: a run that can only fail would sit in the list as a dead conversation.
    const refused = engine.refuse?.({ model });
    if (refused !== undefined) throw new RequestError(refused);

    const now = new Date().toISOString();
    const row: RunRow = {
      id: params.id ?? crypto.randomUUID(),
      cwd,
      engine: params.engine,
      ownerUserId: params.ownerUserId ?? OWNER_USER_ID,
      ...(params.machineId === undefined ? {} : { machineId: params.machineId }),
      title: params.prompt.trim().split("\n")[0]?.slice(0, 120) || "Untitled run",
      status: "starting",
      model,
      ...(model === undefined ? {} : { requestedModel: model }),
      ...(params.accountId === undefined ? {} : { accountId: params.accountId }),
      createdAt: now,
      updatedAt: now,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costIsEstimate: false,
      forward: params.forward ?? this.forwardByDefault(),
      ...(params.scheduleId === undefined ? {} : { scheduleId: params.scheduleId }),
      ...(params.unattended ? { unattended: true as const } : {}),
    };
    this.db.insertRun(row);
    this.#load(row, engine, params.prompt, 0, model);
    return row.id;
  }

  /**
   * The next message. At rest it starts a turn (a run whose engine was released resumes it first); while
   * a turn works it waits in the run's queue, as a steer unless `mode` says follow-up. `reached` hears once
   * whether it reached the model (false: it was taken out of the queue first).
   */
  send(
    runId: string,
    text: string,
    mode?: QueueMode,
    reached?: (reached: boolean) => void,
    attachments?: readonly Attachment[],
  ): void {
    const files = attachments?.length ? attachments : undefined;
    const loaded = this.#loaded.get(runId);
    const row = loaded?.row ?? this.db.getRun(runId);
    if (!row) throw new RequestError("This conversation no longer exists.");
    if (files && row.engine !== "vidar")
      throw new RequestError("Only Vidar's own agent takes images and files; send the text alone.");
    if (loaded) {
      if (isBusy(loaded.row.status)) this.#enqueue(loaded, text, mode ?? "steer", reached, files);
      else {
        reached?.(true);
        this.#deliver(loaded, text, this.#controls(runId), files);
      }
      return;
    }
    if (files) {
      // A released engine starts at rest, then gets the message with what it carries.
      this.#resume(row, undefined, 0);
      const started = this.#loaded.get(runId);
      if (!started) throw new RequestError("The run's agent could not start.");
      this.#deliver(started, text, this.#controls(runId), files);
    } else this.#resume(row, text, 0);
    reached?.(true);
  }

  /** Tells a queued message's sender whether it reached the model. */
  #tellQueued(id: string, reached: boolean): void {
    const tracked = this.#tracked.get(id);
    if (!tracked) return;
    this.#tracked.delete(id);
    tracked(reached);
  }

  /** Drops a queued message before it reaches the model. */
  unqueue(runId: string, id: string): void {
    const loaded = this.#loaded.get(runId);
    const index = loaded?.queue.findIndex((message) => message.id === id) ?? -1;
    const message = loaded?.queue[index];
    if (!loaded || !message || (message.handed && loaded.handle.unqueue?.(id) !== true))
      throw new RequestError("This message already reached the agent.");
    loaded.queue.splice(index, 1);
    this.#tellQueued(id, false);
    this.listener.changed();
  }

  /** Stops one running tool call of the run's turn; the turn goes on (`run_tool_cancel`). */
  async cancelTool(runId: string, callId: string): Promise<void> {
    const loaded = this.#loaded.get(runId);
    if (!loaded) {
      if (!this.db.getRun(runId)) throw new RequestError("This conversation no longer exists.");
      throw new RequestError("This tool call is no longer running.");
    }
    if (loaded.handle.cancelTool === undefined)
      throw new RequestError("Only Vidar's own agent can stop one tool call; stop the turn instead.");
    if ((await loaded.handle.cancelTool(callId)) !== true)
      throw new RequestError("This tool call is no longer running.");
  }

  /** Starts a turn with `text` on the loaded engine, which is at rest. */
  #deliver(loaded: LoadedRun, text: string, controls: unknown, files?: readonly Attachment[]): void {
    clearTimeout(loaded.release);
    // A new turn: its failure and retries start over.
    const failed = this.#failures.get(loaded.row.id) != null;
    this.#failures.set(loaded.row.id, null);
    loaded.retries = 0;
    this.#record(loaded, userMessage(text, files));
    loaded.handle.send(text, controls, undefined, files);
    if (failed) this.listener.changed();
  }

  /**
   * Queues a message of a busy run. An engine that queues gets it at once and reports its delivery; during
   * an automatic retry, or for other engines, it waits here until the run is at rest (`#flush`).
   */
  #enqueue(
    loaded: LoadedRun,
    text: string,
    mode: QueueMode,
    reached?: (reached: boolean) => void,
    files?: readonly Attachment[],
  ): void {
    const controls = this.#controls(loaded.row.id);
    const refs = attachmentRefs(files);
    const message: QueuedRunMessage = {
      id: crypto.randomUUID(),
      text,
      mode,
      ...(controls === undefined ? {} : { controls }),
      ...(files && refs ? { files, attachments: refs } : {}),
      handed: loaded.handle.unqueue !== undefined && loaded.retry === undefined,
    };
    loaded.queue.push(message);
    if (reached) this.#tracked.set(message.id, reached);
    if (message.handed) loaded.handle.send(text, controls, { id: message.id, mode }, files);
    this.listener.changed();
  }

  /** The engine put a queued message in front of the model: it is stored there, where the agent read it. */
  #delivered(loaded: LoadedRun, id: string): void {
    const index = loaded.queue.findIndex((message) => message.id === id);
    const message = loaded.queue[index];
    if (!message) return;
    loaded.queue.splice(index, 1);
    this.#tellQueued(id, true);
    // The user went on: earlier failures and retries no longer count.
    this.#failures.set(loaded.row.id, null);
    loaded.retries = 0;
    this.#record(loaded, userMessage(message.text, message.files));
    this.listener.changed();
  }

  /** At rest with messages left: the oldest starts the next turn, an engine that queues takes the rest. */
  #flush(loaded: LoadedRun): void {
    if (this.#loaded.get(loaded.row.id) !== loaded || isBusy(loaded.row.status)) return;
    const index = loaded.queue.findIndex((message) => !message.handed);
    const [first] = index === -1 ? [] : loaded.queue.splice(index, 1);
    if (!first) return;
    this.#tellQueued(first.id, true);
    this.#deliver(loaded, first.text, first.controls, first.files);
    this.#handOver(loaded);
    this.listener.changed();
  }

  /** Gives the messages the service kept to an engine that queues, now that its turn is under way. */
  #handOver(loaded: LoadedRun): void {
    if (loaded.handle.unqueue === undefined) return;
    for (const message of loaded.queue) {
      if (message.handed) continue;
      message.handed = true;
      loaded.handle.send(
        message.text,
        message.controls,
        { id: message.id, mode: message.mode },
        message.files,
      );
    }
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

  /**
   * Puts back the files a checkpoint recorded. Vidar's own agent keeps its snapshots on disk
   * (`keptCheckpoints`): a released run's agent is started again at rest for it.
   */
  async undo(runId: string, checkpointId: string): Promise<void> {
    let loaded = this.#loaded.get(runId);
    if (loaded !== undefined && isBusy(loaded.row.status)) {
      throw new RequestError("Changes can be undone only once the agent has finished its turn.");
    }
    if (!loaded?.undoable.has(checkpointId) && keptCheckpoints(runId).includes(checkpointId))
      loaded = this.#atRest(runId, "undone");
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

  /**
   * Compacts a Vidar run's conversation now (`run_compact`), waking its released agent at rest first;
   * resolves once the summary is stored. Refused while a turn works or when there is nothing to summarise.
   */
  async compact(runId: string): Promise<void> {
    const loaded = this.#atRest(runId, "compacted");
    let outcome: CompactOutcome | undefined;
    try {
      outcome = await loaded.handle.compact?.();
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
    if (outcome === "nothing")
      throw new RequestError("There is not enough conversation to compact yet; send a few messages first.");
    if (outcome === "compacted") {
      // The context is smaller now; its size is known again after the next model call.
      this.#contextTokens.set(runId, null);
      this.listener.changed();
    }
  }

  /** Clears a Vidar run's conversation for its agent (`run_clear`); the events stay visible. */
  clear(runId: string): void {
    const loaded = this.#atRest(runId, "cleared");
    try {
      loaded.handle.clear?.();
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
    this.#contextTokens.set(runId, null);
    this.listener.changed();
  }

  /** The run's Vidar agent at rest on this computer; a released one is started again without a turn. */
  #atRest(runId: string, what: string): LoadedRun {
    const row = this.#loaded.get(runId)?.row ?? this.db.getRun(runId);
    if (!row) throw new RequestError("This conversation no longer exists.");
    if (row.engine !== "vidar" || row.machineId !== undefined)
      throw new RequestError(`Only Vidar's own agent on this computer can be ${what}.`);
    if (!this.#loaded.has(runId)) this.#resume(row, undefined, 0);
    const loaded = this.#loaded.get(runId);
    if (!loaded) throw new RequestError("The run's agent could not start.");
    if (isBusy(loaded.row.status))
      throw new RequestError(`The conversation can be ${what} once the agent's turn is over; stop it first.`);
    return loaded;
  }

  /** Stops the turn in progress (`cancelled`) and empties its queue; the next message resumes the run. */
  async stop(runId: string): Promise<void> {
    const loaded = this.#loaded.get(runId);
    if (!loaded) {
      if (!this.db.getRun(runId)) throw new RequestError("This conversation no longer exists.");
      return;
    }
    if (!isBusy(loaded.row.status)) return;
    // A pending automatic retry must not fire while the engine stops (Claude Code may take seconds).
    clearTimeout(loaded.retry);
    loaded.retry = undefined;
    for (const message of loaded.queue.splice(0)) this.#tellQueued(message.id, false);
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
    clearTimeout(loaded.retry);
    loaded.retry = undefined;
    if (isBusy(loaded.row.status)) {
      // Recording `interrupted` unloads the run and stops its engine.
      this.#record(loaded, { kind: "status", status: "interrupted", detail });
      await loaded.handle.stop().catch(() => {});
      return;
    }
    await this.#unload(loaded);
  }

  /**
   * Deletes runs for good (`run_remove`), with their events, context and task links. Refused whole while
   * any is on a turn; a loaded engine at rest is released first. Unknown ids are already gone.
   */
  async remove(runIds: readonly string[]): Promise<void> {
    const ids = [...new Set(runIds)];
    const busy = ids.some((id) => {
      const status = this.statusOf(id);
      return status !== undefined && isBusy(status);
    });
    if (busy) throw new RequestError("A conversation that is still working can't be removed; stop it first.");
    await Promise.all(ids.flatMap((id) => (this.#loaded.has(id) ? [this.release(id)] : [])));
    this.db.deleteRuns(ids);
    for (const id of ids) {
      this.#failures.delete(id);
      this.#contextTokens.delete(id);
      this.#turns.forget(id);
    }
    this.listener.changed();
  }

  /**
   * Deletes the runs that failed without using a token and last changed more than `UNUSED_FAILURE_DAYS`
   * ago: dead starts nobody will open again. Returns the ids that went.
   */
  async pruneUnusedFailures(now: number = Date.now()): Promise<string[]> {
    const ids = this.db.unusedRunsBefore(new Date(now - UNUSED_FAILURE_DAYS * 86_400_000).toISOString());
    if (ids.length > 0) await this.remove(ids);
    return ids;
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
    return this.db.listRuns(LISTED_RUNS, visibleTo, LISTED_UNUSED_FAILURES).map((stored) => {
      const loaded = this.#loaded.get(stored.id);
      // Resume details stay in the service.
      const { session: _s, unattended: _u, requestedModel, accountId, ...row } = loaded?.row ?? stored;
      // Projects are folders on this computer; a worker's folders are its own.
      const projectId = row.machineId === undefined ? projectFor(row.cwd, projects)?.id : undefined;
      const failure = this.#failureOf(row.id, row.status);
      const usage = this.#contextOf(row.id);
      const contextTokens = usage === undefined ? undefined : promptTokensOf(usage);
      // A Vidar run's model can change between messages, so clients see which one it is set to.
      const switchable = row.engine === "vidar" && row.machineId === undefined;
      const turn = this.#turns.turn(row.id);
      const lastAnswer = this.#turns.lastAnswer(row.id, () => {
        const found = this.db
          .listEvents(row.id)
          .findLast(
            ({ event }) => event.kind === "message" && event.role === "assistant" && event.text.trim() !== "",
          );
        return found?.event.kind === "message" ? { text: found.event.text, at: found.at } : undefined;
      });
      return {
        ...row,
        ...(switchable && requestedModel !== undefined ? { modelRef: requestedModel } : {}),
        ...(switchable && accountId !== undefined ? { accountId } : {}),
        ...(contextTokens === undefined ? {} : { contextTokens }),
        ...(usage?.breakdown === undefined ? {} : { contextBreakdown: usage.breakdown }),
        ...(projectId === undefined ? {} : { projectId }),
        pendingApprovals: loaded ? [...loaded.pending.values()] : [],
        pendingQuestions: loaded ? [...loaded.questions.values()] : [],
        undoable: loaded ? [...loaded.undoable] : switchable ? keptCheckpoints(row.id) : [],
        helpers: loaded ? loaded.helpers.list() : [],
        queued: loaded
          ? loaded.queue.map(({ id, text, mode, attachments }) => ({
              id,
              text,
              mode,
              ...(attachments ? { attachments } : {}),
            }))
          : [],
        ...(failure === undefined ? {} : { failure }),
        ...(turn ? { turn } : {}),
        ...(lastAnswer ? { lastAnswer } : {}),
      };
    });
  }

  /** The run's last failure; a run that ended before this service started has it read from its events once. */
  #failureOf(runId: string, status: RunSummary["status"]): RunFailure | undefined {
    let failure = this.#failures.get(runId);
    if (failure === undefined) {
      const ended = status === "failed" || status === "idle" || status === "done";
      failure = ended ? failureFrom(this.db.listEvents(runId), status === "failed") : null;
      this.#failures.set(runId, failure);
    }
    return failure ?? undefined;
  }

  /** The run's latest main-agent usage; a run that has not called the model since this start reads it back once. */
  #contextOf(runId: string): Extract<RunEvent, { kind: "usage" }> | undefined {
    let usage = this.#contextTokens.get(runId);
    if (usage === undefined) {
      const found = this.db
        .listEvents(runId)
        .findLast(({ event }) => event.kind === "usage" && event.helper === undefined)?.event;
      usage = found?.kind === "usage" ? found : null;
      this.#contextTokens.set(runId, usage);
    }
    return usage ?? undefined;
  }

  /**
   * Switches a Vidar run on this computer to another model (any provider's) and account (empty: the
   * provider's rotation) from its next model call on; the loaded agent takes it at once.
   */
  setModel(runId: string, model: string | undefined, accountId: string | undefined): void {
    const loaded = this.#loaded.get(runId);
    const row = loaded?.row ?? this.db.getRun(runId);
    if (!row) throw new RequestError("This conversation no longer exists.");
    if (row.engine !== "vidar" || row.machineId !== undefined)
      throw new RequestError("Only Vidar's own agent on this computer can change its model mid-run.");
    const next = model?.trim();
    if (next !== undefined && !MODEL_REF.test(next))
      throw new RequestError(`"${next}" is not a model reference; pick one as provider/model.`);
    if (next !== undefined) row.requestedModel = next;
    if (accountId !== undefined) row.accountId = accountId || undefined;
    if (row.requestedModel === undefined) throw new RequestError("Pick a model for this run first.");
    this.db.updateRun(row);
    loaded?.handle.setModel?.(row.requestedModel, row.accountId);
    this.listener.changed();
  }

  /**
   * Stores an event in a run as if its engine had reported it (a message from another agent), loaded or
   * not. Clients that watch the run get it at once.
   */
  record(runId: string, event: RunEvent): void {
    const loaded = this.#loaded.get(runId);
    if (loaded) {
      this.#record(loaded, event);
      return;
    }
    const row = this.db.getRun(runId);
    if (!row) return;
    const stored: StoredRunEvent = {
      seq: (this.db.listEvents(runId).at(-1)?.seq ?? 0) + 1,
      at: new Date().toISOString(),
      event,
    };
    this.db.appendEvent(runId, stored);
    this.listener.event(runId, stored);
  }

  /** The run's status; undefined for an unknown run. */
  statusOf(runId: string): RunSummary["status"] | undefined {
    return (this.#loaded.get(runId)?.row ?? this.db.getRun(runId))?.status;
  }

  /** The last stored event number of a run (0 for none). */
  lastSeq(runId: string): number {
    return this.#loaded.get(runId)?.seq ?? this.db.listEvents(runId).at(-1)?.seq ?? 0;
  }

  /** The agent's messages stored after `afterSeq`, joined. */
  answersAfter(runId: string, afterSeq: number): string {
    return this.db
      .listEvents(runId)
      .flatMap(({ seq, event }) =>
        seq > afterSeq && event.kind === "message" && event.role === "assistant" && event.text.trim()
          ? [event.text.trim()]
          : [],
      )
      .join("\n\n");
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

  /**
   * Starts a new engine for a stored run that goes on with `text`, as a released run resumes; without
   * `text` the engine starts at rest (to compact or clear it).
   */
  #resume(row: RunRow, text: string | undefined, retries: number): void {
    const engine = this.#engineFor(row);
    const events = this.db.listEvents(row.id);
    const transcript = events.flatMap(({ event }): TranscriptMessage[] =>
      event.kind === "message" ? [{ role: event.role, text: event.text }] : [],
    );
    const resume: RunResume = {
      ...(row.session === undefined ? {} : { session: row.session }),
      context: this.db.listRunContext(row.id),
      transcript,
      turns: transcript.filter((message) => message.role === "user").length,
    };
    const model = row.requestedModel ?? legacyModel(row, events);
    this.#load(row, engine, text, events.at(-1)?.seq ?? 0, model, resume, retries);
  }

  /**
   * Starts an engine for the run with `prompt` as its next turn and keeps it loaded; without a prompt it
   * starts at rest. `retries` is above 0 only when an automatic retry goes on with the user's turn;
   * otherwise a new turn starts without failure.
   */
  #load(
    row: RunRow,
    engine: Engine,
    prompt: string | undefined,
    seq: number,
    model: string | undefined,
    resume?: RunResume,
    retries = 0,
  ): void {
    const loaded: LoadedRun = {
      row,
      handle: undefined as unknown as RunHandle,
      seq,
      pending: new Map(),
      questions: new Map(),
      // Vidar's own agent finds its earlier checkpoints on disk again.
      undoable: new Set(row.engine === "vidar" && row.machineId === undefined ? keptCheckpoints(row.id) : []),
      helpers: new HelperTracker(() => this.listener.changed()),
      retries,
      queue: [],
    };
    if (retries === 0) this.#failures.set(row.id, null);
    this.#loaded.set(row.id, loaded);
    if (prompt !== undefined) this.#record(loaded, { kind: "message", role: "user", text: prompt });
    // An engine released since may still report; only the loaded one may change the run.
    const current = () => this.#loaded.get(row.id) === loaded;
    const handle = engine.start(
      {
        runId: row.id,
        cwd: row.cwd,
        ...(prompt === undefined ? { prompt: "", idle: true } : { prompt }),
        ...(model === undefined ? {} : { model }),
        ...(row.accountId === undefined ? {} : { accountId: row.accountId }),
        ...(resume === undefined ? {} : { resume }),
        ...(row.unattended ? { unattended: true } : {}),
        ...approvalsFrom(this.#controls(row.id)),
      },
      {
        emit: (event) => {
          if (!current()) return;
          if (event.kind === "status" && ["idle", "done", "failed"].includes(event.status))
            this.#settle(loaded, event);
          else this.#record(loaded, event);
        },
        raw: (line) => this.listener.raw(row.id, line),
        session: (ref) => {
          if (!current() || row.session === ref) return;
          row.session = ref;
          this.db.updateRun(row);
        },
        context: (entry) => {
          if (!current()) return;
          this.db.appendRunContext(row.id, entry);
          // Vidar's agent moved itself (`cd`): the run now works in that folder, as its list shows.
          const moved = entry as { kind?: unknown; cwd?: unknown };
          if (moved.kind === "directory" && typeof moved.cwd === "string" && row.machineId === undefined) {
            row.cwd = moved.cwd;
            this.db.updateRun(row);
            this.listener.changed();
          }
        },
        delivered: (id) => {
          if (current()) this.#delivered(loaded, id);
        },
        stream: (stream, text) => {
          if (current()) this.listener.stream?.(row.id, stream, text);
        },
      },
    );
    loaded.handle = handle;
    // An engine can fail while starting (e.g. no model): it is spent before its handle was known here.
    if (!current()) void handle.stop().catch(() => {});
    this.listener.changed();
  }

  /**
   * The engine ended its turn. A turn that failed, or whose last word was an error, keeps that as the run's
   * failure; a transient one is retried once instead of ending, so tasks, schedules and gateways see one
   * turn. A worker's run is not retried here: the worker retries it and reports so (`RETRY_NOTE`).
   */
  #settle(loaded: LoadedRun, event: RunEvent & { kind: "status" }): void {
    const { row } = loaded;
    const message =
      event.status === "failed" ? (event.detail ?? loaded.turnError ?? "The turn failed.") : loaded.turnError;
    if (message === undefined) {
      this.#failures.set(row.id, null);
      this.#record(loaded, event);
      return;
    }
    const failureClass = classifyFailure(message);
    const retry =
      TRANSIENT_FAILURES[failureClass] && loaded.retries < MAX_RETRIES && row.machineId === undefined;
    if (retry) loaded.retries++;
    this.#failures.set(row.id, { class: failureClass, message, retries: loaded.retries });
    logFailure({
      kind: "run",
      id: row.id,
      engine: row.engine,
      model: row.model ?? row.requestedModel,
      class: failureClass,
      message,
      ...(retry ? { note: "retrying" } : {}),
    });
    if (!retry) {
      this.#record(loaded, event);
      return;
    }
    this.#record(loaded, { kind: "status", status: "working", detail: `${RETRY_NOTE}${message}` });
    loaded.turnError = undefined;
    loaded.pending.clear();
    loaded.questions.clear();
    loaded.helpers.endTurn(new Date().toISOString());
    const spent = event.status === "failed";
    loaded.retry = setTimeout(() => this.#retry(loaded, spent), this.#retryAfterMs);
    loaded.retry.unref?.();
  }

  /** Goes on with the user's turn after a transient failure: on the same engine, or a new one if it failed. */
  #retry(loaded: LoadedRun, spent: boolean): void {
    loaded.retry = undefined;
    if (this.#loaded.get(loaded.row.id) !== loaded) return;
    if (!spent) {
      this.#record(loaded, { kind: "message", role: "user", text: RETRY_PROMPT });
      loaded.handle.send(RETRY_PROMPT, this.#controls(loaded.row.id));
      this.#handOver(loaded);
      return;
    }
    void loaded.handle.stop().catch(() => {});
    loaded.helpers.clear();
    try {
      this.#resume(loaded.row, RETRY_PROMPT, loaded.retries);
      // Messages sent during the wait go on with the new engine.
      const resumed = this.#loaded.get(loaded.row.id);
      if (resumed !== undefined && resumed !== loaded) {
        resumed.queue.push(...loaded.queue.splice(0));
        this.#handOver(resumed);
      }
    } catch (error) {
      // A timer has no caller to tell: the turn ends failed with the reason the retry could not start.
      if (this.#loaded.get(loaded.row.id) !== loaded) return;
      const detail = error instanceof Error ? error.message : String(error);
      const failureClass = classifyFailure(detail);
      this.#failures.set(loaded.row.id, { class: failureClass, message: detail, retries: loaded.retries });
      logFailure({
        kind: "run",
        id: loaded.row.id,
        engine: loaded.row.engine,
        model: loaded.row.model ?? loaded.row.requestedModel,
        class: failureClass,
        message: detail,
        note: "retry-failed",
      });
      this.#record(loaded, { kind: "status", status: "failed", detail });
    }
  }

  /** Forgets the run's engine and stops it; the stored run stays. */
  #unload(loaded: LoadedRun): Promise<void> {
    if (this.#loaded.get(loaded.row.id) === loaded) this.#loaded.delete(loaded.row.id);
    // No turn goes on without its engine.
    this.#turns.end(loaded.row.id);
    clearTimeout(loaded.release);
    clearTimeout(loaded.retry);
    loaded.pending.clear();
    loaded.questions.clear();
    loaded.undoable.clear();
    loaded.helpers.clear();
    for (const message of loaded.queue.splice(0)) this.#tellQueued(message.id, false);
    this.listener.changed();
    // Undefined only while the engine is still starting; `#load` stops it then.
    return loaded.handle === undefined ? Promise.resolve() : loaded.handle.stop().catch(() => {});
  }

  #record(loaded: LoadedRun, event: RunEvent): void {
    const at = new Date().toISOString();
    const stored: StoredRunEvent = { seq: ++loaded.seq, at, event };
    const { row } = loaded;
    this.db.appendEvent(row.id, stored);

    let summaryChanged = row.engine === "vidar" && loaded.helpers.event(event, at);
    switch (event.kind) {
      case "status":
        row.status = event.status;
        this.#turns.status(row.id, event.status, at);
        summaryChanged = true;
        if (event.status === "idle" || event.status === "done") loaded.helpers.endTurn(at);
        else if (!isBusy(event.status)) loaded.helpers.clear();
        if (event.status === "cancelled" || event.status === "interrupted") this.#failures.set(row.id, null);
        // A worker's run retried on the worker: counted here as its own retries would be.
        if (row.machineId !== undefined && event.detail?.startsWith(RETRY_NOTE)) {
          const message = event.detail.slice(RETRY_NOTE.length);
          loaded.retries++;
          loaded.turnError = undefined;
          this.#failures.set(row.id, { class: classifyFailure(message), message, retries: loaded.retries });
        }
        break;
      case "message":
        // The agent answered, or a new prompt went in: earlier errors no longer end the turn.
        loaded.turnError = undefined;
        if (event.role === "assistant" && this.#turns.answer(row.id, event.text, at)) summaryChanged = true;
        break;
      case "error":
        // A helper's errors go back to the agent that started it; only the main agent's can end the turn.
        if (!loaded.helpers.owns(event.message)) loaded.turnError = event.message;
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
          ...(event.set ? { set: event.set } : {}),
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
        row.cacheReadTokens = (row.cacheReadTokens ?? 0) + event.cacheReadTokens;
        // A helper's calls fill its own context, not the agent's.
        if (event.helper === undefined) this.#contextTokens.set(row.id, event);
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
    if (this.#turns.event(row.id, event, at)) summaryChanged = true;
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
        // Messages the engine could not take while busy start the next turn, once this emit returned.
        if (loaded.queue.length > 0) queueMicrotask(() => this.#flush(loaded));
      }
    }
    if (summaryChanged) this.listener.changed();
  }
}
