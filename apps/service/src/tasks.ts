/**
 * Tasks: units of work on the board. Starting a task starts a run with the task's engine, folder and model,
 * its prompt built from the title and description, and links the run to the task (`task_runs`). The
 * manager follows each linked run turn by turn: a working turn puts the task In progress; when the turn
 * ends the task moves to Review and an inbox item carries the result (the last answer, the files the turn
 * changed, what it cost). A failed run goes to Review too, with the reason; a run the user stopped puts the
 * task back in Todo without an item.
 */
import { excerpt } from "@vidar/gateways";
import {
  type EngineId,
  isBusy,
  type JiraAssignment,
  OWNER_USER_ID,
  type RunEvent,
  type Task,
  type TaskJira,
  type TaskPriority,
  type TaskStatus,
  type TaskView,
} from "@vidar/protocol";
import type { ServiceDatabase, TaskRow } from "./db.ts";
import { DETAIL_CHARS, type Inbox } from "./inbox.ts";
import { projectFor, resolveFolder } from "./projects.ts";
import { RequestError, type RunParams } from "./runs.ts";

/** What a task can do: the service's run manager. */
export interface TaskActions {
  startRun(params: RunParams): string;
}

export interface TaskListener {
  /** Tasks, their columns or their runs changed. */
  changed(): void;
}

/** What one turn of a task's run said and did, kept until the turn ends. */
interface Turn {
  taskId: string;
  answer?: string;
  error?: string;
  files: Set<string>;
  costUsd: number;
  costIsEstimate: boolean;
}

/** The fields a new task needs; the rest have defaults. */
export interface NewTask {
  title: string;
  description: string;
  engine: EngineId;
  cwd?: string;
  model?: string;
  accountId?: string;
  priority?: TaskPriority;
  labels?: string[];
}

const newTurn = (taskId: string): Turn => ({ taskId, files: new Set(), costUsd: 0, costIsEstimate: false });

/** The run's prompt: the title (after the Jira key of a Jira task), then the description. */
export const taskPrompt = (task: Pick<Task, "title" | "description">, jiraKey?: string) =>
  [jiraKey === undefined ? task.title.trim() : `${jiraKey}: ${task.title.trim()}`, task.description.trim()]
    .filter(Boolean)
    .join("\n\n");

/** The columns Jira owns for a Jira task; the user moves those through a transition (ADR 0019). */
const JIRA_COLUMNS: readonly TaskStatus[] = ["todo", "in_progress", "done"];

export class TaskManager {
  /** Turns being worked on, by run id. */
  readonly #turns = new Map<string, Turn>();
  /** Told every card that was saved, with what it was before (bots wake on cards handed to them). */
  onCard?: (task: Task, before: Task | undefined) => void;
  /** The assignments of these Jira tasks, by task id (the Jira manager's, set once it exists). */
  jiraAssignments?: (linked: readonly { task: Task; jira: TaskJira }[]) => Map<string, JiraAssignment>;

  constructor(
    private readonly db: ServiceDatabase,
    private readonly actions: TaskActions,
    private readonly inbox: Inbox,
    private readonly listener: TaskListener,
    /** Where a task without a folder works. */
    private readonly homeDir: string,
  ) {}

  views(): TaskView[] {
    const projects = this.db.listProjects();
    const links = new Map(this.db.listJiraLinks().map((link) => [link.taskId, link.jira]));
    const runs = new Map<string, TaskView["runs"]>();
    for (const { taskId, quiet: _quiet, ...run } of this.db.listTaskRuns()) {
      const list = runs.get(taskId) ?? [];
      list.push(run);
      runs.set(taskId, list);
    }
    const rows = this.db.listTasks();
    const assignments = this.jiraAssignments?.(
      rows.flatMap((row) => {
        const jira = links.get(row.task.id);
        return jira ? [{ task: row.task, jira }] : [];
      }),
    );
    return rows.map((row) => {
      const linked = runs.get(row.task.id) ?? [];
      // A task on another machine works in that machine's folders, never in a project of this one.
      const projectId =
        row.task.machineId === undefined ? projectFor(row.task.cwd ?? this.homeDir, projects)?.id : undefined;
      return {
        task: row.task,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        ownerUserId: row.ownerUserId,
        ...(projectId === undefined ? {} : { projectId }),
        ...(row.scheduleId === undefined ? {} : { scheduleId: row.scheduleId }),
        ...(links.has(row.task.id) ? { jira: links.get(row.task.id) } : {}),
        ...(assignments?.has(row.task.id) ? { jiraAssignment: assignments.get(row.task.id) } : {}),
        runs: linked,
        costUsd: linked.reduce((sum, run) => sum + run.costUsd, 0),
        costIsEstimate: linked.some((run) => run.costIsEstimate),
      };
    });
  }

