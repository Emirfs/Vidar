/**
 * Wakes agents that work without the user (device agents, ADR 0021; bots, ADR 0022): each is a chat the
 * service writes to. A wake carries what woke it; wakes that arrive while the agent works are gathered and
 * reach it as one message once its turn ends, so turns never pile up. Turns run in YOLO: the agent's job is
 * its own to do. An agent with a goal goes on turn after turn until it says the goal is done (or asks to
 * wait). When the plan's 5-hour window passes 80 %, the "slow" triggers (goal steps, periodic checks) wait
 * for the window's reset; the others still wake it. A goal that cannot go on is stuck (ADR 0037): a failed
 * turn is tried again after 1, 5 and 15 minutes, and 10 goal steps in a row with no progress stop it; either
 * way the owner is asked.
 */
import type { AccountView, RunEvent, RunStatus, WakeTrigger } from "@vidar/protocol";

type PlanQuota = NonNullable<AccountView["quota"]>;

/** How long after a turn the next goal step starts: time for an event or a message to arrive first. */
export const GOAL_STEP_MS = 2_000;
/** Above this share of the 5-hour window, goal steps and checks wait for its reset. */
export const SLOW_AT_PERCENT = 80;
/** How long to wait when the window's reset time is unknown. */
const SLOW_RETRY_MS = 15 * 60_000;
/** After a failed turn, the goal's next step waits this long; one more failure after the last is stuck. */
export const GOAL_RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000];
/** Goal steps in a row with no progress after which the goal is stuck. */
export const STALL_STEPS = 10;

/** What the waker needs to know about one agent right now. */
export interface WakeTarget {
  enabled: boolean;
  paused: boolean;
  /** Its goal, while one is in progress. */
  goal?: string;
  /** Goal steps and checks would only fail (an offline board): they wait for another wake. */
  unreachable?: boolean;
}

export interface AgentWakerDeps {
  chats: {
    send(params: {
      chatId: string;
      text: string;
      controls?: { approvals: "always-ask" | "write" | "yolo" };
    }): Promise<void>;
    record(chatId: string, event: RunEvent): void;
    statusOf(chatId: string): RunStatus | undefined;
  };
  /** The agent's state; undefined for an agent that no longer exists. */
  target(id: string): WakeTarget | undefined;
  /** The agent's chat, created (empty) when it has none yet. */
  chatOf(id: string): Promise<string>;
  /** The plan quota the chat spends: its account's, else its provider's freshest. */
  quotaOf(chatId: string): PlanQuota | undefined;
  /** How a trigger is named at the head of the wake message ("Board event", "Goal"…). */
  title(trigger: WakeTrigger): string;
  /** Triggers that wait while the plan window is nearly spent, and while the target is unreachable. */
  slow: ReadonlySet<WakeTrigger>;
  /**
   * Called right before a wake goes out, the agent idle: it may clear the agent's conversation and give
   * what the wake should bring instead (a device bot's memory, ADR 0035). Undefined: the wake goes as it is.
   */
  prepare?(id: string, chatId: string): string | undefined;
  /** What a wake message ends with: its goal reminder. */
  goalReminder?(goal: string, id: string): string;
  /**
   * What the agent has made so far (its plan, its memory, its files), as a fingerprint compared before each
   * goal step: the same one STALL_STEPS steps in a row is no progress. Undefined: never stalls.
   */
  progress?(id: string): string | undefined;
  /** Its goal cannot go on (turns keep failing, no progress): the owner decides. */
  stuck?(id: string, reason: string): void;
  /** The text of a goal step. */
  goalStep?: string;
  changed(): void;
  now?: () => number;
  goalStepMs?: number;
  /** The pauses after failed turns (`GOAL_RETRY_MS`); tests shorten them. */
  goalRetryMs?: readonly number[];
}

/** What one agent does in its turn right now. */
export type Activity = "thinking" | "acting" | "waiting";

interface Pending {
  trigger: WakeTrigger;
  texts: string[];
  /** Someone asked the agent directly: it goes even while the agent is off (not while it is paused). */
  forced: boolean;
}

const DEFAULT_REMINDER = (goal: string) =>
  `\n\nYour goal, until it is done: ${goal}\nWhen it is done (or cannot be done), say so with your goal tool and a summary; until then you go on after each turn.`;

export class AgentWaker {
  /** Wakes waiting for the agent's turn to end, gathered per agent. */
  readonly #pending = new Map<string, Pending>();
  readonly #activity = new Map<string, Activity>();
  /** A message is on its way to the chat: the next status settles it. */
  readonly #delivering = new Set<string>();
  readonly #intervals = new Map<string, ReturnType<typeof setInterval>>();
  readonly #goalTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #slowed = new Map<string, number>();
  /** The agent asked to wait: no goal step before this time. */
  readonly #goalWait = new Map<string, number>();
  readonly #last = new Map<string, { at: string; trigger: WakeTrigger }>();
  /** Failed turns in a row while a goal is in progress. */
  readonly #failures = new Map<string, number>();
  /** The progress fingerprint at the last goal step, and how many steps since it last changed. */
  readonly #progress = new Map<string, { print: string; still: number }>();
  readonly #now: () => number;
  readonly #goalStepMs: number;

