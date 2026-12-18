/**
 * The owner's command rules for Vidar's agent (`@vidar/harness` `command-rules.ts`): allow, ask or deny a
 * shell command, everywhere or in one folder. Kept as a `ui_state` value and handed to the harness once;
 * every `shell` call reads the current list, so a change applies to the next call without a restart.
 * Only the owner changes them, from Settings; an agent never does (`vidar-control.ts`).
 */
import { setCommandRules } from "@vidar/harness";
import { COMMAND_RULES_MAX, CommandRule } from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";

const KEY = "command_rules";

export class CommandRules {
  readonly #db: ServiceDatabase;
  #current: CommandRule[];

  constructor(db: ServiceDatabase) {
    this.#db = db;
    // Each stored rule on its own: one that no longer parses is dropped, the others (a deny among them) stay.
    const stored = db.getUiValue(KEY);
    this.#current = (Array.isArray(stored) ? stored : [])
      .flatMap((rule) => {
        const parsed = CommandRule.safeParse(rule);
        return parsed.success ? [parsed.data] : [];
      })
      .slice(0, COMMAND_RULES_MAX);
    setCommandRules(() => this.#current);
  }

  get(): CommandRule[] {
    return this.#current.map((rule) => ({ ...rule }));
  }

  /** Replaces the list; a rule repeated with the same effect, pattern and folder is kept once. */
  set(rules: readonly CommandRule[]): void {
    const seen = new Set<string>();
    this.#current = rules.flatMap((rule) => {
      const kept: CommandRule = {
        pattern: rule.pattern.trim(),
        effect: rule.effect,
        ...(rule.folder?.trim() ? { folder: rule.folder.trim() } : {}),
      };
      const key = `${kept.effect}\u0000${kept.pattern}\u0000${kept.folder ?? ""}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [kept];
    });
    this.#db.setUiValue(KEY, this.#current);
  }

  /** The service stops: agents started after it (another service in the same process, a test) get no rules. */
  close(): void {
    setCommandRules(() => []);
  }
}
