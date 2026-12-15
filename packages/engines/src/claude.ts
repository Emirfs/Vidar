import { createRequire } from "node:module";
import {
  type CanUseTool,
  type ModelUsage,
  type PermissionResult,
  type Query,
  query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { ApprovalDecision, ApprovalMode, RunEvent, RunStatus } from "@vidar/protocol";
import { promptWithTranscript } from "./resume.ts";
import type { Engine, EngineAvailability, RunHandle, RunSink, RunStart } from "./types.ts";

const TOOL_OUTPUT_LIMIT = 4096;
const SUMMARY_LIMIT = 200;
const STOP_GRACE_MS = 5000;
const SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";

export function truncate(text: string, limit = TOOL_OUTPUT_LIMIT): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… [${text.length - limit} more characters]`;
}

/** One line a person can judge: the command, file path, url or query; compact JSON otherwise. */
export function approvalSummary(input: Record<string, unknown>): string {
  const keys = ["command", "file_path", "notebook_path", "path", "url", "query", "pattern", "description"];
  const picked = keys
    .map((key) => input[key])
    .find((value) => typeof value === "string" && value.trim() !== "");
  const text = typeof picked === "string" ? picked : JSON.stringify(input);
  return truncate(text.replace(/\s+/g, " ").trim(), SUMMARY_LIMIT);
}

/** Claude Code's tools that change files in the folder: the "write" approval mode runs them unasked. */
const EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** What the agent is told when it asks the user a question in YOLO. */
export const DECIDE_YOURSELF =
  "The user switched on YOLO and is not answering questions: pick the most reasonable option yourself, say in your answer what you chose, and go on.";

export const PLAN_MODE_TEXT =
  "The user chose plan mode: nothing changes until they approve your plan. Read and search, write the plan, ask what is open, and end your turn.";

/**
 * How a permission request Claude Code sends is settled in an approval mode (Vidar's, ADR 0003): `ask` shows
 * an approval card, `allow` runs the call, `deny` returns the text to the agent. YOLO runs everything and turns
 * questions to the user (`AskUserQuestion`) back to the agent; "write" runs file edits; always-ask asks.
 */
export function claudePermission(
  tool: string,
  mode: ApprovalMode | undefined,
): { behavior: "ask" } | { behavior: "allow" } | { behavior: "deny"; message: string } {
  // Plan mode (ADR 0041 §3): questions still reach the user; anything that would change something is refused.
  if (mode === "plan")
    return tool === "AskUserQuestion" ? { behavior: "ask" } : { behavior: "deny", message: PLAN_MODE_TEXT };
  if (mode === "yolo")
    return tool === "AskUserQuestion"
      ? { behavior: "deny", message: DECIDE_YOURSELF }
      : { behavior: "allow" };
  if (mode === "write" && EDIT_TOOLS.has(tool)) return { behavior: "allow" };
  return { behavior: "ask" };
}

/** The approval mode in a turn's `controls` (`TurnControls` of the service), if it names one. */
function approvalsOf(controls: unknown): ApprovalMode | undefined {
  if (typeof controls !== "object" || controls === null || !("approvals" in controls)) return undefined;
  const mode = (controls as { approvals: unknown }).approvals;
  return mode === "plan" || mode === "always-ask" || mode === "write" || mode === "yolo" ? mode : undefined;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: { type?: string; text?: string }) =>
      block.type === "text" && typeof block.text === "string" ? block.text : `[${block.type ?? "unknown"}]`,
    )
    .join("\n");
}

/**
 * Keeps what must survive between SDK messages: the last model and the cumulative `modelUsage`,
 * which the SDK reports as a running total per `query()` session.
 */
export class ClaudeTranslator {
  private model: string | undefined;
  private costIsEstimate = false;
  private readonly usageSoFar = new Map<string, ModelUsage>();

  /** RunEvents for one SDK message; `turnEnded` when a `result` leaves no queued follow-up to run. */
  translate(message: SDKMessage): { events: RunEvent[]; turnEnded: boolean } {
    const events: RunEvent[] = [];
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          // apiKeySource "none" means subscription billing: SDK costs are API-price estimates.
          this.costIsEstimate = message.apiKeySource === "none";
          if (message.model !== this.model) {
            this.model = message.model;
            events.push({ kind: "model", model: message.model, provider: "anthropic" });
          }
        }
        break;
      case "assistant":
        // Subagent traffic (parent_tool_use_id set) stays in the raw drawer; the parent's Task call covers it.
        if (message.parent_tool_use_id !== null) break;
        for (const block of message.message.content) {
          if (block.type === "text" && block.text.trim() !== "") {
            events.push({ kind: "message", role: "assistant", text: block.text });
          } else if (block.type === "thinking" && block.thinking.trim() !== "") {
            events.push({ kind: "thinking", text: block.thinking.trim() });
          } else if (block.type === "tool_use") {
            events.push({ kind: "tool_call", callId: block.id, name: block.name, input: block.input });
          }
        }
        break;
      case "user": {
        if (message.parent_tool_use_id !== null) break;
        const content = message.message.content;
        if (typeof content === "string") break;
        for (const block of content) {
          if (block.type === "tool_result") {
            events.push({
              kind: "tool_result",
              callId: block.tool_use_id,
              ok: block.is_error !== true,
              output: truncate(contentText(block.content)),
            });
          }
        }
        break;
      }
      case "result":
        events.push(...this.usageDelta(message.modelUsage));
        if (message.subtype !== "success") {
          events.push({ kind: "error", message: message.errors.join("\n") || message.subtype });
        } else if (message.is_error) {
          events.push({ kind: "error", message: message.result || "Claude Code reported an error" });
        }
        return { events, turnEnded: (message.queued_turn_count ?? 0) === 0 };
    }
    return { events, turnEnded: false };
  }

  private usageDelta(modelUsage: Record<string, ModelUsage>): RunEvent[] {
    const events: RunEvent[] = [];
    for (const [model, total] of Object.entries(modelUsage)) {
      const before = this.usageSoFar.get(model);
      this.usageSoFar.set(model, total);
      const event: RunEvent = {
        kind: "usage",
        model,
        provider: "anthropic",
        inputTokens: Math.max(0, total.inputTokens - (before?.inputTokens ?? 0)),
        outputTokens: Math.max(0, total.outputTokens - (before?.outputTokens ?? 0)),
        cacheReadTokens: Math.max(0, total.cacheReadInputTokens - (before?.cacheReadInputTokens ?? 0)),
        cacheWriteTokens: Math.max(
          0,
          total.cacheCreationInputTokens - (before?.cacheCreationInputTokens ?? 0),
        ),
        costUsd: Math.max(0, total.costUSD - (before?.costUSD ?? 0)),
        costIsEstimate: this.costIsEstimate,
      };
      if (event.inputTokens + event.outputTokens + event.cacheReadTokens + event.cacheWriteTokens > 0) {
        events.push(event);
      }
    }
    return events;
  }
}

/** The user-message stream `query()` reads; `push` feeds follow-ups into the same session. */
class PromptQueue implements AsyncIterable<SDKUserMessage> {
  private readonly pending: SDKUserMessage[] = [];
  private wake: (() => void) | undefined;
  private closed = false;

  push(text: string): void {
    if (this.closed) return;
    this.pending.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null });
    this.wake?.();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    while (true) {
      const next = this.pending.shift();
      if (next) {
        yield next;
      } else if (this.closed) {
        return;
      } else {
        const { promise, resolve } = Promise.withResolvers<void>();
        this.wake = resolve;
        await promise;
        this.wake = undefined;
      }
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The SDK's `query`; tests pass a scripted one. */
export type QueryFunction = typeof query;

function start(run: RunStart, sink: RunSink, runQuery: QueryFunction): RunHandle {
  let status: RunStatus = "starting";
  /** `stop()` is ending the session: only approval settlements are still emitted. */
  let stopping = false;
  /** Stopped or failed: nothing is emitted any more. */
  let ended = false;
  let sessionId = run.resume?.session;
  const translator = new ClaudeTranslator();
  const prompts = new PromptQueue();
  const abort = new AbortController();
  const approvals = new Map<string, (decision: ApprovalDecision) => void>();
  /** The approval mode of the turn being worked on; a message with controls changes it. */
  let mode: ApprovalMode | undefined = run.approvals;

  const setStatus = (next: RunStatus, detail?: string): void => {
    if (ended || stopping || next === status) return;
    status = next;
    sink.emit(detail === undefined ? { kind: "status", status } : { kind: "status", status, detail });
  };

  const emit = (event: RunEvent): void => {
    if (!stopping && !ended) sink.emit(event);
  };

  const fail = (detail: string, error?: string): void => {
    if (stopping || ended) return;
    if (error !== undefined) emit({ kind: "error", message: error });
    setStatus("failed", detail);
    ended = true;
  };

  const canUseTool: CanUseTool = (toolName, input, { signal, toolUseID }) => {
    const settled = claudePermission(toolName, mode);
    if (settled.behavior === "allow") return Promise.resolve({ behavior: "allow", updatedInput: input });
    if (settled.behavior === "deny") return Promise.resolve({ behavior: "deny", message: settled.message });
    const { promise, resolve } = Promise.withResolvers<PermissionResult>();
    const approvalId = toolUseID;
    const settle = (decision: ApprovalDecision): void => {
      if (!approvals.delete(approvalId)) return;
      // Resolved even while stopping, so no approval card outlives its engine.
      if (!ended) sink.emit({ kind: "approval_resolved", approvalId, allowed: decision.allow });
      if (approvals.size === 0 && status === "waiting") setStatus("working");
      resolve(
        decision.allow
          ? { behavior: "allow", updatedInput: input }
          : { behavior: "deny", message: decision.message ?? "The user denied this action." },
      );
    };
    approvals.set(approvalId, settle);
    signal.addEventListener("abort", () => settle({ allow: false, message: "The turn was interrupted." }), {
      once: true,
    });
    // Waiting goes out first: an answer can arrive synchronously from inside the approval emit.
    setStatus("waiting");
    emit({ kind: "approval", approvalId, tool: toolName, summary: approvalSummary(input), input });
    return promise;
  };

  const send = (text: string, controls?: unknown): void => {
    if (stopping || ended) return;
    mode = approvalsOf(controls) ?? mode;
    prompts.push(text);
    if (status === "idle") setStatus("working");
  };

  sink.emit({ kind: "status", status });
  let session: Query | undefined;
  let initialized = false;
  const finished = (async () => {
    try {
      session = runQuery({
        prompt: prompts,
        options: {
          cwd: run.cwd,
          ...(run.model === undefined ? {} : { model: run.model }),
          // Claude Code reloads the conversation from its transcript in ~/.claude/projects.
          ...(sessionId === undefined ? {} : { resume: sessionId }),
          permissionMode: "default",
          canUseTool,
          abortController: abort,
          // The environment passes through untouched: an ANTHROPIC_API_KEY there switches Claude Code
          // from the plan sign-in to API billing, which `system/init.apiKeySource` then reports.
          stderr: (data) => {
            for (const line of data.split(/\r?\n/)) if (line !== "") sink.raw(line);
          },
        },
      });
      send(promptWithTranscript(run));
      for await (const message of session) {
        sink.raw(JSON.stringify(message));
        if (stopping) continue;
        if ("session_id" in message && message.session_id && message.session_id !== sessionId) {
          sessionId = message.session_id;
          sink.session?.(sessionId);
        }
        const { events, turnEnded } = translator.translate(message);
        if (message.type === "system" && message.subtype === "init") {
          initialized = true;
          if (status === "starting") setStatus("working");
        }
        for (const event of events) emit(event);
        if (turnEnded) setStatus("idle");
      }
      fail("Claude Code ended the session unexpectedly.");
    } catch (error) {
      const reason = errorMessage(error);
      // A resumed session that does not load usually lost its transcript (Claude Code cleans old ones up).
      const hint =
        run.resume?.session !== undefined && !initialized
          ? ` Claude Code could not reload this conversation; its transcript in ~/.claude/projects may have been cleaned up (Claude Code's cleanupPeriodDays).`
          : "";
      fail(reason + hint, reason + hint);
    }
  })();

  return {
    send,
    answer(approvalId, decision) {
      approvals.get(approvalId)?.(decision);
    },
    async stop() {
      if (ended || stopping) {
        await finished;
        return;
      }
      stopping = true;
      for (const settle of [...approvals.values()])
        settle({ allow: false, message: "The turn was stopped." });
      if (status !== "idle" && session) {
        // Interrupt first: it ends the running tool's process tree, which an abort leaves orphaned on Windows.
        await Promise.race([session.interrupt().catch(() => undefined), Bun.sleep(STOP_GRACE_MS)]);
      }
      // With its input closed an idle session exits on its own; the abort covers a CLI that does not.
      prompts.close();
      const exited = await Promise.race([
        finished.then(() => true),
        Bun.sleep(STOP_GRACE_MS).then(() => false),
      ]);
      if (!exited) abort.abort();
      await finished;
      session?.close();
      ended = true;
    },
  };
}

