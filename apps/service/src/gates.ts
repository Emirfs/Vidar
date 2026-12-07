/**
 * The owner's gate settings for Vidar's agent (ADR 0041, `@vidar/harness` `gates.ts`): every gate on until
 * the owner turns one off. Kept as a `ui_state` value; every chat and run reads them at each check, so a
 * change applies at once without a restart.
 */
import { DEFAULT_GATES, type GateSettings } from "@vidar/harness";
import type { ServiceDatabase } from "./db.ts";

const KEY = "gates";
const NAMES = ["checks", "readFirst", "proof", "review"] as const satisfies readonly (keyof GateSettings)[];

export class Gates {
  readonly #db: ServiceDatabase;
  #current: GateSettings;

  constructor(db: ServiceDatabase) {
    this.#db = db;
    const stored = db.getUiValue(KEY) as Partial<GateSettings> | undefined;
    this.#current = { ...DEFAULT_GATES };
    for (const name of NAMES) if (typeof stored?.[name] === "boolean") this.#current[name] = stored[name];
  }

  get(): GateSettings {
    return { ...this.#current };
  }

  set(next: GateSettings): void {
    this.#current = {
      checks: next.checks,
      readFirst: next.readFirst,
      proof: next.proof,
      review: next.review,
    };
    this.#db.setUiValue(KEY, this.#current);
  }
}