  constructor(private readonly deps: AgentWakerDeps) {
    this.#now = deps.now ?? Date.now;
    this.#goalStepMs = deps.goalStepMs ?? GOAL_STEP_MS;
  }

  stop(): void {
    for (const timer of this.#intervals.values()) clearInterval(timer);
    for (const timer of this.#goalTimers.values()) clearTimeout(timer);
    this.#intervals.clear();
    this.#goalTimers.clear();
  }

  /** The agent is gone: its timers stop and what waited is dropped. */
  forget(id: string): void {
    clearInterval(this.#intervals.get(id));
    clearTimeout(this.#goalTimers.get(id));
    for (const map of [
      this.#pending,
      this.#activity,
      this.#slowed,
      this.#last,
      this.#goalWait,
      this.#failures,
      this.#progress,
    ])
      map.delete(id);
    this.#intervals.delete(id);
    this.#goalTimers.delete(id);
    this.#delivering.delete(id);
  }

  /** A periodic wake every `minutes` (undefined: none) with `trigger` and `text`. */
  every(id: string, minutes: number | undefined, trigger: WakeTrigger, text: string): void {
    clearInterval(this.#intervals.get(id));
    this.#intervals.delete(id);
    if (minutes === undefined || !this.deps.target(id)?.enabled) return;
    this.#intervals.set(
      id,
      setInterval(() => void this.wake(id, trigger, text), minutes * 60_000),
    );
  }

  /**
   * Gathers a wake and sends it once the agent is free. `force` reaches an agent that is off (asking it is
   * using it); a paused one gets it once unpaused.
   */
  async wake(id: string, trigger: WakeTrigger, text: string, force = false): Promise<void> {
    const target = this.deps.target(id);
    if (!target) return;
    if (!force && (!target.enabled || target.paused)) return;
    const chatId = await this.deps.chatOf(id);
    if (this.deps.slow.has(trigger)) {
      if (target.unreachable) {
        this.deps.changed();
        return;
      }
      const until = this.#slowUntil(chatId);
      if (until !== undefined) {
        this.#slowed.set(id, until);
        if (trigger === "goal") this.scheduleGoal(id, until - this.#now() + 60_000);
        this.deps.changed();
        return;
      }
      this.#slowed.delete(id);
    }
    const line = `[${this.deps.title(trigger)}] ${text}`;
    const pending = this.#pending.get(id);
    if (pending) {
      pending.texts.push(line);
      pending.forced ||= force;
    } else this.#pending.set(id, { trigger, texts: [line], forced: force });
    if (target.paused || this.#busy(id, chatId)) {
      this.deps.changed();
      return;
    }
    await this.flush(id);
  }

  /**
   * Sends what waited as one message, when the agent is free; true when something went. An agent that is
   * off gets only what someone asked it directly; a paused one gets nothing until it is unpaused.
   */
  async flush(id: string): Promise<boolean> {
    const pending = this.#pending.get(id);
    const target = this.deps.target(id);
    if (!pending || !target) return false;
    if (target.paused || !(target.enabled || pending.forced)) return false;
    const chatId = await this.deps.chatOf(id);
    if (this.#busy(id, chatId)) return false;
    this.#pending.delete(id);
    clearTimeout(this.#goalTimers.get(id));
    const text = pending.texts.join("\n\n");
    this.#delivering.add(id);
    this.#last.set(id, { at: new Date(this.#now()).toISOString(), trigger: pending.trigger });
    this.deps.chats.record(chatId, { kind: "wake", trigger: pending.trigger, text });
    const reminder = target.goal ? (this.deps.goalReminder ?? DEFAULT_REMINDER)(target.goal, id) : "";
    let brief: string | undefined;
    try {
      brief = this.deps.prepare?.(id, chatId);
    } catch (error) {
      console.error("Preparing a wake failed; it goes as it is:", error);
    }
    const body = brief ? `${text}${reminder}\n\n${brief}` : `${text}${reminder}`;
    try {
      await this.deps.chats.send({ chatId, text: body, controls: { approvals: "yolo" } });
    } catch (error) {
      this.#delivering.delete(id);
      throw error;
    }
    this.deps.changed();
    return true;
  }

  /** Delivers what waited (an agent turned on or unpaused), else goes on with a goal in progress. */
  resume(id: string): void {
    void this.flush(id).then((sent) => {
      if (!sent) this.scheduleGoal(id);
    });
  }

  /** The agent's chat changed status: a turn that ended delivers what waited, or the goal's next step. */
  chatStatus(id: string, status: RunStatus): void {
    if (status === "working" || status === "starting") {
      this.#delivering.delete(id);
      if (this.#activity.get(id) !== "acting") this.#activity.set(id, "thinking");
    } else if (status === "waiting") this.#activity.set(id, "waiting");
    else {
      this.#delivering.delete(id);
      this.#activity.delete(id);
      if (status === "idle" || status === "done") {
        this.#failures.delete(id);
        this.resume(id);
      } else if (status === "failed") this.#failed(id);
      // A stopped or cut-off turn does not go on by itself: the next wake (or the service's start) does.
    }
    this.deps.changed();
  }

  /** What the agent does now: a tool call running is "acting". */
  chatEvent(id: string, event: RunEvent): void {
    if (event.kind !== "tool_call" && event.kind !== "tool_result") return;
    if (!this.#activity.has(id)) return;
    this.#activity.set(id, event.kind === "tool_call" ? "acting" : "thinking");
    this.deps.changed();
  }

  /** The next goal step after `delayMs` (or after the agent's own wait), when a goal is in progress. */
  scheduleGoal(id: string, delayMs = this.#goalStepMs): void {
    clearTimeout(this.#goalTimers.get(id));
    const target = this.deps.target(id);
    if (!target?.enabled || target.paused || !target.goal) return;
    // Unreachable (an offline board): its next wake starts a turn, and the goal goes on after that.
    if (target.unreachable) return;
    const waitUntil = this.#goalWait.get(id);
    const delay = Math.max(delayMs, waitUntil === undefined ? 0 : waitUntil - this.#now());
    this.#goalTimers.set(
      id,
      setTimeout(() => {
        this.#goalTimers.delete(id);
        this.#goalWait.delete(id);
        if (this.#stalled(id)) return;
        void this.wake(id, "goal", this.deps.goalStep ?? "Go on with your goal: take the next step.");
      }, delay),
    );
  }

  /** The agent has nothing to do for now: its next goal step waits `minutes`; other wakes come sooner. */
  waitGoal(id: string, minutes: number): void {
    this.#goalWait.set(id, this.#now() + minutes * 60_000);
    this.scheduleGoal(id);
    this.deps.changed();
  }

  /** The goal ended or changed: no step is due and no wait holds, and failures and stalls start over. */
  clearGoal(id: string): void {
    clearTimeout(this.#goalTimers.get(id));
    this.#goalWait.delete(id);
    this.#failures.delete(id);
    this.#progress.delete(id);
  }

  /** A turn failed: with a goal in progress its next step comes after a pause, until the retries run out. */
  #failed(id: string): void {
    const target = this.deps.target(id);
    if (!target?.goal || !target.enabled || target.paused) return;
    const failures = (this.#failures.get(id) ?? 0) + 1;
    this.#failures.set(id, failures);
    const pause = (this.deps.goalRetryMs ?? GOAL_RETRY_MS)[failures - 1];
    if (pause !== undefined) {
      this.scheduleGoal(id, pause);
      return;
    }
    this.clearGoal(id);
    this.deps.stuck?.(
      id,
      `Its turns failed ${failures} times in a row; each failure was tried again after a pause.`,
    );
  }

  /** Before a goal step: true (and the goal is stuck) when the agent made no progress for STALL_STEPS steps. */
  #stalled(id: string): boolean {
    const print = this.deps.progress?.(id);
    if (print === undefined) return false;
    const last = this.#progress.get(id);
    const still = last?.print === print ? last.still + 1 : 0;
    this.#progress.set(id, { print, still });
    if (still < STALL_STEPS) return false;
    this.clearGoal(id);
    this.deps.stuck?.(
      id,
      `No progress in ${STALL_STEPS} goal steps: its plan, memory, notebook and files stayed the same.`,
    );
    return true;
  }

  /** Stops the goal timer (an agent turned off or paused); the goal itself stays. */
  hold(id: string): void {
    clearTimeout(this.#goalTimers.get(id));
  }

  // Views.

  activity(id: string): Activity | undefined {
    return this.#activity.get(id);
  }

  /** Until when slow wakes wait for the plan window; undefined when they do not. */
  slowedUntil(id: string): number | undefined {
    const until = this.#slowed.get(id);
    return until !== undefined && until > this.#now() ? until : undefined;
  }

  waitUntil(id: string): number | undefined {
    return this.#goalWait.get(id);
  }

  last(id: string): { at: string; trigger: WakeTrigger } | undefined {
    return this.#last.get(id);
  }

  pending(id: string): number {
    return this.#pending.get(id)?.texts.length ?? 0;
  }

  #busy(id: string, chatId: string): boolean {
    if (this.#delivering.has(id)) return true;
    const status = this.deps.chats.statusOf(chatId);
    return status === "working" || status === "starting" || status === "waiting";
  }

  #slowUntil(chatId: string): number | undefined {
    const quota = this.deps.quotaOf(chatId);
    if (!quota) return undefined;
    const now = this.#now();
    const short = quota.windows.filter((w) => w.minutes <= 300 && w.usedPercent >= SLOW_AT_PERCENT);
    if (short.length === 0) return undefined;
    const resets = short.map((w) => (w.resetAt ? Date.parse(w.resetAt) : now + SLOW_RETRY_MS));
    const until = Math.max(...resets);
    return until > now ? until : undefined;
  }
}
