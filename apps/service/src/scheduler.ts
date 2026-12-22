/**
 * Schedules: the autopilot timer. Each enabled schedule has its next fire time stored; one timer wakes the
 * service at the soonest one (at least every minute, so a sleeping computer or a changed clock is noticed),
 * fires what is due, and stores the next time. A fire sends the prompt into the schedule's run, sends a chat
 * message, or creates a task and starts it (an autopilot), then follows the run or chat until its turn ends
 * to record the result.
 *
 * A run schedule keeps one conversation (`runs.schedule_id`): its first fire starts the run, every later one
 * sends the prompt into it as the next message, so following a pull request every 15 minutes is one
 * conversation that remembers what it saw, not a new one per fire. Its engine is released after each turn
 * and resumed by the next fire. A fire while the last turn is still working is held and starts nothing; a
 * run removed since, or one on another engine than the schedule's, makes the next fire start a new one.
 *
 * Missed fires: a time that passed while the service was down fires once at start, however many times it
 * was missed, and the next time is counted from then.
 *
 * Preflight: before a fire starts anything, and before an enabled schedule is saved, `preflight` looks at
 * what the fire needs (the engine, Vidar's model and account, the folder, the chat). A fire that fails it
 * starts nothing and is recorded as failed, so three in a row turn the schedule off and Health shows it.
 *
 * Wake check: a schedule with a `check` runs that command before a timed fire starts anything. Nothing new
 * starts nothing and stores no fire (the view's `quietAt` says when); anything else starts the fire with
 * what the command printed added to the prompt; a command that fails is a failed fire. "Run now" always
 * starts, with what the command printed when it printed something.
 */
import { excerpt } from "@vidar/gateways";
import {
  type ChatMessage,
  type EngineInfo,
  type FireTrigger,
  isBusy,
  quotaHold,
  type RunEvent,
  type RunStatus,
  type Schedule,
  type ScheduleFire,
  type ScheduleView,
  shortWindowReset,
} from "@vidar/protocol";
import { checkSpec, nextFire, parseSpec, type ScheduleSpec, SpecError, withinWorkHours } from "./cron.ts";
import type { ScheduleRow, ServiceDatabase } from "./db.ts";
import { resolveFolder } from "./projects.ts";
import { RequestError, type RunParams } from "./runs.ts";
import type { NewTask } from "./tasks.ts";
import { type CheckResult, checkProblem, checkReport, type RunCheck, runWakeCheck } from "./wake-check.ts";

/** How many fires each schedule shows. */
const SHOWN_FIRES = 5;
/** How long after a reported window reset a held work slot tries again. */
const RESET_GRACE_MS = 60_000;
/** The timer wakes at least this often. */
const MAX_SLEEP_MS = 60_000;
/** How much of an answer a fire keeps. */
const DETAIL_CHARS = 600;
/** A schedule whose last this-many fires all failed is turned off instead of starting the same failure again. */
const OFF_AFTER_FAILURES = 3;
/** How the fire that turned its schedule off begins its detail (Health tells it from a plain failure). */
export const TURNED_OFF = `Turned off after ${OFF_AFTER_FAILURES} failures in a row.`;

/** What a preflight looks at besides the database. */
export interface ScheduleWorld {
  /** The engines on this computer, once `available()` was asked. */
  engines(): Promise<readonly EngineInfo[]>;
  /**
   * The models Vidar's model layer offers (catalog and discovered, for providers with a usable account);
   * undefined while it cannot list them, so a failed listing never fails a fire.
   */
  models(): Promise<readonly { ref: string }[] | undefined>;
  /** The model a run or task of Vidar's own agent takes when its schedule names none; undefined when none is offered. */
  defaultModel(): Promise<string | undefined>;
}