async function available(): Promise<EngineAvailability> {
  try {
    const sdkEntry = Bun.fileURLToPath(import.meta.resolve(SDK_PACKAGE));
    const require = createRequire(sdkEntry);
    const exe = process.platform === "win32" ? ".exe" : "";
    const variants =
      process.platform === "linux"
        ? [`linux-${process.arch}`, `linux-${process.arch}-musl`]
        : [`${process.platform}-${process.arch}`];
    let binary: string | undefined;
    for (const variant of variants) {
      try {
        binary = require.resolve(`${SDK_PACKAGE}-${variant}/claude${exe}`);
        break;
      } catch {}
    }
    if (binary === undefined) {
      return {
        ok: false,
        reason: `The Claude Code binary for ${process.platform}-${process.arch} is missing. Run \`bun install\` in the Vidar repo.`,
      };
    }
    const proc = Bun.spawn([binary, "--version"], { stdout: "pipe", stderr: "pipe", timeout: 15_000 });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (code !== 0) {
      return { ok: false, reason: `Claude Code did not start (\`claude --version\` exited with ${code}).` };
    }
    const version = out.trim().split(/\s+/)[0];
    return version === undefined || version === "" ? { ok: true } : { ok: true, version };
  } catch (error) {
    return { ok: false, reason: `The Claude Agent SDK could not be loaded: ${errorMessage(error)}` };
  }
}

/** The Claude Code engine; `runQuery` replaces the SDK's `query` in tests. */
export function createClaudeEngine(runQuery: QueryFunction = query): Engine {
  return {
    id: "claude",
    label: "Claude Code",
    available,
    start: (run, sink) => start(run, sink, runQuery),
  };
}

export const claudeEngine: Engine = createClaudeEngine();
