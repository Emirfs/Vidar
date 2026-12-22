/**
 * Gates (ADR 0041): checks in the loop that a turn of Vidar's agent has to pass, where rules in the prompt
 * were only advice. This file holds the settings and the research trail (read before the first change);
 * the plan's checks and proof live in `todo.ts`, the completion review in `review.ts`.
 */
import { dirname, parse } from "node:path";
import { absolutePath } from "./paths.ts";

export interface GateSettings {
  /** Every plan step says how it will be checked (`check`). */
  checks: boolean;
  /** A file change waits for a read of the file, its folder or a parent folder. */
  readFirst: boolean;
  /** `done` needs proof, and a picture at the width for desktop and phone steps. */
  proof: boolean;
  /** Before the turn ends, a model compares the plan with the owner's messages. */
  review: boolean;
}

/**
 * What a session runs with until the owner turns a gate on. The plan is the agent's own list, as omp's todo
 * is: no step is refused for lacking a check or proof, and no second model call reviews it (ADR 0041,
 * amended). Reading before a change stays on.
 */
export const DEFAULT_GATES: GateSettings = { checks: false, readFirst: true, proof: false, review: false };

/** All gates off: a consultation answers one question from another computer and plans nothing. */
export const NO_GATES: GateSettings = { checks: false, readFirst: false, proof: false, review: false };

/** The surfaces a plan step names; free words are allowed too. */
export const SURFACES = ["desktop", "phone", "service", "bot", "device", "text", "docs"] as const;

/** A desktop step is pictured at this width or wider, a phone step at this width or narrower. */
export const DESKTOP_MIN_WIDTH = 1024;
export const PHONE_MAX_WIDTH = 480;

/** Tools whose `path` (the project root when left out) counts as research. */
const RESEARCH_TOOLS: Record<string, true> = {
  read: true,
  grep: true,
  glob: true,
  ast_grep: true,
  lsp: true,
};

/** File changes and the paths they touch. */
export function changeTargets(tool: string, args: Record<string, unknown>): string[] {
  const path = (key: string): string[] =>
    typeof args[key] === "string" && (args[key] as string).trim() !== "" ? [args[key] as string] : [];
  switch (tool) {
    case "edit":
    case "write":
    case "delete":
      return path("path");
    case "move":
      return [...path("from"), ...path("to")];
    default:
      return [];
  }
}

/** Windows paths compare without case; trailing separators never count. */
function key(path: string): string {
  const trimmed = path.length > parse(path).root.length ? path.replace(/[\\/]+$/, "") : path;
  return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
}

/**
 * What the session has read while it is still in its context: a file change is refused until the turn read
 * near it (ADR 0041 §2). Helpers' reads count for the main agent, which started them to research. Files the
 * agent changed count as read, so a file it just wrote can be edited again. Forgotten with the context
 * (compaction, rewind, clear), as the re-read guard is.
 */
export class ResearchTrail {
  readonly #read = new Set<string>();

  /** A tool finished; `ok`: it succeeded. Research tools and file changes record their paths. */
  record(tool: string, args: Record<string, unknown>, root: string, ok: boolean): void {
    if (!ok) return;
    if (Object.hasOwn(RESEARCH_TOOLS, tool)) {
      const path = typeof args.path === "string" && args.path.trim() !== "" ? args.path : ".";
      this.#read.add(key(absolutePath(root, path)));
      return;
    }
    for (const target of changeTargets(tool, args)) this.#read.add(key(absolutePath(root, target)));
  }

  /**
   * Undefined when a change of `target` may go ahead: the file itself, its folder or a parent folder up to
   * the working directory was read. Otherwise the refusal the model gets.
   */
  refusal(target: string, root: string): string | undefined {
    const absolute = absolutePath(root, target);
    const stop = key(root);
    for (let at = absolute; ; at = dirname(at)) {
      if (this.#read.has(key(at))) return undefined;
      if (key(at) === stop || dirname(at) === at) break;
    }
    return `Read before you change ${target}: read the file (or grep or glob its folder, ${dirname(absolute)}) in this conversation first, so the change fits the code around it. This is the read-first gate.`;
  }

  reset(): void {
    this.#read.clear();
  }
}
