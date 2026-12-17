/**
 * Tasks one computer's agent hands to another (docs/learn/how-does-an-agent-hand-a-task-to-another-computer.md).
 *
 * Every handed-over task lives on the main computer's board, whichever way it goes:
 * - an agent here hands work to a joined worker: a task with the worker's `machineId`, its run forwarded
 *   there like any run on that machine (ADR 0016);
 * - a worker's agent hands work to this computer (`peer_task` frame): a task here, in one of the projects
 *   the owner opened to that worker for tasks (`taskProjects`, separate from the ones it may consult).
 * Both carry `origin` (the asking computer and agent), so the board, the phone and the agents see who asked,
 * where it runs and with what. Engine, model and thinking are checked against the computer that runs the
 * task before anything starts (`checkPeerTask`); a start that finds the same task still working returns it
 * instead of starting a second run. A task is followed, messaged and stopped only by the side that asked.
 */
import { hostname } from "node:os";
import { checkPeerTask } from "@vidar/harness";
import {
  isBusy,
  type PeerTaskAction,
  type PeerTaskControls,
  type PeerTaskStart,
  type PeerTaskView,
  type RunEvent,
  type Task,
} from "@vidar/protocol";
import type { ServiceDatabase, TaskRow } from "./db.ts";
import type { LocalOffer, Machines } from "./machines.ts";
import type { RunControls } from "./profiles.ts";
import { resolveFolder } from "./projects.ts";
import { RequestError, type RunManager } from "./runs.ts";
import type { TaskManager } from "./tasks.ts";

/** How much of a run's last answer a task view carries. */
const ANSWER_CHARS = 4_000;
const controlsKey = (taskId: string) => `peer_task_controls:${taskId}`;

/** Who may follow a task: an agent of this computer, or of the worker that asked. */
export type PeerTaskScope = { kind: "local" } | { kind: "worker"; workerId: string };

export interface PeerTaskDeps {
  db: ServiceDatabase;
  tasks: TaskManager;
  runs: RunManager;
  machines: Machines;
  runControls: RunControls;
  /** This computer's engines and models. */
  localOffer: () => LocalOffer;
  /** This computer's name as tasks show it; the host name by default. */
  localName?: () => string;
}

export class PeerTaskService {
  readonly #deps: PeerTaskDeps;

  constructor(deps: PeerTaskDeps) {
    this.#deps = deps;
  }

