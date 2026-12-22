/**
 * Schedules: timers that start a run, send a chat message, or create a task and start it at set times. A
 * schedule with a task target is an autopilot: its recurring work lands on the board and in the inbox. The
 * service parses the timing (`spec`), keeps the next fire time, and records what each fire did.
 */
import { z } from "zod";
import { EngineId } from "./runs.ts";
import { TaskPriority } from "./tasks.ts";
import { WakeCheck } from "./wake-check.ts";

/** What a schedule does when it fires. */
export const ScheduleTarget = z.discriminatedUnion("kind", [
  /** Starts a run like the new-run dialog; it ends after its first turn. */
  z.object({
    kind: z.literal("run"),
    engine: EngineId,
    /** Home when omitted; `~` is the home folder. */
    cwd: z.string().min(1).optional(),
    prompt: z.string().trim().min(1),
    model: z.string().min(1).optional(),
    accountId: z.string().optional(),
  }),
  /** Sends `prompt` to an existing chat, or starts a new chat with `model` each time. */
  z.object({
    kind: z.literal("chat"),
    chatId: z.string().optional(),
    /** `provider/modelId`; required without `chatId`. */
    model: z.string().min(1).optional(),
    accountId: z.string().optional(),
    cwd: z.string().min(1).optional(),
    prompt: z.string().trim().min(1),
  }),
  /**
   * An autopilot: creates a task (in progress, on the board) and starts it like the task's Start button.
   * The task goes to Review and its result to the inbox when the run's turn ends; the run then ends.
   */
  z.object({
    kind: z.literal("task"),
    engine: EngineId,
    cwd: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(20_000),
    model: z.string().min(1).optional(),
    accountId: z.string().optional(),
    priority: TaskPriority.optional(),
    labels: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  }),
]);
export type ScheduleTarget = z.infer<typeof ScheduleTarget>;

export const Schedule = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  /**
   * When it fires, in the service's local time: `every 15 minutes`, `every 2 hours`, `daily 09:00`,
   * `weekdays 09:00`, `mon,wed,fri 18:30`, or a five-field cron line (`0 9 * * 1-5`).
   * `workdays 09:00-18:00 Europe/Istanbul` uses five-hour slots in the named time zone and skips missed slots.
   */
  spec: z.string().trim().min(1).max(200),
  target: ScheduleTarget,
  /** Skip a launch if the pinned account cannot retain this share of its reported weekly plan. */
  quotaReserve: z.number().int().min(1).max(99).optional(),
  /**
   * The command a timed fire runs first: the fire starts its run, chat or task only when it prints something
   * new, with what it printed added to the prompt. "Run now" always starts.
   */
  check: WakeCheck.optional(),
  enabled: z.boolean(),
});
export type Schedule = z.infer<typeof Schedule>;

/**
 * timer: at its time · missed: its time passed while the service was down, fired once at start ·
 * manual: "Run now".
 */
export const FireTrigger = z.enum(["timer", "missed", "manual"]);
export type FireTrigger = z.infer<typeof FireTrigger>;

/** started: the run or chat works on it · ok: it finished its turn · failed: it could not start or failed. */
export const FireStatus = z.enum(["started", "ok", "failed", "held"]);
export type FireStatus = z.infer<typeof FireStatus>;

export const ScheduleFire = z.object({
  id: z.string(),
  at: z.iso.datetime(),
  trigger: FireTrigger,
  status: FireStatus,
  /** The answer's start, or why it failed. */
  detail: z.string().optional(),
  runId: z.string().optional(),
  chatId: z.string().optional(),
  /** The task a task target created. */
  taskId: z.string().optional(),
});
export type ScheduleFire = z.infer<typeof ScheduleFire>;

export const ScheduleView = z.object({
  schedule: Schedule,
  /** The timing in words, e.g. "Weekdays at 09:00". */
  description: z.string(),
  createdAt: z.iso.datetime(),
  /** Absent while the schedule is off. */
  nextFireAt: z.iso.datetime().optional(),
  lastFireAt: z.iso.datetime().optional(),
  /** When its check command last found nothing new, so nothing started. */
  quietAt: z.iso.datetime().optional(),
  /** Newest first, the last few. */
  fires: z.array(ScheduleFire),
});
export type ScheduleView = z.infer<typeof ScheduleView>;
