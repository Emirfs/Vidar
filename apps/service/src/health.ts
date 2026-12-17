/**
 * Health: what is broken right now, for the strip on Home, so the owner does not find it in `service.log`
 * a day later. Three sources:
 *
 * - schedules whose last fire failed (or turned the schedule off), or whose last fires were all held;
 * - accounts whose login expired, whose calls a provider refuses (an outdated client version, a 403), or
 *   whose plan is spent for longer than a short wait;
 * - the newest failed turns and model calls of the last day that need the owner (sign-ins, engines that
 *   would not start, failures nobody recognised), kept in memory as `logFailure` writes them, one per message;
 * - uncommitted changes in the service's checkout that an update set aside (`SET_ASIDE` stashes), read at
 *   start, until the stash is popped or dropped.
 *
 * An item goes when its cause clears: the schedule's next fire works, the account's next call goes through,
 * the failure is a day old. The owner may dismiss one; the dismissal holds until that cause clears, so the
 * same problem coming back later shows again.
 */
import type { Account, AssistantMessage } from "@vidar/llm";
import { classifyFailure, type FailureClass, type HealthItem, type HealthRef } from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import { type FailureLog, redact, timestamp } from "./log.ts";
import { TURNED_OFF } from "./scheduler.ts";
import type { SetAside } from "./self-update.ts";

/** Failures the list keeps in memory, newest first. */
const KEPT_FAILURES = 20;
/** Failures the list shows at most. */
const SHOWN_FAILURES = 5;
/** How long a failure stays in the list. */
const FAILURE_WINDOW_MS = 24 * 3_600_000;
/** A schedule whose last this-many fires were all held is worth a look. */
const HELD_IN_A_ROW = 3;
/** A limit shorter than this is a burst that clears by itself; a longer one is a spent plan. */
const LONG_LIMIT_MS = 3_600_000;

/**
 * Failures only the owner can fix: a sign-in, an engine that would not start, an error nobody recognised.
 * Limits, timeouts and provider trouble clear by themselves or are retried (`TRANSIENT_FAILURES`), and an
 * agent's own failure belongs to its conversation.
 */
const OWNER_FAILURES: Record<FailureClass, boolean> = {
  auth: true,
  limit: false,
  timeout: false,
  provider: false,
  runtime: true,
  agent: false,
  other: true,
};

/**
 * A provider refusing this client's version (Anthropic's `claude_code_version_too_old`): nothing clears it
 * but an update, so the account shows until a call goes through again.
 */
const VERSION_REFUSAL =
  /version.?too.?old|client version|unsupported (?:client|version)|upgrade (?:your )?(?:client|claude code)/i;

interface RecentFailure {
  message: string;
  at: string;
  count: number;
  failureClass: FailureClass;
  title: string;
  ref?: HealthRef;
}

/** An account's last call that a provider refused for a reason of the account's. */
interface Refusal {
  message: string;
  at: string;
}

export interface HealthDeps {
  db: ServiceDatabase;
  /** Every account as the model layer has it now. */
  accounts(): readonly Account[];
  /** Something in the list changed. */
  changed(): void;
  now?: () => number;
}

export class Health {
  readonly #failures: RecentFailure[] = [];
  readonly #refusals = new Map<string, Refusal>();
  #setAside: readonly SetAside[] = [];
  readonly #dismissed = new Set<string>();
  /** When an item without a time of its own (an expired login, a spent plan) was first seen. */
  readonly #since = new Map<string, string>();
  readonly #now: () => number;

  constructor(private readonly deps: HealthDeps) {
    this.#now = deps.now ?? Date.now;
  }

  /** A failure `logFailure` wrote; kept when it needs the owner. */
  failed(failure: FailureLog): void {
    if (!OWNER_FAILURES[failure.class]) return;
    const message = redact(failure.message);
    const index = this.#failures.findIndex((f) => f.message === message);
    const count = index < 0 ? 1 : (this.#failures[index]?.count ?? 0) + 1;
    if (index >= 0) this.#failures.splice(index, 1);
    this.#failures.unshift({
      message,
      at: new Date(this.#now()).toISOString(),
      count,
      failureClass: failure.class,
      ...this.#subject(failure),
    });
    this.#failures.length = Math.min(this.#failures.length, KEPT_FAILURES);
    this.deps.changed();
  }

