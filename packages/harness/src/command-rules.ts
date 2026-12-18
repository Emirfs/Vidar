/**
 * The owner's command rules and the decision for one `shell` call. The engine decides; a model never does:
 *
 * 1. a `deny` rule that matches refuses the call in every approval mode, YOLO included;
 * 2. an `ask` rule that matches makes it wait for the owner in every mode;
 * 3. `allow` rules let it run unasked when every part of the command matches one (or only reads);
 * 4. a risky command (`command-check.ts`) waits for the owner in every mode;
 * 5. a read-only command runs as a read: unasked in every mode, plan mode included;
 * 6. anything else is `unknown`, and the approval mode decides as before.
 *
 * Rules are the computer's, not a session's: the service hands their current list in with
 * `setCommandRules`, and each call reads it, so a change applies to the next call.
 */
import { resolve, sep } from "node:path";
import type { ShellPermission } from "@vidar/protocol";
import { classifyCommand, parseCommand, type ShellKind, type Word } from "./command-check.ts";
import type { HarnessTool, PreparedCall, ToolArgs } from "./tools.ts";

export type CommandEffect = "allow" | "ask" | "deny";

/** One rule as the owner wrote it in Settings. */
export interface CommandRule {
  /** Words of a command; `*` stands for any text. `git push *` also matches `git push` alone. */
  pattern: string;
  effect: CommandEffect;
  /** Only commands run in this folder or below it; everywhere when left out. */
  folder?: string;
}

/** What the engine decided for one command, as the `tool_result` event records it (`permission`). */
export type CommandDecision = ShellPermission & {
  verdict: "read" | "risky" | "unknown" | CommandEffect;
};

let source: () => readonly CommandRule[] = () => [];

/** The service's rules, read at every `shell` call. */
export function setCommandRules(rules: () => readonly CommandRule[]): void {
  source = rules;
}