  /**
   * Adds a task or replaces one; a folder on this computer is checked and stored in its canonical spelling
   * (a worker checks its own when the run starts). A new task is `ownerUserId`'s, the owner's by default.
   * A Jira task keeps the title, description and column Jira gave it: those change only through Jira.
   */
  set(task: Task, scheduleId?: string, ownerUserId = OWNER_USER_ID): void {
    if (task.engine === "vidar" && task.model === undefined)
      throw new RequestError("Vidar's own agent needs a model.");
    const stored: Task = {
      ...task,
      labels: [...new Set(task.labels)],
      ...(task.cwd === undefined || task.machineId !== undefined ? {} : { cwd: resolveFolder(task.cwd) }),
    };
    // A run on another machine uses that machine's accounts.
    if (task.engine !== "vidar" || task.machineId !== undefined) delete stored.accountId;
    const existing = this.db.getTask(task.id);
    if (existing && this.db.getJiraLink(task.id)) {
      stored.title = existing.task.title;
      stored.description = existing.task.description;
      stored.status = existing.task.status;
    }
    const now = new Date().toISOString();
    const keptSchedule = scheduleId ?? existing?.scheduleId;
    this.db.saveTask({
      task: stored,
      ownerUserId: existing?.ownerUserId ?? ownerUserId,
      ...(keptSchedule === undefined ? {} : { scheduleId: keptSchedule }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    this.listener.changed();
    this.onCard?.(stored, existing?.task);
  }

  /** A card dropped on another column. A Jira task enters Jira's columns only through a transition. */
  move(taskId: string, status: TaskStatus): void {
    const row = this.#require(taskId);
    if (row.task.status === status) return;
    if (JIRA_COLUMNS.includes(status) && this.db.getJiraLink(taskId))
      throw new RequestError("This task's column follows Jira: move it with a Jira transition.");
    this.#save(row, status);
  }

  remove(taskId: string): void {
    this.db.removeTask(taskId);
    for (const [runId, turn] of this.#turns) if (turn.taskId === taskId) this.#turns.delete(runId);
    this.listener.changed();
  }

  /**
   * Deletes several tasks at once, with one state broadcast. Refused whole when any is linked to a Jira
   * issue: what lives in Jira is never deleted from the board.
   */
  removeMany(taskIds: readonly string[]): void {
    const ids = [...new Set(taskIds)];
    if (ids.some((id) => this.db.getJiraLink(id)))
      throw new RequestError("Jira tasks are not deleted here: they stay on the Jira page.");
    this.db.removeTasks(ids);
    const gone = new Set(ids);
    for (const [runId, turn] of this.#turns) if (gone.has(turn.taskId)) this.#turns.delete(runId);
    this.listener.changed();
  }

  /**
   * Starts a run for the task on its machine; returns its id. A member who starts it gets the run (they
   * answer its approvals, and it may use only what is shared with them): pass them as `startedBy`. Started
   * by the owner or a schedule, the run is the assignee's, else the creator's. `prompt` replaces the one
   * made from the title and description (a Jira task's brief). `runId` is the run's id when its controls
   * were pinned under one first (a task another computer's agent handed over).
   */
  start(taskId: string, startedBy?: string, prompt?: string, runId?: string): string {
    const row = this.#require(taskId);
    // A run still on its turn: a second one is not started next to it (a comment draft does not count).
    const busy = this.db.listTaskRuns().find((r) => r.taskId === taskId && !r.quiet && isBusy(r.status));
    if (busy) throw new RequestError("This task's run is still working; open it to follow along.");
    const { task } = row;
    const startedRun = this.actions.startRun({
      ...(runId === undefined ? {} : { id: runId }),
      // Whoever started it is not watching its turns: the inbox item reports them.
      unattended: true,
      ...(row.scheduleId === undefined ? {} : { scheduleId: row.scheduleId }),
      engine: task.engine,
      prompt: prompt ?? taskPrompt(task, this.db.getJiraLink(taskId)?.jira.key),
      ownerUserId: startedBy ?? task.assigneeId ?? row.ownerUserId,
      ...(task.machineId === undefined ? {} : { machineId: task.machineId }),
      ...(task.cwd === undefined ? {} : { cwd: task.cwd }),
      ...(task.model === undefined ? {} : { model: task.model }),
      ...(task.accountId === undefined ? {} : { accountId: task.accountId }),
    });
    // Followed at once: the engine reports only after `startRun` returned.
    this.db.linkTaskRun(taskId, startedRun, new Date().toISOString());
    this.#turns.set(startedRun, newTurn(taskId));
    this.#save(row, "in_progress");
    return startedRun;
  }

  /**
   * Starts a run for the task that leaves its column alone and reports nothing to the inbox: shown among
   * the task's runs, working in what `params` say (drafting a Jira comment). It stays quiet for every later
   * turn, after a restart too (`task_runs.quiet`).
   */
  startQuiet(taskId: string, params: RunParams): string {
    this.#require(taskId);
    const runId = this.actions.startRun({ ...params, unattended: true });
    this.db.linkTaskRun(taskId, runId, new Date().toISOString(), true);
    this.listener.changed();
    return runId;
  }

  /** Creates a task in progress and starts it: a schedule's task target (an autopilot). */
  create(params: NewTask, scheduleId?: string): { taskId: string; runId: string } {
    const taskId = crypto.randomUUID();
    this.set(
      {
        id: taskId,
        title: params.title,
        description: params.description,
        engine: params.engine,
        status: "todo",
        priority: params.priority ?? "normal",
        labels: params.labels ?? [],
        ...(params.cwd === undefined ? {} : { cwd: params.cwd }),
        ...(params.model === undefined ? {} : { model: params.model }),
        ...(params.accountId === undefined ? {} : { accountId: params.accountId }),
      },
      scheduleId,
    );
    return { taskId, runId: this.start(taskId) };
  }

  /** Runs that were on a turn when the service last stopped without saying so: their tasks go to Review. */
  interrupted(runIds: readonly string[]): void {
    for (const runId of runIds) {
      const taskId = this.db.isQuietTaskRun(runId) ? undefined : this.db.taskForRun(runId);
      const row = taskId === undefined ? undefined : this.db.getTask(taskId);
      if (row?.task.status !== "in_progress") continue;
      this.#report(row, runId, "failed", {
        ...newTurn(row.task.id),
        error: "The service stopped during this turn.",
      });
    }
  }

  runEvent(runId: string, event: RunEvent): void {
    let turn = this.#turns.get(runId);
    switch (event.kind) {
      case "status":
        if (event.status === "working") {
          if (!turn) {
            // A follow-up the user sent to a task's run: a new turn of the same task.
            const taskId = this.db.isQuietTaskRun(runId) ? undefined : this.db.taskForRun(runId);
            if (taskId === undefined) return;
            turn = newTurn(taskId);
            this.#turns.set(runId, turn);
          }
          const row = this.db.getTask(turn.taskId);
          if (row && row.task.status !== "in_progress") this.#save(row, "in_progress");
        } else if (turn && event.status === "idle") {
          this.#end(runId, turn, "ok");
        } else if (turn && (event.status === "failed" || event.status === "interrupted")) {
          if (event.detail && !turn.error) turn.error = event.detail;
          this.#end(runId, turn, "failed");
        } else if (turn && event.status === "cancelled") {
          // Stopped by the user before the turn ended: back to Todo, nothing to review.
          this.#turns.delete(runId);
          const row = this.db.getTask(turn.taskId);
          if (row?.task.status === "in_progress") this.#save(row, "todo");
        }
        return;
      case "message":
        if (turn && event.role === "assistant" && event.text.trim()) turn.answer = event.text;
        return;
      case "error":
        if (turn) turn.error = event.message;
        return;
      case "checkpoint":
        if (turn) for (const file of event.files) turn.files.add(file.path);
        return;
      case "usage":
        if (!turn) return;
        turn.costUsd += event.costUsd ?? 0;
        turn.costIsEstimate ||= event.costIsEstimate;
        return;
    }
  }

  #require(taskId: string): TaskRow {
    const row = this.db.getTask(taskId);
    if (!row) throw new RequestError("This task no longer exists.");
    return row;
  }

  #save(row: TaskRow, status: TaskStatus): void {
    const task = { ...row.task, status };
    this.db.saveTask({ ...row, task, updatedAt: new Date().toISOString() });
    this.listener.changed();
    this.onCard?.(task, row.task);
  }

  #end(runId: string, turn: Turn, outcome: "ok" | "failed"): void {
    this.#turns.delete(runId);
    const row = this.db.getTask(turn.taskId);
    if (row) this.#report(row, runId, outcome, turn);
  }

  /** Moves the task to Review and puts its result in the inbox of whoever it is for. */
  #report(row: TaskRow, runId: string, outcome: "ok" | "failed", turn: Turn): void {
    this.#save(row, "review");
    const { task } = row;
    const ok = outcome === "ok";
    this.inbox.add(
      {
        kind: "task",
        tone: ok ? "ok" : "failed",
        title: ok ? `Task "${task.title}" is ready for review` : `Task "${task.title}" failed`,
        detail: excerpt(
          ok ? (turn.answer ?? "Done.") : (turn.error ?? turn.answer ?? "The run failed."),
          DETAIL_CHARS,
        ),
        ...(turn.files.size > 0 ? { files: [...turn.files] } : {}),
        ...(turn.costUsd > 0 ? { costUsd: turn.costUsd, costIsEstimate: turn.costIsEstimate } : {}),
        taskId: task.id,
        runId,
        ...(row.scheduleId === undefined ? {} : { scheduleId: row.scheduleId }),
      },
      task.assigneeId ?? row.ownerUserId,
    );
  }
}
