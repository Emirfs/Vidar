/**
 * The tester bot's side of the service (ADR 0042): its settings, its test Vidar, the look-only page of this
 * Vidar, and the rounds it ran today, which its working hours and daily cap hold back.
 */
import { DEFAULT_TESTER_SETTINGS, type TesterSettings, type TesterView } from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import { TesterEnv, type TesterEnvDeps } from "./tester-env.ts";

const SETTINGS_KEY = "tester";
const ROUNDS_KEY = "tester_rounds";

/** Today as the owner's computer sees it, for the daily cap. */
const today = (now: Date): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

export interface TesterDeps {
  db: ServiceDatabase;
  /** The tester's folder under Vidar's data. */
  folder: string;
  changed: () => void;
  /** The look-only page of this Vidar, when its web app is built. */
  lookUrl: () => string | undefined;
  env?: Partial<Omit<TesterEnvDeps, "folder" | "settings" | "changed">>;
  now?: () => Date;
}

export class Tester {
  readonly env: TesterEnv;
  readonly #db: ServiceDatabase;
  readonly #deps: TesterDeps;
  #settings: TesterSettings;

  constructor(deps: TesterDeps) {
    this.#deps = deps;
    this.#db = deps.db;
    const stored = deps.db.getUiValue(SETTINGS_KEY) as Partial<TesterSettings> | undefined;
    this.#settings = { ...DEFAULT_TESTER_SETTINGS, ...(stored ?? {}) };
    this.env = new TesterEnv({
      folder: deps.folder,
      settings: () => this.#settings,
      changed: deps.changed,
      ...deps.env,
    });
  }

  settings(): TesterSettings {
    return { ...this.#settings };
  }

  setSettings(next: TesterSettings): void {
    this.#settings = { ...next, repo: next.repo.trim() };
    this.#db.setUiValue(SETTINGS_KEY, this.#settings);
    this.#deps.changed();
  }

  #now(): Date {
    return this.#deps.now?.() ?? new Date();
  }

  /** When the last round started (ms), across restarts. */
  lastRoundAt(): number | undefined {
    const stored = this.#db.getUiValue(ROUNDS_KEY) as { at?: string } | undefined;
    const at = stored?.at ? Date.parse(stored.at) : Number.NaN;
    return Number.isNaN(at) ? undefined : at;
  }

  /** Rounds run today. */
  roundsToday(): number {
    const stored = this.#db.getUiValue(ROUNDS_KEY) as { day?: string; count?: number } | undefined;
    return stored?.day === today(this.#now()) ? (stored.count ?? 0) : 0;
  }

  /**
   * Whether a round may start now, and counts it when it may. A check (`scheduled`) runs only in working hours
   * and under the daily cap; a merge or a message from the owner always does, and counts too.
   */
  takeRound(scheduled: boolean): { ok: true } | { ok: false; why: string } {
    const now = this.#now();
    const { fromHour, toHour, dailyRounds } = this.#settings;
    const count = this.roundsToday();
    if (scheduled) {
      const hour = now.getHours();
      if (hour < fromHour || hour >= toHour)
        return { ok: false, why: `outside working hours (${fromHour}:00–${toHour}:00)` };
      if (count >= dailyRounds)
        return { ok: false, why: `the daily cap of ${dailyRounds} rounds is reached` };
    }
    this.#db.setUiValue(ROUNDS_KEY, { day: today(now), count: count + 1, at: now.toISOString() });
    this.#deps.changed();
    return { ok: true };
  }

  /** Why a check would not start a round now, without counting one. */
  waiting(): "hours" | "cap" | undefined {
    const { fromHour, toHour, dailyRounds } = this.#settings;
    const hour = this.#now().getHours();
    if (hour < fromHour || hour >= toHour) return "hours";
    if (this.roundsToday() >= dailyRounds) return "cap";
    return undefined;
  }

  view(): TesterView {
    const lookUrl = this.#deps.lookUrl();
    const waiting = this.waiting();
    return {
      settings: this.settings(),
      env: this.env.view(),
      ...(lookUrl ? { lookUrl } : {}),
      roundsToday: this.roundsToday(),
      ...(waiting ? { waiting } : {}),
    };
  }
}
