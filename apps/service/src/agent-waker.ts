/**
 * Wakes agents that work without the user (device agents, ADR 0021; bots, ADR 0022): each is a chat the
 * service writes to. A wake carries what woke it; wakes that arrive while the agent works are gathered and
 * reach it as one message once its turn ends, so turns never pile up. Turns run in YOLO: the agent's job is
 * its own to do. An agent with a goal goes on turn after turn until it says the goal is done (or asks to
 * wait). When the plan's 5-hour window passes 80 %, the "slow" triggers (goal steps, periodic checks) wait
 * for the window's reset; the others still wake it.
 *
 * The agents share the user's accounts, so they are kept from flooding them (ADR 0037):
 * - Only `maxTurns` agents work at once on their own initiative; the others' wakes wait their turn, oldest
 *   first. A wake someone asked for (`force`: the user, another agent) never waits, since the asker may be
 *   holding a turn open for the answer.
 * - A turn that stops on an error (a limit, an overloaded provider) does not start the next goal step. The
 *   agent waits (until the account frees up when the error says when, else longer after each failure) and then
 *   goes on where it stopped (`retry`). After `MAX_ATTEMPTS` failures in a row, or an error that does not pass
 *   by itself (a login), it stops trying and its owner is told.
 * - Goal steps that do nothing (no tool call) come slower and slower, up to `IDLE_GOAL_MAX_MS` apart.
 *
 * A goal that makes no progress is stuck (ADR 0038): 10 goal steps in a row with the agent's plan, memory and
 * files unchanged stop it, and its owner decides.
 */
import {
  type AccountView,
  type BotFailure,
  type BotTurn,
  type ChatMessage,
  classifyFailure,
  type FailureClass,
  type RunEvent,
  type RunStatus,
  type WakeTrigger,
} from "@vidar/protocol";
import { logFailure } from "./log.ts";

type PlanQuota = NonNullable<AccountView["quota"]>;

/** How long after a turn the next goal step starts: time for an event or a message to arrive first. */
export const GOAL_STEP_MS = 2_000;
/** Above this share of the 5-hour window, goal steps and checks wait for its reset. */
export const SLOW_AT_PERCENT = 80;
/** How long to wait when the window's reset time is unknown. */
const SLOW_RETRY_MS = 15 * 60_000;
/** Agents working at once on their own initiative, by default. */
export const MAX_TURNS = 2;
/** Turns in a row that may stop on an error before the agent stops trying. */
export const MAX_ATTEMPTS = 5;
/** The first wait after a failed turn; it doubles with each failure in a row. */
export const RETRY_BASE_MS = 60_000;
/** The longest wait after a failed turn whose error named no time. */
export const RETRY_MAX_MS = 30 * 60_000;
/** A limit's own reset time, plus this, so the account is free when the retry goes. */
const RETRY_MARGIN_MS = 30_000;
/** The longest wait between goal steps that do nothing. */
export const IDLE_GOAL_MAX_MS = 30 * 60_000;
/** Turn lengths kept per agent for the typical one. */
const DURATIONS_KEPT = 7;
/** Failures that pass by themselves: the agent tries again after a wait. */
const RETRIED: ReadonlySet<FailureClass> = new Set(["limit", "timeout", "provider", "other"]);
/** Goal steps in a row with no progress after which the goal is stuck (ADR 0038). */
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
  /**
   * Whether this wake may start a turn now; false drops it. The tester's working hours and daily cap
   * (ADR 0042 §4). Not asked for a forced wake.
   */
  admit?(id: string, trigger: WakeTrigger): boolean;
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
  /**
   * Until when the agent rests outside its working hours (epoch ms): its `slow` wakes wait (a goal step) or
   * drop (a check, which comes again). Undefined: it may work now.
   */
  restUntil?(id: string): number | undefined;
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
  /** Its goal makes no progress (ADR 0038): the owner decides. */
  stuck?(id: string, reason: string): void;
  /** The text of a goal step. */
  goalStep?: string;
  /** The agent stopped trying after failed turns: its owner should hear of it. */
  gaveUp?(id: string, failure: BotFailure): void;
  changed(): void;
  now?: () => number;
  goalStepMs?: number;
  /** Agents working at once on their own initiative (`MAX_TURNS`). */
  maxTurns?: number;
  /** The first wait after a failed turn (`RETRY_BASE_MS`). */
  retryBaseMs?: number;
}

