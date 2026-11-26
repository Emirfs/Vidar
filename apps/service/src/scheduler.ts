/**
 * Schedules: the autopilot timer. Each enabled schedule has its next fire time stored; one timer wakes the
 * service at the soonest one (at least every minute, so a sleeping computer or a changed clock is noticed),
 * fires what is due, and stores the next time. A fire starts a run, sends a chat message, or creates a task
 * and starts it (an autopilot), then follows the run or chat until its turn ends to record the result. A
 * scheduled run ends after that turn.
 *
 * Missed fires: a time that passed while the service was down fires once at start, however many times it
 * was missed, and the next time is counted from then.
 */
import { excerpt } from "@cockpit/gateways";
import {
  type ChatMessage,
  type EngineId,
  type FireTrigger,
  isBusy,
  quotaHold,
  type RunEvent,
  type RunStatus,
  type Schedule,
  type ScheduleFire,
  type ScheduleView,
  shortWindowReset,
} from "@cockpit/protocol";
import { checkSpec, nextFire, parseSpec, type ScheduleSpec, SpecError, withinWorkHours } from "./cron.ts";
import type { ScheduleRow, ServiceDatabase } from "./db.ts";
import { RequestError } from "./runs.ts";
import type { NewTask } from "./tasks.ts";

/** How many fires each schedule shows. */
const SHOWN_FIRES = 5;
/** How long after a reported window reset a held work slot tries again. */
const RESET_GRACE_MS = 60_000;
/** The timer wakes at least this often. */
const MAX_SLEEP_MS = 60_000;
/** How much of an answer a fire keeps. */
const DETAIL_CHARS = 600;

/** What a schedule can do; the service's run, chat and task managers. */
export interface ScheduleActions {
  startRun(params: {
    cwd?: string;
    engine: EngineId;
    prompt: string;
    model?: string;
    accountId?: string;
  }): string;
  /** Ends a run's engine and keeps the run (`RunManager.release`). */
  releaseRun(runId: string): Promise<void>;
  createChat(params: { model: string; accountId?: string; cwd?: string; text: string }): string;
  sendChat(chatId: string, text: string): Promise<void>;
  /** Creates a task, starts it, and returns both ids. */
  startTask(params: NewTask, scheduleId: string): { taskId: string; runId: string };
}

export interface ScheduleListener {
  /** Schedules, their next times or their fires changed. */
  changed(): void;
  /** A fire ended: its run or chat finished the turn, or it could not start. */
  result(schedule: Schedule, fire: ScheduleFire): void;
}

