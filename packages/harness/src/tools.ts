import type { Tool } from "@cockpit/llm";
import type { ApprovalMode } from "@cockpit/protocol";
import { ToolError } from "./paths.ts";
import { runShell } from "./shell.ts";

/** What one shell result shows the model; the whole output past it goes to a file the result names. */
const SHELL_OUTPUT_CHARS = 30_000;
const SUMMARY_CHARS = 200;

export type ToolArgs = Record<string, unknown>;

export interface ToolContext {
  /** Canonical absolute project directory; every path stays inside it. */
  root: string;
  /** Aborted by `stop()`; long tools end early when it fires. */
  signal: AbortSignal;
  /**
   * Every tool calls this with the absolute path right before it creates, changes or deletes a file,
   * so the run can keep the old content for undo (checkpoints).
   */
  beforeWrite(path: string): Promise<void>;
}

export interface ToolOutcome {
  ok: boolean;
  output: string;
}

/**
 * What a call can do, as omp grades it: `read` changes nothing, `write` changes files in the folder, `exec`
 * runs code or acts outside the folder (shell, devices, Jira).
 */
export type ToolTier = "read" | "write" | "exec";

/** omp's approval modes: always-ask runs only reads unasked, write adds file changes, yolo runs everything. */
export function needsApproval(tier: ToolTier, mode: ApprovalMode): boolean {
  if (tier === "read" || mode === "yolo") return false;
  return mode === "always-ask" || tier === "exec";
}

/** A tool call that passed every check that changes nothing; `run` does the work. */
export interface PreparedCall {
  /** What a person judges before allowing it: one line, optionally followed by a compact diff. */
  summary: string;
  /** Overrides the tool's `tier` for this call: a tool whose calls differ (device commands). */
  tier?: ToolTier;
  run(): Promise<ToolOutcome>;
}

export interface HarnessTool {
  definition: Tool;
  tier: ToolTier;
  /** Throws `ToolError` when the call cannot work, so the user is never asked to approve a doomed call. */
  prepare(args: ToolArgs, context: ToolContext): Promise<PreparedCall>;
}

export function stringArg(args: ToolArgs, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw new ToolError(`"${key}" must be a string.`);
  return value;
}

export function optionalString(args: ToolArgs, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function optionalPositiveInt(args: ToolArgs, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ToolError(`"${key}" must be a whole number of at least 1.`);
  }
  return value;
}

export const shellTool: HarnessTool = {
  definition: {
    name: "shell",
    description:
      `Run a command in ${process.platform === "win32" ? "Windows PowerShell" : "sh"} in the project directory. ` +
      "It runs until it ends or the user stops the turn; no input can be typed into it. Long output shows its " +
      "head and tail and names a file with all of it. " +
      "Use read, grep, glob and edit for files instead of shell commands. Needs the user's approval.",
    parameters: {
      type: "object",
      properties: { command: { type: "string", description: "The command to run." } },
      required: ["command"],
      additionalProperties: false,
    },
  },
  tier: "exec",
  async prepare(args, { root, signal }) {
    const command = stringArg(args, "command");
    if (command.trim() === "") throw new ToolError("command is empty.");
    const flat = command.replace(/\s+/g, " ").trim();
    return {
      summary: flat.length <= SUMMARY_CHARS ? flat : `${flat.slice(0, SUMMARY_CHARS)}…`,
      async run() {
        const result = await runShell(command, {
          cwd: root,
          signal,
          outputLimit: SHELL_OUTPUT_CHARS,
          spill: true,
        });
        const parts: string[] = [];
        if (result.stdout.trim() !== "") parts.push(result.stdout.trimEnd());
        if (result.stdoutFile) parts.push(`[Full output: ${result.stdoutFile}; read it with ranges]`);
        if (result.stderr.trim() !== "") parts.push(`[stderr]\n${result.stderr.trimEnd()}`);
        if (result.stderrFile) parts.push(`[Full stderr: ${result.stderrFile}; read it with ranges]`);
        if (result.aborted) parts.push("[Stopped by the user]");
        else parts.push(`[Exit code ${result.exitCode}]`);
        return { ok: result.exitCode === 0, output: parts.join("\n") };
      },
    };
  },
};