/** What one agent does in its turn right now. */
export type Activity = "thinking" | "acting" | "waiting";

interface Pending {
  trigger: WakeTrigger;
  texts: string[];
  /** Someone asked the agent directly: it goes even while the agent is off (not while it is paused). */
  forced: boolean;
  /** When the first of these wakes came: the oldest waits first for a free turn. */
  since: number;
  /** Told whether the wakes reached the agent: true as they are handed to its chat, false when they never do. */
  reached: ((reached: boolean) => void)[];
}

interface Turn {
  startedAt: number;
  trigger?: WakeTrigger;
  doing?: string;
  plan?: BotTurn["plan"];
  /** It called a tool: the turn did something. */
  acted: boolean;
  /** The latest error, unless the agent went on after it (a call or an answer). */
  error?: string;
}

const DEFAULT_REMINDER = (goal: string) =>
  `\n\nYour goal, until it is done: ${goal}\nWhen it is done (or cannot be done), say so with your goal tool and a summary; until then you go on after each turn.`;

const RETRY_TEXT = (failure: BotFailure) =>
  `Your last turn stopped on an error (${failure.kind}): ${failure.message.slice(0, 400)}\nGo on from where you stopped; do not start over, and do not redo what is already done.`;

const isEnded = (status: RunStatus) => status !== "working" && status !== "starting" && status !== "waiting";

/**
 * How long to wait before a failed turn's retry: a limit's own reset time when the error names one (the
 * earliest account to free up), else a wait that doubles with each failure in a row.
 */
export function retryDelay(
  kind: FailureClass,
  message: string,
  attempts: number,
  now: number,
  baseMs = RETRY_BASE_MS,
): number {
  const backoff = Math.min(baseMs * 2 ** (attempts - 1), RETRY_MAX_MS);
  if (kind !== "limit") return backoff;
  const earliest = /earliest frees up:[^(]*\(([^)]+)\)/i.exec(message)?.[1];
  const named = earliest
    ? [Date.parse(earliest)]
    : [...message.matchAll(/free in ~\d+ min \(([^)]+)\)/g)].map((m) => Date.parse(m[1] as string));
  const resets = named.filter((at) => Number.isFinite(at) && at > now);
  if (resets.length > 0) return Math.min(...resets) - now + RETRY_MARGIN_MS;
  const asked = /the server asked to wait (\d+)s/i.exec(message)?.[1];
  if (asked) return Number(asked) * 1000 + RETRY_MARGIN_MS;
  // A limit with no time: at least five minutes, since asking again sooner only meets it again.
  return Math.max(backoff, 5 * 60_000);
}

export class AgentWaker {
  /** Wakes waiting for the agent's turn to end (or for a free turn), gathered per agent. */
  readonly #pending = new Map<string, Pending>();
  readonly #activity = new Map<string, Activity>();
  /** A message is on its way to the chat: the next status settles it. */
  readonly #delivering = new Set<string>();
  /** Agents in a turn (sent a wake, or the user wrote in its chat), until it ends. */
  readonly #running = new Set<string>();
  readonly #turns = new Map<string, Turn>();
  readonly #durations = new Map<string, number[]>();
  readonly #failures = new Map<string, BotFailure>();
  readonly #retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Goal steps in a row that did nothing. */
  readonly #idleSteps = new Map<string, number>();
  readonly #intervals = new Map<string, ReturnType<typeof setInterval>>();
  readonly #goalTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #slowed = new Map<string, number>();
  /** The agent asked to wait: no goal step before this time. */
  readonly #goalWait = new Map<string, number>();
  readonly #last = new Map<string, { at: string; trigger: WakeTrigger }>();
  /** The progress fingerprint at the last goal step, and how many steps since it last changed. */
  readonly #progress = new Map<string, { print: string; still: number }>();
  readonly #now: () => number;
  readonly #goalStepMs: number;
  readonly #maxTurns: number;
  readonly #retryBaseMs: number;

