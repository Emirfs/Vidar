import type { Tool } from "@vidar/llm";
import type { ApprovalMode, ShellPermission } from "@vidar/protocol";
import { ToolError } from "./paths.ts";
import { runShell } from "./shell.ts";

/** What one shell result shows the model; the whole output past it goes to a file the result names. */
const SHELL_OUTPUT_CHARS = 30_000;
/** How much of a command an approval shows; past it the middle is left out and the summary says so. */
export const COMMAND_SUMMARY_CHARS = 8_000;

/**
 * A command as an approval shows it: all of it, line breaks kept, so nothing the user allows is out of
 * sight. Only a very long one loses its middle, and then the summary says how much.
 */
export function commandSummary(command: string): string {
  const text = command.trim();
  if (text.length <= COMMAND_SUMMARY_CHARS) return text;
  const head = Math.floor(COMMAND_SUMMARY_CHARS * 0.75);
  const tail = COMMAND_SUMMARY_CHARS - head;
  const hidden = text.length - COMMAND_SUMMARY_CHARS;
  return `${text.slice(0, head)}\n… [${hidden} characters of this command are not shown] …\n${text.slice(-tail)}`;
}

export type ToolArgs = Record<string, unknown>;

export interface ToolContext {
  /**
   * The session's canonical absolute working directory: relative paths and shell commands start there.
   * The `cd` tool moves it.
   */
  root: string;
  /** Paths must stay inside `root` (a consultation from another computer); otherwise any path works. */
  confined?: boolean;
  /**
   * The call's own signal: aborted by `stop()` and when the user cancels this call alone while it runs
   * (`cancelTool`). Long tools (shell, fetch, helpers, MCP calls) end early when it fires.
   */
  signal: AbortSignal;
  /**
   * Aborted when the user steers the turn (the main agent's calls only). A tool that can wait without end
   * (`shell`) ends early so the message reaches the model; the rest finish and the steer waits for them.
   */
  steered?: AbortSignal;
  /**
   * Every tool calls this with the absolute path right before it creates, changes or deletes a file,
   * so the run can keep the old content for undo (checkpoints).
   */
  beforeWrite(path: string): Promise<void>;
  /** The id of the call being prepared, as its `tool_call` event carries it: ties what a tool did to the call. */
  callId?: string;
  /** The approval mode of the turn the call is made in: a tool never hands on more than the session has. */
  approvals?: ApprovalMode;
}

export interface ToolOutcome {
  ok: boolean;
  output: string;
  /** Pictures the model should see with the output (base64), e.g. the CAD pane's view. */
  images?: { data: string; mimeType: string }[];
  /** How the engine decided whether the call needed the owner (shell commands, `command-rules.ts`). */
  permission?: ShellPermission;
  /** The user cancelled the call while it ran; `output` tells the model so. Set by the engine only. */
  cancelled?: boolean;
}

/**
 * What a call can do, as omp grades it: `read` changes nothing, `write` changes files in the folder, `exec`
 * runs code or acts outside the folder (shell, devices, Jira).
 */
export type ToolTier = "read" | "write" | "exec";

/**
 * omp's approval modes: always-ask runs only reads unasked, write adds file changes, yolo runs everything
 * but the calls that say `PreparedCall.alwaysAsk`, which the loop asks about in every mode (and those that say
 * `PreparedCall.unasked`, which it never asks about). Plan mode refuses
 * changes before this is asked (`engine.ts`); where it does not apply (a bot), it asks like always-ask.
 */
export function needsApproval(tier: ToolTier, mode: ApprovalMode): boolean {
  if (tier === "read" || mode === "yolo") return false;
  return mode === "always-ask" || mode === "plan" || tier === "exec";
}

/** A tool call that passed every check that changes nothing; `run` does the work. */
export interface PreparedCall {
  /** What a person judges before allowing it: one line, optionally followed by a compact diff. */
  summary: string;
  /** Overrides the tool's `tier` for this call: a tool whose calls differ (device commands). */
  tier?: ToolTier;
  /**
   * Waits for the user in every approval mode, yolo included: for a call made in the user's name towards
   * other people (sending mail, approving a pull request). Device calls do not set it: an agent in yolo is meant to work on a
   * board by itself, firmware updates included.
   */
  alwaysAsk?: boolean;
  /**
   * Runs without asking in every approval mode: for a call the user chose to let through, logged where they
   * can undo it (an agent's Jira writes). Plan mode still refuses it and the advisor's blocker still asks.
   */
  unasked?: boolean;
  /** Refused before anything runs or is asked, in every mode (an owner's deny rule); the model gets this text. */
  refusal?: string;
  /** The engine's decision for a shell command, recorded with the call's result. */
  permission?: ShellPermission;
  run(): Promise<ToolOutcome>;
}

export interface HarnessTool {
  definition: Tool;
  tier: ToolTier;
  /** Throws `ToolError` when the call cannot work, so the user is never asked to approve a doomed call. */
  prepare(args: ToolArgs, context: ToolContext): Promise<PreparedCall>;
}

/**
 * The tools with every call that changes something waiting for the user while `ask` says so, in every approval
 * mode: a bot told to ask before box commands and mail changes. Read at each call, so the setting takes effect at
 * once.
 */
export function askingFirst(tools: readonly HarnessTool[], ask: (() => boolean) | undefined): HarnessTool[] {
  if (!ask) return [...tools];
  return tools.map((tool) => ({
    ...tool,
    async prepare(args, context) {
      const prepared = await tool.prepare(args, context);
      if ((prepared.tier ?? tool.tier) === "read" || !ask()) return prepared;
      const { unasked: _unasked, ...rest } = prepared;
      return { ...rest, alwaysAsk: true };
    },
  }));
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
      "It runs until it ends, the user stops the turn or the user sends a message; no input can be typed into " +
      "it. Do not wait in a loop for something that may never happen (polling a pull request, a deploy): " +
      "check once and report. Long output shows its head and tail and names a file with all of it. " +
      "Use read, grep, glob and edit for files instead of shell commands. Needs the user's approval.",
    parameters: {
      type: "object",
      properties: { command: { type: "string", description: "The command to run." } },
      required: ["command"],
      additionalProperties: false,
    },
  },
  tier: "exec",
  async prepare(args, { root, signal, steered }) {
    const command = stringArg(args, "command");
    if (command.trim() === "") throw new ToolError("command is empty.");
    return {
      summary: commandSummary(command),
      async run() {
        const result = await runShell(command, {
          cwd: root,
          signal: steered === undefined ? signal : AbortSignal.any([signal, steered]),
          outputLimit: SHELL_OUTPUT_CHARS,
          spill: true,
        });
        const parts: string[] = [];
        if (result.stdout.trim() !== "") parts.push(result.stdout.trimEnd());
        if (result.stdoutFile) parts.push(`[Full output: ${result.stdoutFile}; read it with ranges]`);
        if (result.stderr.trim() !== "") parts.push(`[stderr]\n${result.stderr.trimEnd()}`);
        if (result.stderrFile) parts.push(`[Full stderr: ${result.stderrFile}; read it with ranges]`);
        if (result.aborted && !signal.aborted && steered?.aborted === true)
          parts.push("[Stopped because the user sent a message; the output so far is above]");
        else if (result.aborted) parts.push("[Stopped by the user]");
        else parts.push(`[Exit code ${result.exitCode}]`);
        return { ok: result.exitCode === 0, output: parts.join("\n") };
      },
    };
  },
};
