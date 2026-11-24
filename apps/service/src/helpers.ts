/**
 * Helper agents of one run or chat as the conversation list shows them, followed from the events cockpit's
 * own engine already emits: a `task` tool call starts its helpers, the call's result ends them.
 */
import type { HelperView, RunEvent } from "@cockpit/protocol";

/** How long a finished helper stays listed, so the list can fade it out before it goes. */
export const HELPER_LINGER_MS = 90_000;

/**
 * The names the `task` tool gives its helpers (`packages/harness/src/subagents.ts`): trimmed, spaces made
 * dashes, made unique within the call with `-2`, `-3`… Helpers' events are tagged with these names.
 */
function helperNames(input: unknown): string[] {
  const tasks = (input as { tasks?: unknown } | null | undefined)?.tasks;
  if (!Array.isArray(tasks)) return [];
  const taken = new Set<string>();
  return tasks.flatMap((task: unknown) => {
    const raw = (task as { name?: unknown } | null | undefined)?.name;
    if (typeof raw !== "string") return [];
    const base = raw.trim().replace(/\s+/g, "-") || "helper";
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    taken.add(name);
    return [name];
  });
}

/**
 * The `task` tool reports a helper that threw or ran out of calls as its answer, under `## <name>`, and still
 * returns ok; these are the harness's own words for that (`subagents.ts`, `engine.ts`).
 */
const FAILED_ANSWER = /^(?:The helper failed:|The helper stopped without an answer)/;

function failedIn(output: string, name: string): boolean {
  const header = `\n## ${name}\n`;
  const text = `\n${output}`;
  const at = text.indexOf(header);
  // Not found (the output was cut short): the helper counts as done.
  return at >= 0 && FAILED_ANSWER.test(text.slice(at + header.length));
}

export class HelperTracker {
  #helpers: HelperView[] = [];
  /** Helpers of each `task` call still waiting for its result, by call id. */
  readonly #calls = new Map<string, HelperView[]>();
  #prune?: ReturnType<typeof setTimeout>;

  constructor(
    /** Called when finished helpers dropped off the list by themselves. */
    private readonly changed: () => void,
    private readonly lingerMs = HELPER_LINGER_MS,
  ) {}

  /** Follows one event of the conversation at `at`; true when the list changed. */
  event(event: RunEvent, at: string): boolean {
    if (event.kind === "tool_call" && event.name === "task") {
      const started = helperNames(event.input).map(
        (name): HelperView => ({ name, status: "working", startedAt: at }),
      );
      if (started.length === 0) return false;
      this.#calls.set(event.callId, started);
      this.#helpers.push(...started);
      return true;
    }
    if (event.kind === "tool_result") {
      const ended = this.#calls.get(event.callId);
      if (ended === undefined) return false;
      this.#calls.delete(event.callId);
      for (const helper of ended) {
        helper.status = event.ok && !failedIn(event.output, helper.name) ? "done" : "failed";
        helper.endedAt = at;
      }
      this.#schedule();
      return true;
    }
    return false;
  }

  /** The turn ended at rest: helpers still working never got their result, so they failed. */
  endTurn(at: string): boolean {
    let changed = false;
    for (const helpers of this.#calls.values()) {
      for (const helper of helpers) {
        helper.status = "failed";
        helper.endedAt = at;
        changed = true;
      }
    }
    this.#calls.clear();
    if (changed) this.#schedule();
    return changed;
  }

  /** Forgets every helper (the turn was stopped or the agent went); true when there were any. */
  clear(): boolean {
    clearTimeout(this.#prune);
    this.#prune = undefined;
    this.#calls.clear();
    const had = this.#helpers.length > 0;
    this.#helpers = [];
    return had;
  }

  list(): HelperView[] {
    return this.#helpers.map((helper) => ({ ...helper }));
  }

  /** Whether an error is a working helper's own (the harness puts `<name>: ` in front of those). */
  owns(message: string): boolean {
    return this.#helpers.some(
      (helper) => helper.status === "working" && message.startsWith(`${helper.name}: `),
    );
  }

  /** Arms one timer for the finished helper that is due to go first. */
  #schedule(): void {
    if (this.#prune !== undefined) return;
    const ends = this.#helpers.flatMap((helper) =>
      helper.endedAt === undefined ? [] : [Date.parse(helper.endedAt)],
    );
    if (ends.length === 0) return;
    const wait = Math.max(0, Math.min(...ends) + this.lingerMs - Date.now());
    this.#prune = setTimeout(() => {
      this.#prune = undefined;
      const now = Date.now();
      const before = this.#helpers.length;
      this.#helpers = this.#helpers.filter(
        (helper) => helper.endedAt === undefined || now - Date.parse(helper.endedAt) < this.lingerMs,
      );
      this.#schedule();
      if (this.#helpers.length !== before) this.changed();
    }, wait);
    this.#prune.unref?.();
  }
}