/** A fire whose run or chat is still working on it. */
interface Watch {
  schedule: Schedule;
  fire: ScheduleFire;
  kind: "run" | "chat";
  /** Chats report idle before they start working; a turn ends only after it was seen working. */
  working: boolean;
  answer?: string;
  error?: string;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Scheduler {
  readonly #watching = new Map<string, Watch>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #ticking = false;
  #stopped = false;

  constructor(
    private readonly db: ServiceDatabase,
    private readonly actions: ScheduleActions,
    private readonly listener: ScheduleListener,
  ) {}

  /** Fires, once each, the schedules whose time passed while the service was down, then waits for the next. */
  start(): void {
    void this.#tick("missed");
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  views(): ScheduleView[] {
    return this.db.listSchedules().map((row) => ({
      schedule: row.schedule,
      description: this.#describe(row.schedule.spec),
      createdAt: row.createdAt,
      ...(row.nextFireAt === undefined ? {} : { nextFireAt: row.nextFireAt }),
      ...(row.lastFireAt === undefined ? {} : { lastFireAt: row.lastFireAt }),
      fires: this.db.listScheduleFires(row.schedule.id, SHOWN_FIRES),
    }));
  }

  /** The soonest enabled schedule, for `/status`. */
  upcoming(): { name: string; at: string } | undefined {
    let soonest: { name: string; at: string } | undefined;
    for (const row of this.db.listSchedules()) {
      if (row.schedule.enabled && row.nextFireAt && (!soonest || row.nextFireAt < soonest.at))
        soonest = { name: row.schedule.name, at: row.nextFireAt };
    }
    return soonest;
  }

  set(schedule: Schedule, now: Date = new Date()): void {
    let spec: ScheduleSpec;
    try {
      spec = checkSpec(schedule.spec, now);
    } catch (error) {
      if (error instanceof SpecError) throw new RequestError(error.message);
      throw error;
    }
    const { target } = schedule;
    if (schedule.quotaReserve !== undefined) {
      if (target.kind !== "chat" && target.engine !== "cockpit")
        throw new RequestError("Quota pacing needs Cockpit Agent.");
      const account = this.db.accounts.list().find((a) => a.id === target.accountId);
      const model =
        target.kind === "chat" && target.chatId ? this.db.getChat(target.chatId)?.model : target.model;
      if (
        !account ||
        account.kind !== "oauth" ||
        !["openai", "anthropic"].includes(account.provider) ||
        !model?.startsWith(`${account.provider}/`)
      )
        throw new RequestError("Choose a matching subscription account for quota pacing.");
      if (target.kind === "chat" && target.chatId && this.db.getChat(target.chatId)?.accountId !== account.id)
        throw new RequestError("The chat must use the pinned quota account.");
    }
    if (target.kind === "chat") {
      if (target.chatId === undefined && target.model === undefined)
        throw new RequestError("Pick the chat to write to, or a model for a new chat each time.");
      if (target.chatId !== undefined && !this.db.getChat(target.chatId))
        throw new RequestError("That chat no longer exists.");
    }
    if (target.kind === "task" && target.engine === "cockpit" && !target.model)
      throw new RequestError("cockpit's own agent needs a model.");
    const existing = this.db.getSchedule(schedule.id);
    const keepNext =
      existing?.schedule.enabled &&
      existing.schedule.spec === schedule.spec &&
      existing.nextFireAt !== undefined;
    const row: ScheduleRow = {
      schedule,
      createdAt: existing?.createdAt ?? now.toISOString(),
      ...(existing?.lastFireAt === undefined ? {} : { lastFireAt: existing.lastFireAt }),
    };
    if (schedule.enabled) {
      const next = keepNext ? existing?.nextFireAt : nextFire(spec, now)?.toISOString();
      if (next !== undefined) row.nextFireAt = next;
    }
    this.db.saveSchedule(row);
    this.listener.changed();
    this.#arm();
  }

  remove(scheduleId: string): void {
    this.db.removeSchedule(scheduleId);
    this.listener.changed();
    this.#arm();
  }

  /** Fires a schedule now, whether it is on or not; returns the run or chat it started. */
  async runNow(scheduleId: string): Promise<string> {
    const row = this.db.getSchedule(scheduleId);
    if (!row) throw new RequestError("This schedule no longer exists.");
    const fire = await this.#fire(row, "manual", new Date());
    const created = fire.runId ?? fire.chatId;
    if (fire.status === "failed" || created === undefined)
      throw new RequestError(fire.detail ?? "The schedule could not start.");
    return created;
  }

  /** Whether a run or chat is working on a fire right now: its result is reported as the fire's. */
  watches(id: string): boolean {
    return this.#watching.has(id);
  }

  runEvent(runId: string, event: RunEvent): void {
    const watch = this.#watching.get(runId);
    if (!watch) return;
    if (event.kind === "message" && event.role === "assistant" && event.text.trim())
      watch.answer = event.text;
    else if (event.kind === "error") watch.error = event.message;
    else if (event.kind === "status" && !isBusy(event.status)) {
      if (event.status === "idle") {
        this.#finish(runId, watch, "ok");
        // Its turn is the job: the engine goes so scheduled runs do not pile up as idle processes. The
        // run stays and takes a follow-up like any other.
        queueMicrotask(() => void this.actions.releaseRun(runId).catch(() => {}));
      } else {
        this.#finish(runId, watch, "failed", event.detail);
      }
    }
  }

  chatMessage(chatId: string, message: ChatMessage): void {
    const watch = this.#watching.get(chatId);
    if (!watch) return;
    if (message.role === "assistant" && message.text.trim()) watch.answer = message.text;
    else if (message.role === "error") watch.error = message.text;
  }

  chatStatus(chatId: string, status: RunStatus): void {
    const watch = this.#watching.get(chatId);
    if (!watch) return;
    // A chat's agent reports `starting` and `idle` when it comes up, before the turn works.
    if (status === "working") watch.working = true;
    else if (status === "idle" && watch.working) this.#finish(chatId, watch, watch.error ? "failed" : "ok");
    else if (status === "failed") this.#finish(chatId, watch, "failed");
  }

  #describe(spec: string): string {
    try {
      return parseSpec(spec).description;
    } catch {
      return spec;
    }
  }

  #finish(id: string, watch: Watch, status: "ok" | "failed", reason?: string): void {
    this.#watching.delete(id);
    const text =
      status === "ok" ? (watch.answer ?? "Done.") : (watch.error ?? reason ?? watch.answer ?? "It failed.");
    const fire: ScheduleFire = { ...watch.fire, status, detail: excerpt(text, DETAIL_CHARS) };
    if (this.db.getSchedule(watch.schedule.id)) this.db.saveScheduleFire(watch.schedule.id, fire);
    this.listener.changed();
    this.listener.result(watch.schedule, fire);
  }

  /** Starts what the schedule does and records the fire; never throws. */
  async #fire(row: ScheduleRow, trigger: FireTrigger, now: Date): Promise<ScheduleFire> {
    const { schedule } = row;
    const fire: ScheduleFire = { id: crypto.randomUUID(), at: now.toISOString(), trigger, status: "started" };
    // The next time is stored before anything starts, so a fire that fails is not retried on every tick.
    row.lastFireAt = fire.at;
    if (trigger !== "manual") {
      const next = schedule.enabled ? nextFire(parseSpec(schedule.spec), now) : undefined;
      if (next === undefined) delete row.nextFireAt;
      else row.nextFireAt = next.toISOString();
    }
    this.db.saveSchedule(row);

