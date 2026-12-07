/**
 * The owner's plan reminder settings for Vidar's agent (`@vidar/harness` `plan-reminders.ts`, adapted from
 * omp): on, at most 3 reminders and a forced first plan until changed. Kept as a `ui_state` value; every
 * chat and run reads them at each turn, so a change applies to the next turn without a restart.
 */
import { DEFAULT_PLAN_REMINDERS, PLAN_REMINDERS_MAX, type PlanReminderSettings } from "@vidar/harness";
import type { ServiceDatabase } from "./db.ts";

const KEY = "plan_reminders";

export class PlanReminders {
  readonly #db: ServiceDatabase;
  #current: PlanReminderSettings;

  constructor(db: ServiceDatabase) {
    this.#db = db;
    const stored = db.getUiValue(KEY) as Partial<PlanReminderSettings> | undefined;
    this.#current = {
      enabled: typeof stored?.enabled === "boolean" ? stored.enabled : DEFAULT_PLAN_REMINDERS.enabled,
      max:
        typeof stored?.max === "number" && stored.max >= 1 && stored.max <= PLAN_REMINDERS_MAX
          ? Math.floor(stored.max)
          : DEFAULT_PLAN_REMINDERS.max,
      firstPlan: typeof stored?.firstPlan === "boolean" ? stored.firstPlan : DEFAULT_PLAN_REMINDERS.firstPlan,
    };
  }

  get(): PlanReminderSettings {
    return { ...this.#current };
  }

  set(next: PlanReminderSettings): void {
    this.#current = { enabled: next.enabled, max: next.max, firstPlan: next.firstPlan };
    this.#db.setUiValue(KEY, this.#current);
  }
}