/** What a schedule can do; the service's run, chat and task managers. */
export interface ScheduleActions {
  startRun(params: RunParams & { scheduleId: string }): string;
  /**
   * Sends the next prompt into the schedule's run at rest (`RunManager.send`, which resumes a released
   * engine); a Vidar run is set to `model` and `accountId` (empty: the provider's rotation) first.
   */
  sendRun(runId: string, prompt: string, model?: string, accountId?: string): void;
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
  /** When each schedule's check command last found nothing new. */
  readonly #quietAt = new Map<string, string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #ticking = false;
  #stopped = false;

  constructor(
    private readonly db: ServiceDatabase,
    private readonly actions: ScheduleActions,
    private readonly listener: ScheduleListener,
    private readonly world: ScheduleWorld,
    /** Runs a schedule's check command; tests give their own. */
    private readonly runCheck: RunCheck = runWakeCheck,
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
      ...(this.#quietAt.has(row.schedule.id)
        ? { quietAt: this.#quietAt.get(row.schedule.id) as string }
        : {}),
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

  /**
   * Stores a schedule. Refused when its timing or quota pacing is wrong, and, while it is on, when its
   * preflight finds problems: a schedule that can only fail is not armed.
   */
  async set(schedule: Schedule, now: Date = new Date()): Promise<void> {
    const spec = this.#validate(schedule, now);
    if (schedule.enabled) {
      const problems = await this.preflight(schedule);
      if (problems.length > 0) throw new RequestError(problems.join(" "));
    }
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

  /**
   * Everything that would refuse or fail the schedule, without storing or firing it (`schedule_check`):
   * its timing and quota pacing, then its preflight whether it is on or not. Empty when it is ready.
   */
  async check(schedule: Schedule, now: Date = new Date()): Promise<string[]> {
    const problems: string[] = [];
    try {
      this.#validate(schedule, now);
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      problems.push(error.message);
    }
    for (const problem of await this.preflight(schedule))
      if (!problems.includes(problem)) problems.push(problem);
    return problems;
  }

  /**
   * What would make a fire fail before it does anything, each in words the owner can act on; starts
   * nothing. The engine is installed and available; Vidar's model layer (a Vidar run or task, a new chat
   * each time) has a `provider/model` it offers and an account of that provider, and a pinned account
   * exists and matches; the folder exists; a chat target's chat exists. A Vidar run or task that names no
   * model is checked with the one it would take (`ScheduleWorld.defaultModel`).
   */
  async preflight(schedule: Schedule): Promise<string[]> {
    const { target } = schedule;
    const problems: string[] = [];
    if (target.kind !== "chat") {
      const engine = (await this.world.engines()).find((e) => e.id === target.engine);
      if (!engine) problems.push(`The ${target.engine} engine is not installed on this computer.`);
      else if (!engine.ok)
        problems.push(`${engine.label} is not available${engine.reason ? `: ${engine.reason}` : "."}`);
    }
    if (target.kind === "chat" && target.chatId !== undefined) {
      if (!this.db.getChat(target.chatId)) problems.push("That chat no longer exists.");
    } else if (target.kind === "chat" || target.engine === "vidar") {
      const model = target.model ?? (target.kind === "chat" ? undefined : await this.world.defaultModel());
      if (model === undefined)
        problems.push(
          target.kind === "chat"
            ? "Pick the chat to write to, or a model for a new chat each time."
            : "Vidar's own agent needs a model: add an account in Settings › Accounts.",
        );
      else problems.push(...(await this.#modelProblems(model, target.accountId)));
    }
    const cwd = target.kind === "chat" && target.chatId !== undefined ? undefined : target.cwd;
    if (cwd !== undefined) {
      try {
        resolveFolder(cwd);
      } catch (error) {
        problems.push(errorText(error));
      }
    }
    return problems;
  }

  /** Whether Vidar's model layer can serve `model` on the schedule's account. */
  async #modelProblems(model: string, accountId: string | undefined): Promise<string[]> {
    const slash = model.indexOf("/");
    if (slash <= 0 || slash === model.length - 1)
      return [`"${model}" is not a model reference; use provider/model.`];
    const provider = model.slice(0, slash);
    const accounts = this.db.accounts.list();
    const problems: string[] = [];
    // A model the layer offers is served, whatever its accounts look like (a keyless provider has none);
    // the account rules only explain why one is not offered.
    const offered = await this.world.models();
    if (!offered?.some((m) => m.ref === model)) {
      const own = accounts.filter((a) => a.provider === provider);
      if (own.length === 0) problems.push(`No ${provider} account is set up.`);
      else if (own.every((a) => a.needsLogin)) problems.push(`Every ${provider} account needs a new login.`);
      else if (offered)
        problems.push(`Your ${provider} accounts do not offer "${model}"; pick a model from the list.`);
    }
    if (accountId) {
      const pinned = accounts.find((a) => a.id === accountId);
      if (!pinned) problems.push("The schedule's account no longer exists.");
      else if (pinned.provider !== provider)
        problems.push(`The schedule's account "${pinned.label}" is not a ${provider} account.`);
    }
    return problems;
  }

  /** The schedule's timing, quota pacing and chat target as `set` refuses them; returns the parsed timing. */
  #validate(schedule: Schedule, now: Date): ScheduleSpec {
    let spec: ScheduleSpec;
    try {
      spec = checkSpec(schedule.spec, now);
    } catch (error) {
      if (error instanceof SpecError) throw new RequestError(error.message);
      throw error;
    }
    const { target } = schedule;
    const problem = schedule.check && checkProblem(schedule.check);
    if (problem) throw new RequestError(problem);
    if (schedule.quotaReserve !== undefined) {
      if (target.kind !== "chat" && target.engine !== "vidar")
        throw new RequestError("Quota pacing needs Vidar Agent.");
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
    return spec;
  }

  remove(scheduleId: string): void {
    this.#quietAt.delete(scheduleId);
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
    if (this.db.getSchedule(watch.schedule.id)) {
      this.db.saveScheduleFire(watch.schedule.id, fire);
      if (status === "failed") this.#offAfterFailures(watch.schedule.id, fire);
    }
    this.listener.changed();
    this.listener.result(watch.schedule, fire);
  }

  /** Turns a schedule off once its last fires all failed, so a broken one stops starting work on every tick. */
  #offAfterFailures(scheduleId: string, fire: ScheduleFire): void {
    const row = this.db.getSchedule(scheduleId);
    if (!row?.schedule.enabled) return;
    const recent = this.db.listScheduleFires(scheduleId, OFF_AFTER_FAILURES);
    if (recent.length < OFF_AFTER_FAILURES || recent.some((f) => f.status !== "failed")) return;
    row.schedule = { ...row.schedule, enabled: false };
    delete row.nextFireAt;
    this.db.saveSchedule(row);
    fire.detail = excerpt(`${TURNED_OFF} ${fire.detail ?? ""}`.trim(), DETAIL_CHARS);
    this.db.saveScheduleFire(scheduleId, fire);
    this.#arm();
  }

  /** The folder a schedule's check command runs in: its target's, an existing chat's, else home. */
  #checkFolder(target: Schedule["target"]): string {
    const cwd =
      target.kind === "chat" && target.chatId !== undefined
        ? this.db.getChat(target.chatId)?.cwd
        : target.cwd;
    return resolveFolder(cwd ?? "~");
  }

  /** Starts what the schedule does and records the fire; never throws. */
  async #fire(row: ScheduleRow, trigger: FireTrigger, now: Date): Promise<ScheduleFire> {
    const { schedule } = row;
    const fire: ScheduleFire = { id: crypto.randomUUID(), at: now.toISOString(), trigger, status: "started" };
    const firedBefore = row.lastFireAt;
    // The next time is stored before anything starts, so a fire that fails is not retried on every tick.
    row.lastFireAt = fire.at;
    if (trigger !== "manual") {
      const next = schedule.enabled ? nextFire(parseSpec(schedule.spec), now) : undefined;
      if (next === undefined) delete row.nextFireAt;
      else row.nextFireAt = next.toISOString();
    }
    this.db.saveSchedule(row);

    // Nothing starts that can only fail; the failed fire counts toward turning the schedule off.
    const problems = await this.preflight(schedule);
    if (problems.length > 0) {
      fire.status = "failed";
      fire.detail = excerpt(problems.join(" "), DETAIL_CHARS);
      return this.#record(schedule, fire);
    }
    // What the check command printed, for the prompt; nothing new on a timed fire starts nothing at all.
    let found = "";
    // While the schedule's run still works on the last fire this one is held below: the command waits too,
    // so what it would print is not lost on a fire that starts nothing.
    const run = schedule.target.kind === "run" ? this.db.scheduleRun(schedule.id) : undefined;
    const working =
      run !== undefined &&
      schedule.target.kind === "run" &&
      run.engine === schedule.target.engine &&
      (isBusy(run.status) || this.#watching.has(run.id));
    if (schedule.check && !working) {
      let result: CheckResult;
      try {
        result = await this.runCheck(schedule.check, this.#checkFolder(schedule.target));
      } catch (error) {
        result = { quiet: false, failed: true, text: `The check command could not run: ${errorText(error)}` };
      }
      if (result.failed) {
        fire.status = "failed";
        fire.detail = excerpt(result.text, DETAIL_CHARS);
        return this.#record(schedule, fire);
      }
      if (result.quiet && trigger !== "manual") {
        // Not a fire: the last one stays the last one, and only the next time moved.
        if (firedBefore === undefined) delete row.lastFireAt;
        else row.lastFireAt = firedBefore;
        this.db.saveSchedule(row);
        this.#quietAt.set(schedule.id, fire.at);
        this.listener.changed();
        return { ...fire, status: "held", detail: "Its check found nothing new." };
      }
      if (!result.quiet) found = `\n\n${checkReport(schedule.check, result.text)}`;
    }
    const target =
      found === ""
        ? schedule.target
        : schedule.target.kind === "task"
          ? { ...schedule.target, description: `${schedule.target.description}${found}` }
          : { ...schedule.target, prompt: `${schedule.target.prompt}${found}` };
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
        const run = this.db.scheduleRun(schedule.id);
        if (run?.engine === target.engine && (isBusy(run.status) || this.#watching.has(run.id))) {
          fire.status = "held";
          fire.detail = "The previous turn is still working.";
        } else if (run?.engine === target.engine) {
          // Watched before sending: a loaded engine at rest reports as soon as it has the prompt.
          this.#watching.set(run.id, { schedule, fire, kind: "run", working: true });
          fire.runId = run.id;
          try {
            if (target.engine === "vidar")
              this.actions.sendRun(run.id, target.prompt, target.model, target.accountId ?? "");
            else this.actions.sendRun(run.id, target.prompt);
          } catch (error) {
            this.#watching.delete(run.id);
            throw error;
          }
        } else {
          fire.runId = this.actions.startRun({
            engine: target.engine,
            prompt: target.prompt,
            scheduleId: schedule.id,
            unattended: true,
            ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
            ...(target.model === undefined ? {} : { model: target.model }),
            ...(target.accountId === undefined ? {} : { accountId: target.accountId }),
          });
          // Watched at once: the engine reports only after `startRun` returned.
          this.#watching.set(fire.runId, { schedule, fire, kind: "run", working: true });
        }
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
    return this.#record(schedule, fire);
  }

  /** Stores a fire that started or failed at once; a failure is reported and counts toward turning it off. */
  #record(schedule: Schedule, fire: ScheduleFire): ScheduleFire {
    this.db.saveScheduleFire(schedule.id, fire);
    if (fire.status === "failed") this.#offAfterFailures(schedule.id, fire);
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