    const { target } = schedule;
    if (schedule.quotaReserve !== undefined) {
      const chat = target.kind === "chat" && target.chatId ? this.db.getChat(target.chatId) : undefined;
      const changed =
        target.kind === "chat" &&
        target.chatId &&
        (chat?.accountId !== target.accountId ||
          !chat?.model.startsWith(
            `${this.db.accounts.list().find((a) => a.id === target.accountId)?.provider}/`,
          ));
      const account = this.db.accounts.list().find((a) => a.id === target.accountId);
      const reason = changed
        ? "The chat no longer uses the pinned quota account."
        : quotaHold(account?.quota, schedule.quotaReserve, now.getTime());
      if (reason) {
        fire.status = "held";
        fire.detail = reason;
        // A work slot held by an exhausted five-hour window comes back one minute after the provider's
        // reported reset, if that is still within working hours and before the next slot.
        const spec = parseSpec(schedule.spec);
        const reset = changed ? undefined : shortWindowReset(account?.quota, now.getTime());
        if (trigger !== "manual" && spec.kind === "workdays" && reset !== undefined) {
          const retry = new Date(reset + RESET_GRACE_MS);
          if (withinWorkHours(spec, retry) && (!row.nextFireAt || retry.toISOString() < row.nextFireAt)) {
            row.nextFireAt = retry.toISOString();
            this.db.saveSchedule(row);
            fire.detail = `${reason} Retrying at ${row.nextFireAt}, after the reported reset.`;
          }
        }
        this.db.saveScheduleFire(schedule.id, fire);
        this.listener.changed();
        return fire;
      }
    }
    try {
      if (target.kind === "run") {
        fire.runId = this.actions.startRun({
          engine: target.engine,
          prompt: target.prompt,
          ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
          ...(target.model === undefined ? {} : { model: target.model }),
          ...(target.accountId === undefined ? {} : { accountId: target.accountId }),
        });
        // Watched at once: the engine reports only after `startRun` returned.
        this.#watching.set(fire.runId, { schedule, fire, kind: "run", working: true });
      } else if (target.kind === "task") {
        const { kind: _kind, ...task } = target;
        const started = this.actions.startTask(task, schedule.id);
        fire.taskId = started.taskId;
        fire.runId = started.runId;
        // Like a run: its turn is the job, and the task's own inbox item reports it.
        this.#watching.set(fire.runId, { schedule, fire, kind: "run", working: true });
      } else if (target.chatId !== undefined) {
        const chatId = target.chatId;
        // Watched before sending: the chat may report while the send is under way.
        this.#watching.set(chatId, { schedule, fire, kind: "chat", working: false });
        fire.chatId = chatId;
        try {
          await this.actions.sendChat(chatId, target.prompt);
        } catch (error) {
          this.#watching.delete(chatId);
          throw error;
        }
      } else {
        if (target.model === undefined) throw new RequestError("A new chat needs a model.");
        fire.chatId = this.actions.createChat({
          model: target.model,
          text: target.prompt,
          ...(target.accountId === undefined ? {} : { accountId: target.accountId }),
          ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
        });
        // A new chat started working inside `createChat`.
        this.#watching.set(fire.chatId, { schedule, fire, kind: "chat", working: true });
      }
    } catch (error) {
      fire.status = "failed";
      fire.detail = errorText(error);
    }
    this.db.saveScheduleFire(schedule.id, fire);
    this.listener.changed();
    if (fire.status === "failed") this.listener.result(schedule, fire);
    return fire;
  }

  async #tick(trigger: FireTrigger): Promise<void> {
    if (this.#ticking || this.#stopped) return;
    this.#ticking = true;
    try {
      const now = new Date();
      const iso = now.toISOString();
      for (const row of this.db.listSchedules()) {
        if (this.#stopped) return;
        if (!row.schedule.enabled || !row.nextFireAt || row.nextFireAt > iso) continue;
        const spec = parseSpec(row.schedule.spec);
        if (spec.kind === "workdays" && now.getTime() - Date.parse(row.nextFireAt) >= 60_000) {
          // An old work slot is never a reason to start a billed call outside the chosen time.
          const next = nextFire(spec, now);
          if (next) row.nextFireAt = next.toISOString();
          else delete row.nextFireAt;
          this.db.saveSchedule(row);
          this.listener.changed();
          continue;
        }
        await this.#fire(row, trigger, now);
      }
    } finally {
      this.#ticking = false;
      this.#arm();
    }
  }

  #arm(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#stopped) return;
    let soonest: number | undefined;
    for (const row of this.db.listSchedules()) {
      if (!row.schedule.enabled || row.nextFireAt === undefined) continue;
      const at = Date.parse(row.nextFireAt);
      if (soonest === undefined || at < soonest) soonest = at;
    }
    if (soonest === undefined) return;
    const wait = Math.min(Math.max(0, soonest - Date.now()), MAX_SLEEP_MS);
    this.#timer = setTimeout(() => void this.#tick("timer"), wait);
  }
}
