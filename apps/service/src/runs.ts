import type { Engine, RunHandle } from "@cockpit/engines";
import {
  type ApprovalDecision,
  type EngineId,
  FINAL_STATUSES,
  type PendingApproval,
  type PendingQuestion,
  type RunEvent,
  type RunSummary,
  type StoredRunEvent,
} from "@cockpit/protocol";
import type { RunRow, ServiceDatabase } from "./db.ts";
import { projectFor, resolveFolder } from "./projects.ts";

/** How many runs the workspace state lists: every live run plus the newest finished ones up to this count. */
const LISTED_RUNS = 50;

interface LiveRun {
  row: RunRow;
  handle: RunHandle;
  seq: number;
  pending: Map<string, PendingApproval>;
  questions: Map<string, PendingQuestion>;
}

export interface RunListener {
  event(runId: string, stored: StoredRunEvent): void;
  raw(runId: string, line: string): void;
  /** The run list (statuses, approvals, totals) changed. */
  changed(): void;
}

/** Thrown for requests the user can fix; the message is shown next to the button that sent it. */
export class RequestError extends Error {}

/**
 * Owns every live run: starts engines, persists each event before forwarding it, and keeps the
 * summary (status, pending approvals, token totals) that the run list shows.
 */
export class RunManager {
  readonly #live = new Map<string, LiveRun>();
  readonly #engines: Map<EngineId, Engine>;

  constructor(
    private readonly db: ServiceDatabase,
    engines: readonly Engine[],
    private readonly listener: RunListener,
    /** Where a run starts when neither a folder nor a project is given. */
    private readonly homeDir: string,
  ) {
    this.#engines = new Map(engines.map((engine) => [engine.id, engine]));
  }

  start(params: {
    cwd?: string;
    projectId?: string;
    engine: EngineId;
    prompt: string;
    model?: string;
    accountId?: string;
  }): string {
    const engine = this.#engines.get(params.engine);
    if (!engine) throw new RequestError(`Engine ${params.engine} is not installed in this service.`);
    let folder = params.cwd;
    if (folder === undefined && params.projectId !== undefined) {
      folder = this.db.listProjects().find((p) => p.id === params.projectId)?.path;
      if (folder === undefined) throw new RequestError("That project no longer exists.");
    }
    const cwd = resolveFolder(folder ?? this.homeDir);

    const now = new Date().toISOString();
    const row: RunRow = {
      id: crypto.randomUUID(),
      cwd,
      engine: params.engine,
      title: params.prompt.trim().split("\n")[0]?.slice(0, 120) || "Untitled run",
      status: "starting",
      model: params.model,
      createdAt: now,
      updatedAt: now,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costIsEstimate: false,
    };
    this.db.insertRun(row);
    const live: LiveRun = {
      row,
      handle: undefined as unknown as RunHandle,
      seq: 0,
      pending: new Map(),
      questions: new Map(),
    };
    this.#live.set(row.id, live);
    this.#record(live, { kind: "message", role: "user", text: params.prompt });

    // The handle is assigned before any engine callback can run: adapters report asynchronously.
    live.handle = engine.start(
      {
        runId: row.id,
        cwd,
        prompt: params.prompt,
        model: params.model,
        accountId: params.accountId,
      },
      {
        emit: (event) => this.#record(live, event),
        raw: (line) => this.listener.raw(row.id, line),
      },
    );
    this.listener.changed();
    return row.id;
  }

  send(runId: string, text: string): void {
    const live = this.#require(runId);
    if (live.row.status !== "idle") throw new RequestError("The run is still busy; wait until it is idle.");
    this.#record(live, { kind: "message", role: "user", text });
    live.handle.send(text);
  }

  answer(runId: string, approvalId: string, decision: ApprovalDecision): void {
    const live = this.#require(runId);
    if (!live.pending.has(approvalId)) throw new RequestError("This approval was already answered.");
    live.handle.answer(approvalId, decision);
  }

  reply(runId: string, questionId: string, answer: string): void {
    const live = this.#require(runId);
    if (!live.questions.has(questionId)) throw new RequestError("This question was already answered.");
    if (live.handle.reply === undefined) throw new RequestError("This engine does not ask questions.");
    live.handle.reply(questionId, answer);
  }

  /** Puts back the files a checkpoint recorded; the engine keeps the snapshots, so only live runs can. */
  async undo(runId: string, checkpointId: string): Promise<void> {
    const live = this.#require(runId);
    if (live.handle.undo === undefined) throw new RequestError("This engine keeps no checkpoints.");
    if (live.row.status !== "idle") {
      throw new RequestError("Changes can be undone only once the agent has finished its turn.");
    }
    try {
      await live.handle.undo(checkpointId);
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
  }

  async stop(runId: string): Promise<void> {
    await this.#require(runId).handle.stop();
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled([...this.#live.values()].map((live) => live.handle.stop()));
  }

  summaries(): RunSummary[] {
    const projects = this.db.listProjects();
    return this.db.listRuns(LISTED_RUNS).map((row) => {
      const live = this.#live.get(row.id);
      const projectId = projectFor(row.cwd, projects)?.id;
      return {
        ...(live?.row ?? row),
        ...(projectId === undefined ? {} : { projectId }),
        pendingApprovals: live ? [...live.pending.values()] : [],
        pendingQuestions: live ? [...live.questions.values()] : [],
      };
    });
  }

  #require(runId: string): LiveRun {
    const live = this.#live.get(runId);
    if (!live) throw new RequestError("This run has ended.");
    return live;
  }

  #record(live: LiveRun, event: RunEvent): void {
    const at = new Date().toISOString();
    const stored: StoredRunEvent = { seq: ++live.seq, at, event };
    const { row } = live;
    this.db.appendEvent(row.id, stored);

    let summaryChanged = false;
    switch (event.kind) {
      case "status":
        row.status = event.status;
        summaryChanged = true;
        break;
      case "approval":
        live.pending.set(event.approvalId, {
          approvalId: event.approvalId,
          tool: event.tool,
          summary: event.summary,
        });
        summaryChanged = true;
        break;
      case "approval_resolved":
        summaryChanged = live.pending.delete(event.approvalId);
        break;
      case "question":
        live.questions.set(event.questionId, {
          questionId: event.questionId,
          question: event.question,
          options: event.options,
          allowText: event.allowText,
        });
        summaryChanged = true;
        break;
      case "question_answered":
        summaryChanged = live.questions.delete(event.questionId);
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

    if (FINAL_STATUSES.includes(row.status)) {
      live.pending.clear();
      live.questions.clear();
      this.#live.delete(row.id);
    }
    if (summaryChanged) this.listener.changed();
  }
}