  constructor(private readonly deps: AgentWakerDeps) {
    this.#now = deps.now ?? Date.now;
    this.#goalStepMs = deps.goalStepMs ?? GOAL_STEP_MS;
    this.#maxTurns = deps.maxTurns ?? MAX_TURNS;
    this.#retryBaseMs = deps.retryBaseMs ?? RETRY_BASE_MS;
  }

  stop(): void {
    for (const timer of this.#intervals.values()) clearInterval(timer);
    for (const timer of this.#goalTimers.values()) clearTimeout(timer);
    for (const timer of this.#retryTimers.values()) clearTimeout(timer);
    this.#intervals.clear();
    this.#goalTimers.clear();
    this.#retryTimers.clear();
  }

  /** The agent is gone: its timers stop and what waited is dropped. */
  forget(id: string): void {
    for (const told of this.#pending.get(id)?.reached ?? []) told(false);
    clearInterval(this.#intervals.get(id));
    clearTimeout(this.#goalTimers.get(id));
    clearTimeout(this.#retryTimers.get(id));
    for (const map of [
      this.#pending,
      this.#activity,
      this.#slowed,
      this.#last,
      this.#goalWait,
      this.#turns,
      this.#durations,
      this.#failures,
      this.#retryTimers,
      this.#idleSteps,
      this.#intervals,
      this.#goalTimers,
      this.#progress,
    ])
      map.delete(id);
    this.#delivering.delete(id);
    if (this.#running.delete(id)) this.#next();
  }

  /**
   * The agent's periodic check: `check` is called every `minutes` (undefined: never); the first time after
   * `firstMs` when given (a pace kept across restarts), else after one interval.
   */
  every(id: string, minutes: number | undefined, check: () => void, firstMs?: number): void {
    clearInterval(this.#intervals.get(id));
    this.#intervals.delete(id);
    if (minutes === undefined || !this.deps.target(id)?.enabled) return;
    const repeat = () => this.#intervals.set(id, setInterval(check, minutes * 60_000));
    if (firstMs === undefined) {
      repeat();
      return;
    }
    // A timeout and an interval clear the same way, so `forget` and `stop` stop either.
    this.#intervals.set(
      id,
      setTimeout(() => {
        check();
        repeat();
      }, firstMs) as unknown as ReturnType<typeof setInterval>,
    );
  }

  /**
   * Whether a wake of the agent's own initiative would go out now: it is on and not paused, and nothing
   * holds its slow triggers (an offline board, an error being retried, its hours, a nearly spent plan
   * window). Asked before work that is only worth doing when the wake follows (a wake check's command).
   */
  async passes(id: string, trigger: WakeTrigger): Promise<boolean> {
    const target = this.deps.target(id);
    if (!target?.enabled || target.paused) return false;
    return (await this.#pass(id, trigger, target, false)) !== undefined;
  }

  /**
   * The gates of a slow trigger; the agent's chat when the wake may go on. A goal step that is held is
   * scheduled again for when the hold ends.
   */
  async #pass(
    id: string,
    trigger: WakeTrigger,
    target: WakeTarget,
    force: boolean,
  ): Promise<string | undefined> {
    const chatId = await this.deps.chatOf(id);
    if (!this.deps.slow.has(trigger)) return chatId;
    if (target.unreachable) {
      this.deps.changed();
      return undefined;
    }
    // Its own initiative waits out an error that is being retried: the retry goes on with the goal.
    if (!force && this.#retrying(id)) return undefined;
    const rest = force ? undefined : this.deps.restUntil?.(id);
    if (rest !== undefined) {
      if (trigger === "goal") this.scheduleGoal(id, rest - this.#now());
      this.deps.changed();
      return undefined;
    }
    const until = this.#slowUntil(chatId);
    if (until !== undefined) {
      this.#slowed.set(id, until);
      if (trigger === "goal") this.scheduleGoal(id, until - this.#now() + 60_000);
      this.deps.changed();
      return undefined;
    }
    this.#slowed.delete(id);
    return chatId;
  }

  /**
   * Gathers a wake and sends it once the agent is free. `force` reaches an agent that is off (asking it is
   * using it); a paused one gets it once unpaused. `reached` hears once whether it was handed to the agent's
   * chat (false: the agent went away first, or its chat refused it).
   */
  async wake(
    id: string,
    trigger: WakeTrigger,
    text: string,
    force = false,
    reached?: (reached: boolean) => void,
  ): Promise<void> {
    const target = this.deps.target(id);
    if (!target) {
      reached?.(false);
      return;
    }
    if (!force && (!target.enabled || target.paused)) return;
    if (!force && this.deps.admit && !this.deps.admit(id, trigger)) {
      this.deps.changed();
      return;
    }
    const chatId = await this.#pass(id, trigger, target, force);
    if (chatId === undefined) return;
    const line = `[${this.deps.title(trigger)}] ${text}`;
    const pending = this.#pending.get(id);
    if (pending) {
      pending.texts.push(line);
      pending.forced ||= force;
      if (reached) pending.reached.push(reached);
    } else
      this.#pending.set(id, {
        trigger,
        texts: [line],
        forced: force,
        since: this.#now(),
        reached: reached ? [reached] : [],
      });
    if (target.paused || this.#busy(id, chatId)) {
      this.deps.changed();
      return;
    }
    if (!(await this.flush(id))) this.deps.changed();
  }

  /**
   * Sends what waited as one message, when the agent is free; true when something went. An agent that is
   * off gets only what someone asked it directly; a paused one gets nothing until it is unpaused. What the
   * agent does on its own waits while an error is being retried and while `maxTurns` others work.
   */
  async flush(id: string): Promise<boolean> {
    const pending = this.#pending.get(id);
    const target = this.deps.target(id);
    if (!pending || !target) return false;
    if (target.paused || !(target.enabled || pending.forced)) return false;
    const chatId = await this.deps.chatOf(id);
    // Checked after the await, right before the turn is counted, so two flushes cannot both take the last one.
    if (!pending.forced && (this.#retrying(id) || this.#full(id))) return false;
    if (this.#busy(id, chatId)) return false;
    this.#pending.delete(id);
    clearTimeout(this.#goalTimers.get(id));
    const text = pending.texts.join("\n\n");
    this.#delivering.add(id);
    this.#running.add(id);
    this.#turns.set(id, { startedAt: this.#now(), trigger: pending.trigger, acted: false });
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
    // Handed over now, right before the turn starts: a waiting sender counts its answer from here.
    for (const told of pending.reached) told(true);
    try {
      await this.deps.chats.send({ chatId, text: body, controls: { approvals: "yolo" } });
    } catch (error) {
      for (const told of pending.reached) told(false);
      this.#delivering.delete(id);
      this.#running.delete(id);
      this.#turns.delete(id);
      this.#next();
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
    if (!isEnded(status)) {
      this.#delivering.delete(id);
      this.#running.add(id);
      // A turn the user started by writing in the agent's chat.
      if (!this.#turns.has(id)) this.#turns.set(id, { startedAt: this.#now(), acted: false });
      if (status === "waiting") this.#activity.set(id, "waiting");
      else if (this.#activity.get(id) !== "acting") this.#activity.set(id, "thinking");
      this.deps.changed();
      return;
    }
    this.#delivering.delete(id);
    this.#activity.delete(id);
    this.#running.delete(id);
    const turn = this.#turns.get(id);
    this.#turns.delete(id);
    if (turn) this.#keepDuration(id, this.#now() - turn.startedAt);
    const error = status === "failed" ? (turn?.error ?? "The agent failed.") : turn?.error;
    if (error !== undefined && status !== "cancelled" && status !== "interrupted") this.#failed(id, error);
    else if (status === "idle" || status === "done") {
      this.#succeeded(id);
      if (turn?.trigger === "goal" && !turn.acted)
        this.#idleSteps.set(id, (this.#idleSteps.get(id) ?? 0) + 1);
      else if (turn?.acted) this.#idleSteps.delete(id);
      this.resume(id);
    }
    // A stopped turn (cancelled, interrupted) does not go on by itself: the next wake starts one.
    this.#next();
    this.deps.changed();
  }

  /** What the agent does now: a tool call running is "acting"; its plan and its errors are kept for the turn. */
  chatEvent(id: string, event: RunEvent): void {
    const turn = this.#turns.get(id);
    if (event.kind === "todo" && turn) {
      const current = event.items.find((item) => item.status === "in_progress")?.text;
      turn.plan = {
        done: event.items.filter((item) => item.status === "done").length,
        total: event.items.length,
        ...(current ? { current } : {}),
      };
      this.deps.changed();
      return;
    }
    if (event.kind !== "tool_call" && event.kind !== "tool_result") return;
    if (turn && event.kind === "tool_call" && !event.agent) {
      turn.acted = true;
      delete turn.error;
      turn.doing = event.step ? `${event.name} · ${event.step}` : event.name;
    }
    if (!this.#activity.has(id)) return;
    this.#activity.set(id, event.kind === "tool_call" ? "acting" : "thinking");
    this.deps.changed();
  }

  /** A message in the agent's chat: its events, an error that may end the turn, an answer after an error. */
  chatMessage(id: string, message: ChatMessage): void {
    if (message.role === "event" && message.event) this.chatEvent(id, message.event);
    const turn = this.#turns.get(id);
    if (!turn) return;
    if (message.role === "error") turn.error = message.text;
    // The agent answered after the error (a failed compaction, a helper's error): the turn went on.
    else if (message.role === "assistant" && message.text.trim() !== "") delete turn.error;
  }

  /** Someone asked for it: the agent goes on now after a failed turn, even one it gave up on. */
  async retryNow(id: string): Promise<boolean> {
    const failure = this.#failures.get(id);
    if (!failure) return false;
    clearTimeout(this.#retryTimers.get(id));
    this.#retryTimers.delete(id);
    // A fresh start: failures count again from the first.
    this.#failures.delete(id);
    await this.wake(id, "retry", RETRY_TEXT(failure), true);
    return true;
  }

  /** The next goal step after `delayMs` (or after the agent's own wait), when a goal is in progress. */
  scheduleGoal(id: string, delayMs = this.#goalStepMs): void {
    clearTimeout(this.#goalTimers.get(id));
    const target = this.deps.target(id);
    if (!target?.enabled || target.paused || !target.goal) return;
    // Unreachable (an offline board): its next wake starts a turn, and the goal goes on after that.
    if (target.unreachable) return;
    // A failed turn is retried first; the goal goes on after that.
    if (this.#retrying(id)) return;
    const waitUntil = this.#goalWait.get(id);
    const idle = this.#idleSteps.get(id) ?? 0;
    // Steps in a row that did nothing (one alone may only have planned): 1, 2, 4… minutes apart, at most
    // IDLE_GOAL_MAX_MS.
    const idleDelay = idle < 2 ? 0 : Math.min(60_000 * 2 ** (idle - 2), IDLE_GOAL_MAX_MS);
    const delay = Math.max(delayMs, idleDelay, waitUntil === undefined ? 0 : waitUntil - this.#now());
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
    this.#idleSteps.delete(id);
    this.#progress.delete(id);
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

  // Failures.

  #failed(id: string, message: string): void {
    const kind = classifyFailure(message);
    const attempts = (this.#failures.get(id)?.attempts ?? 0) + 1;
    const now = this.#now();
    const at = new Date(now).toISOString();
    clearTimeout(this.#retryTimers.get(id));
    clearTimeout(this.#goalTimers.get(id));
    const gaveUp = !RETRIED.has(kind) || attempts > MAX_ATTEMPTS;
    logFailure({
      kind: "bot",
      id,
      class: kind,
      message,
      note: `attempt=${attempts}${gaveUp ? " gave-up" : ""}`,
    });
    if (gaveUp) {
      const failure: BotFailure = { kind, message, at, attempts, gaveUp: true };
      this.#failures.set(id, failure);
      this.#retryTimers.delete(id);
      this.deps.gaveUp?.(id, failure);
      return;
    }
    const delay = retryDelay(kind, message, attempts, now, this.#retryBaseMs);
    const failure: BotFailure = {
      kind,
      message,
      at,
      attempts,
      retryAt: new Date(now + delay).toISOString(),
      gaveUp: false,
    };
    this.#failures.set(id, failure);
    this.#retryTimers.set(
      id,
      setTimeout(() => {
        this.#retryTimers.delete(id);
        const target = this.deps.target(id);
        // Turned off or paused meanwhile: what someone asks next starts it again.
        if (!target?.enabled || target.paused) return;
        // Not forced: a retry still waits for a free turn.
        this.#failures.set(id, { ...failure, retryAt: new Date(this.#now()).toISOString() });
        void this.wake(id, "retry", RETRY_TEXT(failure));
      }, delay),
    );
  }

  #succeeded(id: string): void {
    if (!this.#failures.delete(id)) return;
    clearTimeout(this.#retryTimers.get(id));
    this.#retryTimers.delete(id);
  }

  /** A failed turn is being waited out (or the agent gave up): its own initiative holds. */
  #retrying(id: string): boolean {
    const failure = this.#failures.get(id);
    if (!failure) return false;
    if (failure.gaveUp) return true;
    return failure.retryAt !== undefined && Date.parse(failure.retryAt) > this.#now();
  }

  // The turn gate.

  /** `maxTurns` other agents work now: this one waits for a free turn. */
  #full(id: string): boolean {
    return !this.#running.has(id) && this.#running.size >= this.#maxTurns;
  }

  /** A turn ended: the agent that waited longest for one goes. */
  #next(): void {
    if (this.#running.size >= this.#maxTurns) return;
    const waiting = [...this.#pending.entries()]
      .filter(([id]) => !this.#running.has(id))
      .sort(([, a], [, b]) => a.since - b.since)
      .map(([id]) => id);
    void (async () => {
      for (const id of waiting) {
        if (this.#running.size >= this.#maxTurns) return;
        try {
          await this.flush(id);
        } catch (error) {
          console.error("A waiting wake could not be delivered:", error);
        }
      }
    })();
  }

  #keepDuration(id: string, ms: number): void {
    const kept = [...(this.#durations.get(id) ?? []), Math.max(0, Math.round(ms))];
    this.#durations.set(id, kept.slice(-DURATIONS_KEPT));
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

  /** The turn in progress. */
  turn(id: string): BotTurn | undefined {
    const turn = this.#turns.get(id);
    if (!turn || !this.#running.has(id)) return undefined;
    return {
      startedAt: new Date(turn.startedAt).toISOString(),
      ...(turn.trigger ? { trigger: turn.trigger } : {}),
      ...(turn.doing ? { doing: turn.doing } : {}),
      ...(turn.plan ? { plan: turn.plan } : {}),
    };
  }

  /** The median of its recent turns' lengths. */
  typicalTurnMs(id: string): number | undefined {
    const kept = [...(this.#durations.get(id) ?? [])].sort((a, b) => a - b);
    return kept.length === 0 ? undefined : kept[Math.floor(kept.length / 2)];
  }

  failure(id: string): BotFailure | undefined {
    return this.#failures.get(id);
  }

  /** Its place among the agents waiting for a free turn, from 1; undefined when it does not wait for one. */
  queuePosition(id: string): number | undefined {
    const own = this.#pending.get(id);
    if (!own || own.forced || this.#running.has(id) || this.#retrying(id)) return undefined;
    if (this.#running.size < this.#maxTurns) return undefined;
    const waiting = [...this.#pending.entries()].filter(
      ([other, p]) => !p.forced && !this.#running.has(other) && !this.#retrying(other),
    );
    return waiting.filter(([, p]) => p.since <= own.since).length;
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
