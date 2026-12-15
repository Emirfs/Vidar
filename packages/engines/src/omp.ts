/**
 * omp (oh-my-pi) through `omp --mode rpc`: JSONL commands on stdin, JSONL frames on stdout.
 *
 * The frames are parsed here instead of through omp's `RpcClient`: that client exposes extension UI
 * requests only during `login`, so it cannot answer tool approvals, and its package pulls in ~250 MB
 * (puppeteer, native binaries, OpenTelemetry) plus a second `omp` binary in `node_modules/.bin`.
 * The adapter stays on protocol v1. v2 only adds chunking for frames over 1 MiB; in v1 such frames
 * arrive with large fields elided, and tool output is truncated to a few KiB here anyway.
 */
import type { ApprovalDecision, RunEvent, RunStatus } from "@vidar/protocol";
import type { Subprocess } from "bun";
import { promptWithTranscript } from "./resume.ts";
import type { Engine, EngineAvailability, RunHandle, RunSink, RunStart } from "./types.ts";

const OMP = "omp";
const TOOL_OUTPUT_LIMIT = 4096;
const SUMMARY_LIMIT = 200;
const STDERR_TAIL_LIMIT = 4096;
const READY_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const EXIT_GRACE_MS = 5_000;
const VERSION_TIMEOUT_MS = 15_000;
/** Dialog methods that block omp until the host answers. Every other UI method is presentation only. */
const DIALOG_METHODS: Record<string, true> = {
  select: true,
  confirm: true,
  input: true,
  editor: true,
  ask: true,
};
const THINKING_SUFFIX = /:(inherit|auto|off|minimal|low|medium|high|xhigh|max)$/;
const INSTALL_HINT =
  "Install omp (https://omp.sh), sign in to a provider with `omp login`, make sure `omp` is on the PATH, then restart the service.";

type Frame = Record<string, unknown>;

