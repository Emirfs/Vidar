/**
 * Runs a wake check (`WakeCheck` in the protocol): the command a bot's periodic check or a schedule's fire
 * runs first, so no model is called only to find that nothing is new. The command runs the way the agent's
 * `shell` tool runs one; what it prints decides.
 */
import { runShell } from "@vidar/harness";
import type { WakeCheck } from "@vidar/protocol";

/** How long a check command may take. */
export const CHECK_TIMEOUT_MS = 120_000;
/** How much of its output a check hands to the model. */
export const CHECK_OUTPUT_CHARS = 16_000;

export interface CheckResult {
  /** Nothing new: nothing starts. Never true for a command that failed. */
  quiet: boolean;
  /** The command ended with a non-zero exit, or did not end in time. */
  failed: boolean;
  /** What the command printed, trimmed and cut to `CHECK_OUTPUT_CHARS`; a failure says how it failed first. */
  text: string;
}

export type RunCheck = (check: WakeCheck, cwd: string) => Promise<CheckResult>;

/** Why a check cannot be saved, in words for whoever set it; undefined when it can. */
export function checkProblem(check: WakeCheck): string | undefined {
  if (check.quiet === undefined) return undefined;
  try {
    new RegExp(check.quiet, "i");
    return undefined;
  } catch (error) {
    return `The check's "nothing new" pattern is not a regular expression: ${(error as Error).message}`;
  }
}

/** Whether `output` (trimmed) says nothing is new: empty, or a match of the check's `quiet` pattern. */
export function isQuiet(output: string, quiet: string | undefined): boolean {
  if (output === "") return true;
  return quiet !== undefined && new RegExp(quiet, "i").test(output);
}

/** What a fire or a wake adds to its message when the check printed something. */
export function checkReport(check: WakeCheck, text: string): string {
  return `Its check (\`${check.command}\`) printed:\n${text}`;
}

export const runWakeCheck: RunCheck = async (check, cwd) => {
  const result = await runShell(check.command, {
    cwd,
    signal: new AbortController().signal,
    timeoutMs: CHECK_TIMEOUT_MS,
    outputLimit: CHECK_OUTPUT_CHARS,
  });
  const printed = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n");
  const failed = result.timedOut || result.exitCode !== 0;
  if (!failed) return { quiet: isQuiet(printed, check.quiet), failed, text: printed };
  const how = result.timedOut
    ? `did not end within ${CHECK_TIMEOUT_MS / 1000} seconds`
    : `ended with exit code ${result.exitCode ?? "unknown"}`;
  return { quiet: false, failed, text: `The check command ${how}.${printed ? `\n${printed}` : ""}` };
};