  #localName(): string {
    return this.#deps.localName?.() ?? hostname();
  }

  /** An agent here hands a task to worker `workerId`, in any folder there. */
  startOnWorker(workerId: string, agent: string, start: Omit<PeerTaskStart, "agent">): PeerTaskView {
    const { machines } = this.#deps;
    const name = machines.name(workerId);
    if (name === undefined) throw new RequestError("That machine is no longer joined.");
    const info = machines.info(workerId);
    const checked = checkPeerTask(
      { name, engines: info?.engines ?? [], ...(info?.models ? { models: info.models } : {}) },
      { engine: start.engine, ...this.#asked(start) },
    );
    if (!checked.ok) throw new RequestError(checked.error);
    const origin = { machine: this.#localName(), agent };
    const cwd = start.folder.trim() || info?.homeDir || "~";
    const existing = this.#existing(origin, workerId, cwd, start.prompt);
    if (existing) return { ...this.view(existing.task.id, { kind: "local" }), existing: true };
    const task = this.#save(start, checked.model, cwd, origin, workerId);
    const runId = crypto.randomUUID();
    if (start.controls) machines.setStartControls(runId, start.controls);
    try {
      this.#deps.tasks.start(task.id, undefined, undefined, runId);
    } catch (error) {
      this.#deps.tasks.remove(task.id);
      throw error;
    }
    return this.view(task.id, { kind: "local" });
  }

  /** A worker's agent hands a task to this computer: only in a project the owner opened to it for tasks. */
  async startForWorker(workerId: string, start: PeerTaskStart): Promise<PeerTaskView> {
    const { machines, runControls } = this.#deps;
    const name = machines.name(workerId);
    if (name === undefined) throw new RequestError("That machine is no longer joined.");
    const allowed = machines.taskFolders(workerId);
    const folder = allowed.find((f) => samePath(f.path, start.folder));
    if (!folder)
      throw new RequestError(
        allowed.length === 0
          ? `${this.#localName()} lets ${name} start no tasks here (consulting is a separate permission).`
          : `${this.#localName()} does not let ${name} start tasks in "${start.folder}". Folders: ${allowed.map((f) => f.path).join(", ")}.`,
      );
    const offer = this.#deps.localOffer();
    const checked = checkPeerTask(
      { name: this.#localName(), engines: offer.engines, ...(offer.models ? { models: offer.models } : {}) },
      { engine: start.engine, ...this.#asked(start) },
    );
    if (!checked.ok) throw new RequestError(checked.error);
    const origin = { machine: name, machineId: workerId, agent: start.agent };
    const existing = this.#existing(origin, undefined, folder.path, start.prompt);
    if (existing) return { ...this.view(existing.task.id, { kind: "worker", workerId }), existing: true };
    const task = this.#save(start, checked.model, folder.path, origin, undefined);
    try {
      let runId: string | undefined;
      if (start.controls && start.engine !== "omp") {
        runId = (await runControls.pin({ engine: start.engine, cwd: folder.path }, start.controls)).id;
      }
      try {
        this.#deps.tasks.start(task.id, undefined, undefined, runId);
      } catch (error) {
        if (runId !== undefined) runControls.unpin(runId);
        throw error;
      }
    } catch (error) {
      this.#deps.tasks.remove(task.id);
      throw error;
    }
    return this.view(task.id, { kind: "worker", workerId });
  }

  /** A worker's agent asks about one of its tasks here, or starts one. */
  handle(workerId: string, request: PeerTaskAction): Promise<PeerTaskView> {
    const scope: PeerTaskScope = { kind: "worker", workerId };
    switch (request.action) {
      case "start":
        return this.startForWorker(workerId, request.start);
      case "status":
        return Promise.resolve(this.view(request.taskId, scope));
      case "send":
        return Promise.resolve(this.send(request.taskId, request.text, scope));
      case "stop":
        return this.stop(request.taskId, scope);
    }
  }

  /** Whether an agent here handed over the task (so it is followed here, not on the main computer). */
  isLocal(taskId: string): boolean {
    const origin = this.#deps.db.getTask(taskId)?.task.origin;
    return origin !== undefined && origin.machineId === undefined;
  }

  view(taskId: string, scope: PeerTaskScope): PeerTaskView {
    const row = this.#require(taskId, scope);
    const { task } = row;
    const origin = task.origin as NonNullable<Task["origin"]>;
    const run = this.#deps.db.listTaskRuns().find((r) => r.taskId === taskId && !r.quiet);
    const summary = run ? this.#deps.runs.summaries().find((s) => s.id === run.runId) : undefined;
    const status = summary?.status ?? run?.status;
    const answer = summary?.lastAnswer?.text;
    const waiting = summary?.pendingApprovals[0]?.summary ?? summary?.pendingQuestions[0]?.question;
    const controls = this.#deps.db.getUiValue(controlsKey(taskId)) as PeerTaskControls | undefined;
    return {
      taskId,
      ...(run ? { runId: run.runId } : {}),
      title: task.title,
      source: origin.machine,
      agent: origin.agent,
      target:
        task.machineId === undefined ? this.#localName() : (this.#deps.machines.name(task.machineId) ?? "?"),
      engine: task.engine,
      ...(task.model === undefined ? {} : { model: task.model }),
      cwd: task.cwd ?? "~",
      ...(controls ? { controls } : {}),
      column: task.status,
      ...(status === undefined ? {} : { status }),
      ...(answer
        ? { answer: answer.length > ANSWER_CHARS ? `${answer.slice(0, ANSWER_CHARS)}…` : answer }
        : {}),
      ...(summary?.failure ? { error: summary.failure.message } : {}),
      ...(status === "waiting" && waiting ? { waiting } : {}),
    };
  }

  /** A follow-up to the task's run: the next message, queued while it works. */
  send(taskId: string, text: string, scope: PeerTaskScope): PeerTaskView {
    this.#require(taskId, scope);
    const run = this.#deps.db.listTaskRuns().find((r) => r.taskId === taskId && !r.quiet);
    if (!run) throw new RequestError("This task has no run yet.");
    this.#deps.runs.send(run.runId, text, "follow_up");
    return this.view(taskId, scope);
  }

  /** Stops the turn the task's run is on; the task stays. */
  async stop(taskId: string, scope: PeerTaskScope): Promise<PeerTaskView> {
    this.#require(taskId, scope);
    const run = this.#deps.db.listTaskRuns().find((r) => r.taskId === taskId && !r.quiet);
    if (run) await this.#deps.runs.stop(run.runId);
    return this.view(taskId, scope);
  }

  /** A run's status changed: a worker whose agent handed its task here hears how it is now. */
  runEvent(runId: string, event: RunEvent): void {
    if (event.kind !== "status") return;
    const taskId = this.#deps.db.taskForRun(runId);
    const origin = taskId === undefined ? undefined : this.#deps.db.getTask(taskId)?.task.origin;
    if (taskId === undefined || origin?.machineId === undefined) return;
    const workerId = origin.machineId;
    // After the run manager stored the status, so the view reads it.
    queueMicrotask(() => {
      try {
        this.#deps.machines.taskUpdate(workerId, this.view(taskId, { kind: "worker", workerId }));
      } catch {
        // The task is gone: nothing to tell.
      }
    });
  }

  #asked(start: Omit<PeerTaskStart, "agent">) {
    return {
      ...(start.model === undefined ? {} : { model: start.model }),
      ...(start.controls?.thinking === undefined ? {} : { thinking: start.controls.thinking }),
    };
  }

  /** The same task from the same agent still working: started once, followed after. */
  #existing(
    origin: NonNullable<Task["origin"]>,
    machineId: string | undefined,
    cwd: string,
    prompt: string,
  ): TaskRow | undefined {
    const { db } = this.#deps;
    const runs = db.listTaskRuns();
    return db.listTasks().find(({ task }) => {
      if (task.machineId !== machineId || task.description !== prompt.trim()) return false;
      if (task.origin?.agent !== origin.agent || task.origin.machineId !== origin.machineId) return false;
      if (!samePath(task.cwd ?? "~", cwd)) return false;
      const run = runs.find((r) => r.taskId === task.id && !r.quiet);
      return run !== undefined && isBusy(run.status);
    });
  }

  #save(
    start: Omit<PeerTaskStart, "agent">,
    model: string | undefined,
    cwd: string,
    origin: NonNullable<Task["origin"]>,
    machineId: string | undefined,
  ): Task {
    const task: Task = {
      id: crypto.randomUUID(),
      title: start.title.trim(),
      description: start.prompt.trim(),
      cwd,
      engine: start.engine,
      ...(model === undefined ? {} : { model }),
      ...(machineId === undefined ? {} : { machineId }),
      origin,
      status: "todo",
      priority: "normal",
      labels: ["handed-over"],
    };
    this.#deps.tasks.set(task);
    if (start.controls && start.engine !== "omp")
      this.#deps.db.setUiValue(controlsKey(task.id), start.controls);
    return task;
  }

  /** The task, when the asker may reach it: one handed over by an agent of the same side. */
  #require(taskId: string, scope: PeerTaskScope): TaskRow {
    const row = this.#deps.db.getTask(taskId);
    const origin = row?.task.origin;
    const mine =
      origin !== undefined &&
      (scope.kind === "local" ? origin.machineId === undefined : origin.machineId === scope.workerId);
    if (!row || !mine) throw new RequestError(`No task ${taskId} was handed over from here.`);
    return row;
  }
}

/** Two folder spellings name the same folder (case and separators on Windows). */
function samePath(a: string, b: string): boolean {
  const canonical = (path: string) => {
    try {
      return resolveFolder(path);
    } catch {
      return path;
    }
  };
  const left = canonical(a);
  const right = canonical(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}