  /** A metered call ended on `account`: a refusal of the account's is kept, a call that went through clears it. */
  callEnded(account: Account, message: AssistantMessage): void {
    if (message.stopReason === "aborted") return;
    if (message.stopReason !== "error") {
      if (this.#refusals.delete(account.id)) this.deps.changed();
      return;
    }
    const text = message.errorMessage ?? "";
    if (classifyFailure(text) !== "auth" && !VERSION_REFUSAL.test(text)) return;
    this.#refusals.set(account.id, { message: redact(text), at: new Date(this.#now()).toISOString() });
    this.deps.changed();
  }

  /** The stashes updates made in the service's checkout, as `setAsideStashes` read them. */
  setAside(stashes: readonly SetAside[]): void {
    this.#setAside = stashes;
    this.deps.changed();
  }

  /** Hides an item until its cause clears. */
  dismiss(itemId: string): void {
    this.#dismissed.add(itemId);
    this.deps.changed();
  }

  /** What is broken now, errors first, newest first, without the dismissed ones. */
  items(): HealthItem[] {
    const now = this.#now();
    const all = [
      ...this.#scheduleItems(),
      ...this.#accountItems(now),
      ...this.#failureItems(now),
      ...this.#setAsideItems(),
    ];
    // A cause that cleared forgets its dismissal and its first sighting.
    const current = new Set(all.map((item) => item.id));
    for (const id of this.#dismissed) if (!current.has(id)) this.#dismissed.delete(id);
    for (const id of this.#since.keys()) if (!current.has(id)) this.#since.delete(id);
    let failures = 0;
    return all
      .filter((item) => !this.#dismissed.has(item.id))
      .sort((a, b) =>
        a.severity === b.severity ? b.at.localeCompare(a.at) : a.severity === "error" ? -1 : 1,
      )
      .filter((item) => item.kind !== "failure" || ++failures <= SHOWN_FAILURES);
  }

  #scheduleItems(): HealthItem[] {
    const items: HealthItem[] = [];
    for (const { schedule } of this.deps.db.listSchedules()) {
      const fires = this.deps.db.listScheduleFires(schedule.id, HELD_IN_A_ROW);
      const last = fires[0];
      if (!last) continue;
      const base = {
        kind: "schedule",
        title: schedule.name,
        at: last.at,
        ref: { kind: "schedule", id: schedule.id },
      } as const;
      if (last.status === "failed") {
        const off = !schedule.enabled && last.detail?.startsWith(TURNED_OFF);
        items.push({
          ...base,
          id: `schedule:${schedule.id}:${off ? "off" : "failed"}`,
          severity: "error",
          detail: last.detail ?? "Its last fire failed.",
        });
      } else if (fires.length === HELD_IN_A_ROW && fires.every((f) => f.status === "held")) {
        items.push({
          ...base,
          id: `schedule:${schedule.id}:held`,
          severity: "warning",
          detail: last.detail ?? "Its last fires were held.",
        });
      }
    }
    return items;
  }

  #accountItems(now: number): HealthItem[] {
    const items: HealthItem[] = [];
    for (const account of this.deps.accounts()) {
      const ref: HealthRef = { kind: "account", id: account.id };
      const refusal = this.#refusals.get(account.id);
      if (account.needsLogin) {
        const id = `account:${account.id}:login`;
        items.push({
          id,
          kind: "account",
          severity: "error",
          title: account.label,
          detail: refusal?.message ?? "Its login no longer works; sign in again.",
          at: refusal?.at ?? this.#seen(id, now),
          ref,
        });
      } else if (refusal) {
        items.push({
          id: `account:${account.id}:refused`,
          kind: "account",
          severity: "error",
          title: account.label,
          detail: refusal.message,
          at: refusal.at,
          ref,
        });
      }
      const until = account.limitedUntil === undefined ? Number.NaN : Date.parse(account.limitedUntil);
      if (until - now > LONG_LIMIT_MS) {
        const id = `account:${account.id}:limit`;
        items.push({
          id,
          kind: "account",
          severity: "warning",
          title: account.label,
          detail: `Its plan is used up; calls skip it until ${timestamp(new Date(until)).slice(0, 16).replace("T", " ")}.`,
          at: this.#seen(id, now),
          ref,
        });
      }
    }
    return items;
  }

  /** Work kept out of an update's way: nothing is lost, but nothing runs it until it is brought back. */
  #setAsideItems(): HealthItem[] {
    return this.#setAside.map((stash) => ({
      id: `set-aside:${Bun.hash(`${stash.message}|${stash.at}`).toString(36)}`,
      kind: "failure",
      severity: "warning",
      title: "Vidar's code",
      detail: `${stash.message}: uncommitted changes under apps/ or packages/ (a bot's or yours) are kept as ${stash.stash} in the service's checkout. git stash pop brings them back; git stash drop lets them go.`,
      at: stash.at,
    }));
  }

  #failureItems(now: number): HealthItem[] {
    return this.#failures
      .filter((failure) => now - Date.parse(failure.at) < FAILURE_WINDOW_MS)
      .map((failure) => ({
        id: `failure:${Bun.hash(failure.message).toString(36)}`,
        kind: "failure",
        severity: failure.failureClass === "other" ? "warning" : "error",
        title: failure.title,
        detail: failure.count > 1 ? `${failure.message} (${failure.count} times)` : failure.message,
        at: failure.at,
        ...(failure.ref === undefined ? {} : { ref: failure.ref }),
      }));
  }

  /** The conversation a failure belongs to, by its title, when there is one. */
  #subject(failure: FailureLog): { title: string; ref?: HealthRef } {
    const { db } = this.deps;
    const fallback = { title: failure.model ?? failure.engine ?? "A model call" };
    if (failure.kind === "bot") {
      const row = db.listBots().find((b) => b.bot.id === failure.id);
      if (!row) return fallback;
      return { title: row.bot.name, ...(row.chatId ? { ref: { kind: "chat", id: row.chatId } } : {}) };
    }
    // A model call's id is its session: a run's or a chat's id, or a distillation of one.
    const id = /^distill:(?:chat|run):(.+)$/.exec(failure.id)?.[1] ?? failure.id;
    const run = failure.kind === "chat" ? undefined : db.getRun(id);
    if (run) return { title: run.title, ref: { kind: "run", id } };
    const chat = failure.kind === "run" ? undefined : db.getChat(id);
    if (chat) return { title: chat.title, ref: { kind: "chat", id } };
    return fallback;
  }

  #seen(id: string, now: number): string {
    let at = this.#since.get(id);
    if (at === undefined) {
      at = new Date(now).toISOString();
      this.#since.set(id, at);
    }
    return at;
  }
}
