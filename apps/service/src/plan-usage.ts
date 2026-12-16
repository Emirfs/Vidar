/**
 * Keeps the subscriptions' plan windows current without waiting for a model call: every five minutes, just
 * after a known window resets, and when a client asks (`quota_refresh`), each Claude login's windows are
 * read from its provider's usage endpoint (`packages/llm/src/usage.ts`) and stored as the account's quota.
 * Use made outside Vidar (Claude Code, the Claude app) shows within minutes. ChatGPT logins have no endpoint
 * Vidar can read.
 */
import { type Llm, UsageHttpError } from "@vidar/llm";

/** How often every login is read. */
export const POLL_EVERY_MS = 5 * 60_000;
/** A reset is read this long after it passes, so the provider has started the new window. */
const AFTER_RESET_MS = 30_000;
/** An asked-for read of an account read this recently answers with what is stored. */
const ASKED_MIN_GAP_MS = 30_000;
/** How long a login whose endpoint refused it (a token it does not take, a missing plan) is left alone. */
const REFUSED_PAUSE_MS = 6 * 60 * 60_000;
/** How long an endpoint that asked to slow down is left alone when it did not say. */
const SLOW_DOWN_PAUSE_MS = 15 * 60_000;

interface AccountState {
  /** When the last read finished, either way. */
  readAt: number;
  /** No read before this, but an asked-for one. */
  pausedUntil: number;
  /** The last failure written to the log, so a lasting one is written once. */
  failure?: string;
}

export class PlanUsagePoller {
  private readonly states = new Map<string, AccountState>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reading: Promise<void> | undefined;
  private readonly abort = new AbortController();

  constructor(
    private readonly llm: Llm,
    /** Called after readings were stored, so clients get the new state. */
    private readonly onChange: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    if (!this.llm.refreshQuota) return;
    this.schedule(0);
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.abort.abort();
  }

  /** Reads `accountId`, or every login, now; resolves once stored. Accounts read moments ago are skipped. */
  async refresh(accountId?: string): Promise<void> {
    await this.reading;
    await this.read(this.logins(accountId), true);
  }

  /** The subscription logins with a usage endpoint the service can read. */
  private logins(only?: string): string[] {
    return this.llm
      .accounts()
      .filter((a) => a.kind === "oauth" && !a.needsLogin && (only === undefined || a.id === only))
      .map((a) => a.id);
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.reading = this.read(this.logins(), false).finally(() => {
        this.reading = undefined;
        if (!this.abort.signal.aborted) this.schedule(this.nextDelay());
      });
    }, delay);
  }

  /** The next poll: in five minutes, or just after the soonest known reset if that comes first. */
  private nextDelay(): number {
    const now = this.now();
    let next = now + POLL_EVERY_MS;
    for (const account of this.llm.accounts()) {
      if (account.kind !== "oauth" || !account.quota) continue;
      for (const window of [...account.quota.windows, ...(account.quota.modelWindows ?? [])]) {
        const reset = window.resetAt === undefined ? Number.NaN : Date.parse(window.resetAt) + AFTER_RESET_MS;
        if (reset > now && reset < next) next = reset;
      }
    }
    return next - now;
  }

  private async read(ids: readonly string[], asked: boolean): Promise<void> {
    const refresh = this.llm.refreshQuota;
    if (!refresh || ids.length === 0) return;
    const now = this.now();
    const due = ids.filter((id) => {
      const state = this.states.get(id);
      if (!state) return true;
      return asked ? now - state.readAt >= ASKED_MIN_GAP_MS : now >= state.pausedUntil;
    });
    const results = await Promise.all(
      due.map(async (id) => {
        const state: AccountState = this.states.get(id) ?? { readAt: 0, pausedUntil: 0 };
        this.states.set(id, state);
        try {
          const quota = await refresh.call(this.llm, id, this.abort.signal);
          state.failure = undefined;
          state.pausedUntil = 0;
          return quota !== undefined;
        } catch (error) {
          if (this.abort.signal.aborted) return false;
          const text = error instanceof Error ? error.message : String(error);
          if (error instanceof UsageHttpError && error.status === 429)
            state.pausedUntil = this.now() + (error.retryAfterMs ?? SLOW_DOWN_PAUSE_MS);
          else if (error instanceof UsageHttpError && error.status >= 400 && error.status < 500)
            state.pausedUntil = this.now() + REFUSED_PAUSE_MS;
          if (state.failure !== text) {
            state.failure = text;
            const label = this.llm.accounts().find((a) => a.id === id)?.label ?? id;
            console.warn(`Reading the plan usage of "${label}" failed: ${text}`);
          }
          return false;
        } finally {
          state.readAt = this.now();
        }
      }),
    );
    if (results.some(Boolean)) this.onChange();
  }
}