/** Paths compare without case on Windows; a folder covers itself and what is below it. */
function within(cwd: string, folder: string): boolean {
  const norm = (path: string): string => {
    const full = resolve(path).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? full.toLowerCase() : full;
  };
  const inner = norm(cwd);
  const outer = norm(folder);
  return inner === outer || inner.startsWith(outer + sep) || (outer.endsWith(sep) && inner.startsWith(outer));
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Words of a pattern or command joined by single spaces, without case. */
const normal = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

/** The pattern as a regular expression over normalised text; a trailing ` *` also matches nothing. */
function patternSource(pattern: string): string {
  const text = normal(pattern);
  const tail = text.endsWith(" *");
  const body = (tail ? text.slice(0, -2) : text).split("*").map(escapeRegex).join(".*");
  return tail ? `${body}(?: .*)?` : body;
}

/** A whole simple command matches the pattern: what `allow` needs. */
function matchesWhole(pattern: string, words: readonly Word[]): boolean {
  const text = normal(words.map((w) => w.text).join(" "));
  return new RegExp(`^${patternSource(pattern)}$`).test(text);
}

/**
 * The pattern appears anywhere in the raw command, from a word's start to a word's end: what `deny` and
 * `ask` need, so quoting, a sequence or `cmd /c` around it does not hide it.
 */
function appears(pattern: string, command: string): boolean {
  const text = normal(command.replace(/[\r\n]+/g, " "));
  return new RegExp(`(?:^|[\\s;|&(\`'"])${patternSource(pattern)}(?=$|[\\s;|&)\`'"])`).test(text);
}

/**
 * The decision for `command` run in `cwd`. Pure apart from reading nothing: rules come in as an argument.
 * Deny before ask before allow; the owner's allow is the only thing that lets a risky command run unasked.
 */
export function decideCommand(
  command: string,
  shell: ShellKind,
  rules: readonly CommandRule[],
  cwd: string,
): CommandDecision {
  const here = rules.filter(
    (rule) => rule.pattern.trim() !== "" && (!rule.folder || within(cwd, rule.folder)),
  );
  for (const effect of ["deny", "ask"] as const) {
    const rule = here.find((candidate) => candidate.effect === effect && appears(candidate.pattern, command));
    if (rule)
      return {
        verdict: effect,
        reason: `${effect === "deny" ? "Your rule denies" : "Your rule asks about"} \`${rule.pattern}\`${rule.folder ? ` in ${rule.folder}` : ""}`,
        rule: rule.pattern,
      };
  }
  const classified = classifyCommand(command, shell);
  const allows = here.filter((rule) => rule.effect === "allow");
  if (allows.length > 0) {
    const parsed = parseCommand(command, shell);
    if (parsed.ok) {
      const used: string[] = [];
      const every = parsed.segments.every((words) => {
        const rule = allows.find((candidate) => matchesWhole(candidate.pattern, words));
        if (rule) {
          if (!used.includes(rule.pattern)) used.push(rule.pattern);
          return true;
        }
        // A part no rule names still passes when it only reads by itself (`git status; npm test`).
        return (
          classifyCommand(words.map((w) => quoteWord(w.text, shell)).join(" "), shell).verdict === "read"
        );
      });
      if (every && used.length > 0)
        return {
          verdict: "allow",
          reason: `Your rule allows ${used.map((p) => `\`${p}\``).join(", ")}`,
          rule: used[0] as string,
        };
    }
  }
  if (classified.verdict === "risky") return { verdict: "risky", reason: `Risky: ${classified.reason}` };
  if (classified.verdict === "read") return { verdict: "read", reason: "Read-only command" };
  return { verdict: "unknown", reason: classified.reason };
}

/** A word quoted back so that classifying one part alone sees the same word. */
function quoteWord(text: string, shell: ShellKind): string {
  if (/^[\w./:=@%+,-]+$/.test(text)) return text;
  return shell === "powershell" ? `'${text.replaceAll("'", "''")}'` : `'${text.replaceAll("'", "'\\''")}'`;
}

/** What the approval card adds under the command when a rule or a risk makes it ask. */
function askLine(decision: CommandDecision): string {
  return `Asks in every approval mode. ${decision.reason}.`;
}

/**
 * The shell tool with the decision applied to each call: a read runs as a `read`, an owner's allow runs
 * unasked, ask and risky wait in every mode, deny is refused before anything runs. Unknown keeps the call as
 * the tool prepared it (the approval mode decides). The decision goes with the call (`PreparedCall.permission`).
 * Should deciding fail, the call stays as prepared: it asks as it did before rules existed.
 */
export function withCommandRules(tool: HarnessTool, shell: ShellKind): HarnessTool {
  return {
    ...tool,
    async prepare(args: ToolArgs, context) {
      const prepared = await tool.prepare(args, context);
      const command = typeof args.command === "string" ? args.command : "";
      let decision: CommandDecision;
      try {
        decision = decideCommand(command, shell, source(), context.root);
      } catch {
        return prepared;
      }
      return applyDecision(prepared, decision);
    },
  };
}

/** The prepared call as the decision has it run. */
export function applyDecision(prepared: PreparedCall, decision: CommandDecision): PreparedCall {
  const permission: ShellPermission = {
    verdict: decision.verdict,
    reason: decision.reason.length > 480 ? `${decision.reason.slice(0, 479)}…` : decision.reason,
    ...(decision.rule === undefined ? {} : { rule: decision.rule.slice(0, 500) }),
  };
  switch (decision.verdict) {
    case "deny":
      return {
        ...prepared,
        permission,
        refusal: `${decision.reason}: the command did not run. Do it another way or ask the user.`,
      };
    case "ask":
    case "risky": {
      const { unasked: _unasked, ...rest } = prepared;
      return { ...rest, permission, alwaysAsk: true, summary: `${prepared.summary}\n\n${askLine(decision)}` };
    }
    case "allow":
      return { ...prepared, permission, unasked: true };
    case "read":
      return { ...prepared, permission, tier: "read" };
    default:
      return { ...prepared, permission };
  }
}
