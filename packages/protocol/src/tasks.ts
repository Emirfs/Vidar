/**
 * Tasks and the inbox (F5). A task is a unit of work the user wants done: it names the engine, folder and
 * prompt, sits in one column of the board, and owns the runs started for it. The inbox lists what waits
 * for the user: task results, schedule results, approvals and questions, budget alerts.
 */
import { z } from "zod";
import { JiraAssignment, TaskJira } from "./jira.ts";
import { EngineId, RunStatus } from "./runs.ts";

/** The board's columns, left to right. */
export const TaskStatus = z.enum(["backlog", "todo", "in_progress", "review", "done"]);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const TaskPriority = z.enum(["low", "normal", "high", "urgent"]);
export type TaskPriority = z.infer<typeof TaskPriority>;

export const Task = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  /** What the agent should do, beyond the title; the run's prompt is the title and this. */
  description: z.string().max(20_000),
  /** The folder the runs work in; `~` is the home folder, the home folder when omitted. */
  cwd: z.string().min(1).optional(),
  engine: EngineId,
  /** The engine's model: a `provider/modelId` for Vidar's own engine (required there), else optional. */
  model: z.string().min(1).optional(),
  /** Vidar's own engine only: one account instead of the provider's rotation. */
  accountId: z.string().optional(),
  /** The machine the runs work on: a joined worker's id, this computer when omitted (owner only). */
  machineId: z.string().optional(),
  /**
   * Who handed the task over when an agent did (peer_task_start): the computer it asked from (`machine`, by
   * name; `machineId` the worker's id when a worker asked this computer) and the agent itself.
   */
  origin: z
    .object({ machine: z.string().min(1), machineId: z.string().optional(), agent: z.string().min(1) })
    .optional(),
  /** The user the task is for; its results land in their inbox. Anyone on the board can be assigned. */
  assigneeId: z.string().optional(),
  /**
   * The bot the card is handed to (ADR 0022): it wakes when the card reaches To do, works on it, moves it
   * and writes what it did. Its runs are the bot's turns, not runs of the card's engine.
   */
  botId: z.string().optional(),
  /** The tester's finding the card is for (ADR 0042 §5): the card shows its pictures and the decision. */
  findingId: z.string().optional(),
  /** The retro's finding the card is for (ADR 0050): the card shows it and the owner's decision. */
  retroFindingId: z.string().optional(),
  status: TaskStatus,
  priority: TaskPriority,
  labels: z.array(z.string().trim().min(1).max(40)).max(20),
});
export type Task = z.infer<typeof Task>;

/** One run started for a task, as the board shows it. */
export const TaskRun = z.object({
  runId: z.string(),
  startedAt: z.iso.datetime(),
  status: RunStatus,
  costUsd: z.number().nonnegative(),
  costIsEstimate: z.boolean(),
});
export type TaskRun = z.infer<typeof TaskRun>;

export const TaskView = z.object({
  task: Task,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** The user who created the task. */
  ownerUserId: z.string(),
  /** The project whose folder holds the task's folder, if any (derived, like a run's). */
  projectId: z.string().optional(),
  /** The schedule (autopilot) that created the task. */
  scheduleId: z.string().optional(),
  /** The Jira issue the task mirrors (a Jira task); Jira owns its title, description and status. */
  jira: TaskJira.optional(),
  /** A Jira task's repository and the agent it was handed to; absent when neither is set. */
  jiraAssignment: JiraAssignment.optional(),
  /** Newest first. */
  runs: z.array(TaskRun),
  /** Over every run of the task. */
  costUsd: z.number().nonnegative(),
  costIsEstimate: z.boolean(),
});
export type TaskView = z.infer<typeof TaskView>;

/**
 * task: a task's run finished its turn or failed · schedule: a schedule's run or chat finished, or the
 * schedule could not start · approval: a run or chat waits for an approval or an answer · budget: a daily
 * budget passed 80% or 100% · day: today's summary is ready (the Today page).
 */
export const InboxKind = z.enum([
  "task",
  "schedule",
  "approval",
  "budget",
  "incident",
  "notice",
  "report",
  "goal",
  /** The loop guard held a conversation between two agents (`thread`); it waits for the owner. */
  "talk",
  "day",
]);
export type InboxKind = z.infer<typeof InboxKind>;

/** ok: finished · failed: ended with an error · waiting: needs an answer · warning: a budget alert. */
export const InboxTone = z.enum(["ok", "failed", "waiting", "warning"]);
export type InboxTone = z.infer<typeof InboxTone>;

export const InboxItem = z.object({
  id: z.string(),
  kind: InboxKind,
  at: z.iso.datetime(),
  tone: InboxTone,
  /** One line, e.g. `Task "Fix the login" is ready for review`. */
  title: z.string(),
  /** The start of the answer, why it failed, the approval's action, or the budget's numbers. */
  detail: z.string().optional(),
  /** Files the turn changed (from its checkpoints), relative to the run's folder. */
  files: z.array(z.string()).optional(),
  /** What the turn cost. */
  costUsd: z.number().nonnegative().optional(),
  costIsEstimate: z.boolean().optional(),
  taskId: z.string().optional(),
  runId: z.string().optional(),
  chatId: z.string().optional(),
  scheduleId: z.string().optional(),
  /** An `incident` item: the incident it is about. */
  incidentId: z.string().optional(),
  /** A `notice` item: the customer notice waiting for the owner. */
  noticeId: z.string().optional(),
  /** A `report` item: the morning or weekly report. */
  reportId: z.string().optional(),
  /** A `day` item: the local day whose summary is ready (`YYYY-MM-DD`). */
  day: z.string().optional(),
  /** A `goal` item: the bot whose goal waits for the owner's review, or is stuck (ADR 0038). */
  botId: z.string().optional(),
  /** A `talk` item: the held thread (`TalkThread.key`). */
  thread: z.string().optional(),
  readAt: z.iso.datetime().optional(),
  /** Archived items leave the inbox; an answered approval is archived by itself. */
  archivedAt: z.iso.datetime().optional(),
});
export type InboxItem = z.infer<typeof InboxItem>;