function isRecord(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function truncate(text: string, limit = TOOL_OUTPUT_LIMIT): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… [${text.length - limit} more characters]`;
}

function oneLine(text: string): string {
  return truncate(text.replace(/\s+/g, " ").trim(), SUMMARY_LIMIT);
}

/** Text of an omp content block list; non-text blocks become a `[type]` marker. */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!isRecord(block)) return "";
      return block.type === "text" && typeof block.text === "string"
        ? block.text
        : `[${str(block.type) ?? "unknown"}]`;
    })
    .join("\n");
}

/** `provider/model[:thinking]` as omp writes it in `retry_fallback_applied`. */
export function parseModelSelector(selector: string): { provider?: string; model: string } {
  const bare = selector.replace(THINKING_SUFFIX, "");
  const slash = bare.indexOf("/");
  return slash > 0 ? { provider: bare.slice(0, slash), model: bare.slice(slash + 1) } : { model: bare };
}

export interface OmpApproval {
  tool: string;
  summary: string;
  input: unknown;
  /** The `extension_ui_response` frame that gives this answer. */
  reply(allow: boolean): Frame;
}

interface RunningTool {
  name: string;
  args: unknown;
  claimed: boolean;
}

/**
 * Turns omp content frames into RunEvents. Keeps what must survive between frames: the current
 * model and the tool calls still running, so an approval dialog can be tied to the call it gates.
 */
export class OmpTranslator {
  private provider: string | undefined;
  private model: string | undefined;
  private readonly running = new Map<string, RunningTool>();

  /** `costIsEstimate` applies to the usage of an assistant `message_end`. */
  translate(frame: Frame, costIsEstimate = false): RunEvent[] {
    switch (frame.type) {
      case "message_end":
        return isRecord(frame.message) && frame.message.role === "assistant"
          ? this.assistantMessage(frame.message, costIsEstimate)
          : [];
      case "tool_execution_start": {
        const callId = str(frame.toolCallId);
        const name = str(frame.toolName) ?? "unknown";
        if (callId === undefined) return [];
        this.running.set(callId, { name, args: frame.args, claimed: false });
        return [{ kind: "tool_call", callId, name, input: frame.args ?? {} }];
      }
      case "tool_execution_end": {
        const callId = str(frame.toolCallId);
        if (callId === undefined) return [];
        this.running.delete(callId);
        const result = isRecord(frame.result) ? frame.result : {};
        return [
          {
            kind: "tool_result",
            callId,
            ok: frame.isError !== true,
            output: truncate(contentText(result.content)),
          },
        ];
      }
      case "retry_fallback_applied": {
        const to = str(frame.to);
        if (to === undefined) return [];
        const { provider, model } = parseModelSelector(to);
        this.provider = provider;
        this.model = model;
        const from = str(frame.from) ?? "the previous model";
        const reason = str(frame.reason);
        return [
          {
            kind: "model",
            model,
            ...(provider === undefined ? {} : { provider }),
            reason: reason === undefined ? `fallback from ${from}` : `fallback from ${from}: ${reason}`,
          },
        ];
      }
      default:
        return [];
    }
  }

  /**
   * Reads a blocking dialog as an approval. omp asks RPC hosts for tool approval with a `select`
   * titled `Allow tool: <name>` followed by detail lines, whose options include `Approve…` and `Deny`.
   * Extensions may ask with `confirm`. Any other dialog is not an approval and yields undefined.
   */
  approval(request: Frame): OmpApproval | undefined {
    const id = str(request.id);
    if (id === undefined) return undefined;
    const title = str(request.title) ?? "";
    if (request.method === "confirm") {
      const message = str(request.message) ?? "";
      return {
        tool: oneLine(title) || "confirm",
        summary: oneLine(message || title),
        input: { title, message },
        reply: (allow) => ({ type: "extension_ui_response", id, confirmed: allow }),
      };
    }
    if (request.method !== "select" || !Array.isArray(request.options)) return undefined;
    const options = request.options.filter((option): option is string => typeof option === "string");
    // The narrowest grant: never a session-wide or remembered approval.
    const approve =
      options.find((option) => option === "Approve Once") ??
      options.find((option) => option === "Approve") ??
      options.find((option) => option.startsWith("Approve"));
    const deny = options.find((option) => option.startsWith("Deny"));
    if (approve === undefined || deny === undefined) return undefined;

    const [head = "", ...details] = title.split("\n");
    const tool = /^Allow tool:\s*(.+)$/.exec(head)?.[1]?.trim() || oneLine(head) || "tool";
    const call = this.claimRunning(tool);
    const summary = oneLine(details.join(" · ")) || oneLine(call ? JSON.stringify(call.args) : tool);
    return {
      tool,
      summary,
      input: call?.args ?? { details },
      reply: (allow) => ({ type: "extension_ui_response", id, value: allow ? approve : deny }),
    };
  }

  private assistantMessage(message: Frame, costIsEstimate: boolean): RunEvent[] {
    const events: RunEvent[] = [];
    const provider = str(message.provider);
    const model = str(message.model);
    if (model !== undefined && (model !== this.model || provider !== this.provider)) {
      this.model = model;
      this.provider = provider;
      events.push({ kind: "model", model, ...(provider === undefined ? {} : { provider }) });
    }
    const content = Array.isArray(message.content) ? message.content.filter(isRecord) : [];
    const thought = content
      .flatMap((block) =>
        block.type === "thinking" && typeof block.thinking === "string" ? [block.thinking] : [],
      )
      .join("\n\n")
      .trim();
    if (thought !== "") events.push({ kind: "thinking", text: thought });
    const text = content
      .flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
      .join("\n\n");
    if (text.trim() !== "") events.push({ kind: "message", role: "assistant", text });

    const usage = isRecord(message.usage) ? message.usage : undefined;
    if (usage !== undefined) {
      const tokens = {
        inputTokens: count(usage.input),
        outputTokens: count(usage.output),
        cacheReadTokens: count(usage.cacheRead),
        cacheWriteTokens: count(usage.cacheWrite),
      };
      const cost = isRecord(usage.cost) ? usage.cost.total : undefined;
      if (Object.values(tokens).some((value) => value > 0)) {
        events.push({
          kind: "usage",
          model: model ?? this.model ?? "unknown",
          ...(provider === undefined ? {} : { provider }),
          ...tokens,
          ...(typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
          costIsEstimate,
        });
      }
    }
    return events;
  }

  /** The latest running call of `tool` not yet tied to an approval. */
  private claimRunning(tool: string): RunningTool | undefined {
    const calls = [...this.running.values()].filter((call) => call.name === tool && !call.claimed);
    const call = calls.at(-1);
    if (call !== undefined) call.claimed = true;
    return call;
  }
}

function promptError(error: unknown): string {
  if (!isRecord(error)) return "omp reported an error.";
  const message = str(error.message) ?? "omp reported an error.";
  const where = [str(error.provider), str(error.model)].filter((part) => part !== undefined).join("/");
  return where === "" ? message : `${message} (${where})`;
}

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (line.trim() !== "") onLine(line);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim() !== "") onLine(buffer);
}

type OmpProcess = Subprocess<"pipe", "pipe", "pipe">;

class OmpRun implements RunHandle {
  private status: RunStatus = "starting";
  private proc: OmpProcess | undefined;
  private finished: Promise<void> = Promise.resolve();
  private stopping: Promise<void> | undefined;
  /** Failed or stopped: nothing is emitted any more. */
  private ended = false;
  private ready = false;
  private stdinClosed = false;
  private stderrTail = "";
  private nextId = 0;
  /** Frames are handled one at a time, in order; a handler may await an omp response. */
  private chain: Promise<void> = Promise.resolve();
  private readonly translator = new OmpTranslator();
  private readonly queued: string[] = [];
  /** Prompt ids whose `prompt_result` has not arrived. */
  private readonly prompts = new Set<string>();
  /** Prompt ids whose error was already reported by a failed `response`. */
  private readonly failedPrompts = new Set<string>();
  /** False from `agent_start` until omp reports the session settled. */
  private settled = true;
  private readonly requests = new Map<string, (response: Frame | undefined) => void>();
  private readonly approvals = new Map<string, OmpApproval>();
  /** provider → credential id → credential type, from `get_logout_accounts`. */
  private readonly credentials = new Map<string, Promise<Map<number, string>>>();

  constructor(
    private readonly run: RunStart,
    private readonly sink: RunSink,
    /** The program and its first arguments: `omp`, or a scripted stand-in in tests. */
    private readonly command: readonly string[],
  ) {}

  start(): void {
    this.sink.emit({ kind: "status", status: "starting" });
    // A project in the home directory is an explicit choice; without this flag omp moves to a temp dir.
    // omp keeps the session in its own session folder (which the ledger reads, ADR 0008); `--resume`
    // loads it again in a later process.
    const args = [...this.command, "--mode", "rpc", "--allow-home"];
    const session = this.run.resume?.session;
    if (session !== undefined) args.push("--resume", session);
    if (this.run.model !== undefined) args.push("--model", this.run.model);
    try {
      this.proc = Bun.spawn(args, { cwd: this.run.cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    } catch (error) {
      this.fail(
        `Could not start omp: ${error instanceof Error ? error.message : String(error)}. ${INSTALL_HINT}`,
      );
      return;
    }
    this.finished = this.supervise(this.proc).catch((error: unknown) => {
      this.fail(`omp adapter error: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  send(text: string): void {
    if (this.stopping !== undefined || this.ended) return;
    if (!this.ready) {
      this.queued.push(text);
      return;
    }
    this.prompt(text);
  }

  answer(approvalId: string, decision: ApprovalDecision): void {
    const approval = this.approvals.get(approvalId);
    if (approval === undefined) return;
    this.approvals.delete(approvalId);
    this.write(approval.reply(decision.allow));
    this.sink.emit({ kind: "approval_resolved", approvalId, allowed: decision.allow });
    // omp's own UI turns a denial with text into a steering message; this keeps the same meaning.
    if (!decision.allow && decision.message !== undefined && decision.message.trim() !== "") {
      this.write({ id: this.id("s"), type: "steer", message: decision.message });
    }
    if (this.approvals.size === 0) this.setStatus("working");
  }

  stop(): Promise<void> {
    if (this.stopping !== undefined) return this.stopping;
    const proc = this.proc;
    if (proc === undefined || this.ended) return this.finished;
    if (this.status === "working" || this.status === "waiting")
      this.write({ id: this.id("a"), type: "abort" });
    this.closeStdin();
    const killTimer = setTimeout(() => this.kill(proc), EXIT_GRACE_MS);
    this.stopping = this.finished.finally(() => {
      clearTimeout(killTimer);
      this.ended = true;
    });
    return this.stopping;
  }

  private async supervise(proc: OmpProcess): Promise<void> {
    const readyTimer = setTimeout(() => {
      if (!this.ready)
        this.fail(`omp did not become ready within ${READY_TIMEOUT_MS / 1000} s.${this.stderrHint()}`);
    }, READY_TIMEOUT_MS);
    const stdout = readLines(proc.stdout, (line) => this.onLine(line));
    const stderr = readLines(proc.stderr, (line) => {
      this.stderrTail = `${this.stderrTail}${line}\n`.slice(-STDERR_TAIL_LIMIT);
      this.sink.raw(`[stderr] ${line}`);
    });
    const code = await proc.exited;
    clearTimeout(readyTimer);
    this.stdinClosed = true;
    // A grandchild that inherited the pipes can keep them open after omp itself exited.
    await Promise.race([Promise.allSettled([stdout, stderr]), Bun.sleep(2_000)]);
    for (const resolve of this.requests.values()) resolve(undefined);
    this.requests.clear();
    await this.chain;
    for (const approvalId of this.approvals.keys()) {
      this.sink.emit({ kind: "approval_resolved", approvalId, allowed: false });
    }
    this.approvals.clear();
    if (this.ended || this.stopping !== undefined) return;
    this.fail(`omp exited unexpectedly with code ${code}.${this.stderrHint()}`);
  }

  private onLine(line: string): void {
    this.sink.raw(line);
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(frame)) return;
    const id = str(frame.id);
    if (frame.type === "response" && id !== undefined) {
      // Answers to the adapter's own requests bypass the chain: a queued frame may be awaiting one.
      const resolve = this.requests.get(id);
      if (resolve !== undefined) {
        this.requests.delete(id);
        resolve(frame);
        return;
      }
    }
    this.chain = this.chain
      .then(() => this.handle(frame))
      .catch((error: unknown) => {
        this.fail(`omp adapter error: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  private async handle(frame: Frame): Promise<void> {
    if (this.ended) return;
    switch (frame.type) {
      case "ready":
        this.onReady();
        return;
      case "agent_start":
        this.settled = false;
        if (this.status !== "waiting") this.setStatus("working");
        return;
      case "prompt_result": {
        const id = str(frame.id);
        if (id !== undefined) this.prompts.delete(id);
        if (frame.status === "error" && !(id !== undefined && this.failedPrompts.has(id))) {
          this.sink.emit({ kind: "error", message: promptError(frame.error) });
        }
        if (frame.sessionSettled === true) this.settled = true;
        this.maybeIdle();
        return;
      }
      case "session_settled":
        this.settled = true;
        this.maybeIdle();
        return;
      case "response":
        this.onResponse(frame);
        return;
      case "extension_ui_request":
        this.onDialog(frame);
        return;
    }
    const costIsEstimate =
      frame.type === "message_end" && isRecord(frame.message) && frame.message.role === "assistant"
        ? await this.isEstimate(frame.message)
        : false;
    for (const event of this.translator.translate(frame, costIsEstimate)) this.sink.emit(event);
  }

  private onReady(): void {
    if (this.ready) return;
    this.ready = true;
    // Full `message_update` snapshots grow with every token; deltas keep the stdout volume linear.
    this.write({ id: this.id("f"), type: "set_event_filter", events: null, messageUpdates: "delta" });
    void this.reportSession();
    this.prompt(promptWithTranscript(this.run));
    for (const text of this.queued.splice(0)) this.prompt(text);
  }

  /** omp's session file: a later process loads the conversation from it with `--resume`. */
  private async reportSession(): Promise<void> {
    const state = await this.request({ type: "get_state" });
    const file = isRecord(state?.data) ? str(state.data.sessionFile) : undefined;
    if (file !== undefined && !this.ended) this.sink.session?.(file);
  }

  private onResponse(frame: Frame): void {
    const id = str(frame.id);
    if (frame.command !== "prompt" || id === undefined || !this.prompts.has(id)) return;
    if (frame.success === false) {
      // Refused before admission: no `prompt_result` follows. One may follow after admission; it is deduplicated.
      this.prompts.delete(id);
      this.failedPrompts.add(id);
      this.sink.emit({ kind: "error", message: str(frame.error) ?? "omp refused the prompt." });
    } else if (isRecord(frame.data) && frame.data.agentInvoked === false) {
      // Finished locally (a slash command): no `prompt_result` follows.
      this.prompts.delete(id);
    }
    this.maybeIdle();
  }

  private onDialog(frame: Frame): void {
    const method = str(frame.method);
    if (method === "cancel") {
      // omp withdrew a dialog: it timed out or the turn was aborted.
      const target = str(frame.targetId);
      if (target === undefined || !this.approvals.delete(target)) return;
      this.sink.emit({ kind: "approval_resolved", approvalId: target, allowed: false });
      if (this.approvals.size === 0) this.setStatus("working");
      return;
    }
    if (method === undefined || DIALOG_METHODS[method] !== true) return;
    const id = str(frame.id);
    if (id === undefined) return;
    const approval = this.translator.approval(frame);
    if (approval === undefined) {
      // The UI has no surface for free-form dialogs; cancelling resolves them to omp's default, as `--no-ui` does.
      this.write({ type: "extension_ui_response", id, cancelled: true });
      return;
    }
    this.approvals.set(id, approval);
    // Waiting goes out first: an answer can arrive synchronously from inside the approval emit.
    this.setStatus("waiting");
    this.sink.emit({
      kind: "approval",
      approvalId: id,
      tool: approval.tool,
      summary: approval.summary,
      input: approval.input,
    });
  }

  private prompt(text: string): void {
    const id = this.id("p");
    this.prompts.add(id);
    // While a turn runs omp refuses a bare prompt; `followUp` delivers it once the agent would stop.
    const busy = this.status === "working" || this.status === "waiting";
    this.write({ id, type: "prompt", message: text, ...(busy ? { streamingBehavior: "followUp" } : {}) });
    if (this.status !== "waiting") this.setStatus("working");
  }

  private maybeIdle(): void {
    if (this.status === "working" && this.prompts.size === 0 && this.settled && this.approvals.size === 0) {
      this.setStatus("idle");
    }
  }

  /** Subscription (OAuth) credentials make omp's cost an API-price estimate, not money spent. */
  private async isEstimate(message: Frame): Promise<boolean> {
    const provider = str(message.provider);
    const credentialId = message.credentialId;
    if (provider === undefined || typeof credentialId !== "number") return false;
    let lookup = this.credentials.get(provider);
    if (lookup === undefined) {
      lookup = this.request({ type: "get_logout_accounts", providerId: provider }).then((response) => {
        const types = new Map<number, string>();
        const accounts = isRecord(response?.data) ? response.data.accounts : undefined;
        if (!Array.isArray(accounts)) return types;
        for (const account of accounts) {
          if (
            isRecord(account) &&
            typeof account.credentialId === "number" &&
            typeof account.type === "string"
          ) {
            types.set(account.credentialId, account.type);
          }
        }
        return types;
      });
      this.credentials.set(provider, lookup);
    }
    return (await lookup).get(credentialId) === "oauth";
  }

  private request(command: Frame): Promise<Frame | undefined> {
    if (this.stdinClosed) return Promise.resolve(undefined);
    const id = this.id("r");
    const { promise, resolve } = Promise.withResolvers<Frame | undefined>();
    const timer = setTimeout(() => {
      this.requests.delete(id);
      resolve(undefined);
    }, REQUEST_TIMEOUT_MS);
    this.requests.set(id, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
    this.write({ id, ...command });
    return promise;
  }

  private write(frame: Frame): void {
    const proc = this.proc;
    if (proc === undefined || this.stdinClosed) return;
    try {
      proc.stdin.write(`${JSON.stringify(frame)}\n`);
      // A broken pipe means omp is gone; `supervise` reports the exit.
      void Promise.resolve(proc.stdin.flush()).catch(() => undefined);
    } catch {
      // Same as above: the exit path reports the failure.
    }
  }

  private closeStdin(): void {
    if (this.proc === undefined || this.stdinClosed) return;
    this.stdinClosed = true;
    try {
      void Promise.resolve(this.proc.stdin.end()).catch(() => undefined);
    } catch {
      // Already closed by the exiting process.
    }
  }

  private kill(proc: OmpProcess): void {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    if (process.platform === "win32") {
      // `kill()` ends only omp.exe on Windows; its shells and language servers would be orphaned.
      Bun.spawn(["taskkill", "/pid", String(proc.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
    } else {
      proc.kill("SIGKILL");
    }
  }

  private fail(message: string): void {
    if (this.ended) return;
    this.sink.emit({ kind: "error", message });
    this.status = "failed";
    this.sink.emit({ kind: "status", status: "failed" });
    this.ended = true;
    this.closeStdin();
    if (this.proc !== undefined) this.kill(this.proc);
  }

  private setStatus(status: RunStatus): void {
    if (this.status === status || this.ended || this.stopping !== undefined) return;
    this.status = status;
    this.sink.emit({ kind: "status", status });
  }

  private stderrHint(): string {
    const tail = this.stderrTail.trim();
    return tail === "" ? "" : ` stderr: ${truncate(tail, 1000)}`;
  }

  private id(prefix: string): string {
    this.nextId += 1;
    return `${prefix}${this.nextId}`;
  }
}

/** The omp engine; `command` replaces `omp` (a scripted stand-in in tests). */
export function createOmpEngine(command: readonly string[] = [OMP]): Engine {
  return {
    id: "omp",
    label: "omp",
    async available(): Promise<EngineAvailability> {
      let proc: Subprocess<"ignore", "pipe", "pipe">;
      try {
        proc = Bun.spawn([...command, "--version"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      } catch {
        return { ok: false, reason: `omp was not found. ${INSTALL_HINT}` };
      }
      const timer = setTimeout(() => proc.kill(), VERSION_TIMEOUT_MS);
      const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      clearTimeout(timer);
      if (code !== 0) {
        const detail = oneLine(err || out);
        return {
          ok: false,
          reason: `\`omp --version\` failed with code ${code}${detail === "" ? "" : `: ${detail}`}. ${INSTALL_HINT}`,
        };
      }
      return { ok: true, version: out.trim().replace(/^omp\//, "") };
    },
    start(run: RunStart, sink: RunSink): RunHandle {
      const handle = new OmpRun(run, sink, command);
      handle.start();
      return handle;
    },
  };
}

export const ompEngine: Engine = createOmpEngine();
