import type { Engine, RunHandle, RunSink, RunStart } from "@cockpit/engines";
import type { Account, Llm, ModelCall } from "@cockpit/llm";
import { type ApprovalDecision, FINAL_STATUSES, type RunEvent, type RunStatus } from "@cockpit/protocol";
import {
  type AssistantMessage,
  type Message,
  type ToolCall,
  type ToolResultMessage,
  validateToolArguments,
} from "@earendil-works/pi-ai";
import { ToolError } from "./paths.ts";
import { systemPrompt } from "./prompt.ts";
import { type HarnessTool, TOOLS, type ToolContext, type ToolOutcome } from "./tools.ts";

/** Model calls one turn may make before the loop gives the turn back to the user. */
export const MAX_CALLS_PER_TURN = 60;
const EVENT_OUTPUT_CHARS = 4096;

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… [${text.length - limit} more characters]`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function textOf(message: AssistantMessage): string {
  return message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
}

function start(llm: Llm, run: RunStart, sink: RunSink): RunHandle {
  let status: RunStatus = "starting";
  let stopping = false;
  const abort = new AbortController();
  const approvals = new Map<string, (decision: ApprovalDecision) => void>();
  const inbox: string[] = [];
  const messages: Message[] = [];
  const toolContext: ToolContext = { root: run.cwd, signal: abort.signal };
  let lastModel: string | undefined;

  const isFinal = (): boolean => FINAL_STATUSES.includes(status);

  const setStatus = (next: RunStatus, detail?: string): void => {
    if (isFinal() || next === status) return;
    status = next;
    sink.emit(detail === undefined ? { kind: "status", status } : { kind: "status", status, detail });
  };

  const emit = (event: RunEvent): void => {
    if (!stopping && !isFinal()) sink.emit(event);
  };

  const askApproval = (approvalId: string, tool: string, summary: string, input: unknown) => {
    const { promise, resolve } = Promise.withResolvers<ApprovalDecision>();
    approvals.set(approvalId, (decision) => {
      if (!approvals.delete(approvalId)) return;
      // Resolved even while stopping, so no approval card outlives its run.
      if (!isFinal()) sink.emit({ kind: "approval_resolved", approvalId, allowed: decision.allow });
      if (approvals.size === 0 && status === "waiting" && !stopping) setStatus("working");
      resolve(decision);
    });
    // Waiting goes out first: an answer can arrive synchronously from inside the approval emit.
    setStatus("waiting");
    emit({ kind: "approval", approvalId, tool, summary, input });
    return promise;
  };

  const runTool = async (tool: HarnessTool, call: ToolCall): Promise<ToolOutcome> => {
    try {
      const args: Record<string, unknown> = validateToolArguments(tool.definition, call);
      const prepared = await tool.prepare(args, toolContext);
      if (tool.needsApproval) {
        const decision = await askApproval(call.id, call.name, prepared.summary, call.arguments);
        if (!decision.allow) {
          const reason = decision.message?.trim();
          return {
            ok: false,
            output:
              reason === undefined || reason === ""
                ? "The user denied this action."
                : `The user denied this action and said: ${reason}`,
          };
        }
      }
      if (abort.signal.aborted) return { ok: false, output: "The run was stopped." };
      return await prepared.run();
    } catch (error) {
      // Unexpected failures (I/O, validation) go back to the model too: it can often recover.
      return {
        ok: false,
        output: error instanceof ToolError ? error.message : `Error: ${errorMessage(error)}`,
      };
    }
  };

  const executeToolCall = async (call: ToolCall): Promise<ToolResultMessage> => {
    emit({ kind: "tool_call", callId: call.id, name: call.name, input: call.arguments });
    const tool = TOOLS.find((candidate) => candidate.definition.name === call.name);
    const outcome: ToolOutcome =
      tool === undefined
        ? {
            ok: false,
            output: `There is no tool named "${call.name}". Available: ${TOOLS.map((t) => t.definition.name).join(", ")}.`,
          }
        : await runTool(tool, call);
    emit({
      kind: "tool_result",
      callId: call.id,
      ok: outcome.ok,
      output: truncate(outcome.output, EVENT_OUTPUT_CHARS),
    });
    return {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text", text: outcome.output }],
      isError: !outcome.ok,
      timestamp: Date.now(),
    };
  };

  /**
   * Streams what the model is writing (text, thinking) to the raw drawer while the call runs, so a slow
   * model visibly makes progress. Batched: raw lines are frames, not characters.
   */
  const forwardDeltas = async (call: ModelCall): Promise<void> => {
    let pending = "";
    let flushedAt = Date.now();
    const flush = () => {
      if (pending) sink.raw(pending);
      pending = "";
      flushedAt = Date.now();
    };
    try {
      for await (const event of call.events) {
        if (event.type === "text_delta" || event.type === "thinking_delta") pending += event.delta;
        else if (event.type === "toolcall_end") pending += `\n[tool call: ${event.toolCall.name}]\n`;
        if (pending.length > 400 || Date.now() - flushedAt > 500) flush();
      }
    } catch {
      // The call's own result reports failures; this stream is only a progress view.
    }
    flush();
  };

  /** One model call; undefined when the turn must end (error, abort). */
  const callModel = async (model: string, system: string): Promise<AssistantMessage | undefined> => {
    const switches: string[] = [];
    const { promise: aborted, resolve: wake } = Promise.withResolvers<undefined>();
    const onAbort = (): void => wake(undefined);
    abort.signal.addEventListener("abort", onAbort, { once: true });
    if (abort.signal.aborted) onAbort();
    let call: ModelCall;
    let message: AssistantMessage | undefined;
    try {
      call = llm.call({
        model,
        ...(run.accountId === undefined ? {} : { accountId: run.accountId }),
        context: {
          systemPrompt: system,
          messages: [...messages],
          tools: TOOLS.map((tool) => tool.definition),
        },
        signal: abort.signal,
        sessionId: run.runId,
        onSwitch: (from: Account, to: Account, reason: string) => {
          switches.push(`Account "${from.label}" hit a limit (${reason}); switched to "${to.label}".`);
        },
      });
      void forwardDeltas(call);
      // The abort wins even if the provider ignores the signal, so stop() never waits on the network.
      message = await Promise.race([call.result(), aborted]);
    } catch (error) {
      if (!abort.signal.aborted)
        emit({ kind: "error", message: `The model call failed: ${errorMessage(error)}` });
      return undefined;
    } finally {
      abort.signal.removeEventListener("abort", onAbort);
    }
    if (message === undefined || message.stopReason === "aborted" || stopping) return undefined;
    sink.raw(JSON.stringify(message));

    const account = call.account();
    const current = `${message.provider}/${message.model}|${account?.id ?? ""}`;
    if (current !== lastModel) {
      lastModel = current;
      const reason =
        switches.length > 0
          ? switches.join(" ")
          : account === undefined
            ? undefined
            : `Account "${account.label}".`;
      emit({
        kind: "model",
        model: message.model,
        provider: message.provider,
        ...(reason === undefined ? {} : { reason }),
      });
    }
    const { usage } = message;
    if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0 || usage.cost.total > 0) {
      emit({
        kind: "usage",
        model: message.model,
        provider: message.provider,
        inputTokens: usage.input,
        outputTokens: usage.output,
        cacheReadTokens: usage.cacheRead,
        cacheWriteTokens: usage.cacheWrite,
        costUsd: usage.cost.total,
        costIsEstimate: account?.kind === "oauth",
      });
    }
    if (message.stopReason === "error") {
      emit({ kind: "error", message: message.errorMessage ?? "The model call failed." });
      return undefined;
    }
    return message;
  };

  /** Model calls and tool calls until the model answers without tools, an error, the cap, or stop. */
  const runTurn = async (model: string, system: string): Promise<void> => {
    for (let calls = 0; calls < MAX_CALLS_PER_TURN; calls++) {
      const message = await callModel(model, system);
      if (message === undefined) return;
      messages.push(message);
      const text = textOf(message);
      if (text !== "") emit({ kind: "message", role: "assistant", text });
      const toolCalls = message.content.filter((block): block is ToolCall => block.type === "toolCall");
      if (toolCalls.length === 0) {
        if (message.stopReason === "length") {
          emit({ kind: "error", message: "The model hit its output limit; its answer may be cut off." });
        }
        return;
      }
      for (const call of toolCalls) {
        messages.push(await executeToolCall(call));
        if (stopping) return;
      }
    }
    emit({
      kind: "error",
      message: `Stopped after ${MAX_CALLS_PER_TURN} model calls in one turn. Send a follow-up to let it continue.`,
    });
  };

  let driving: Promise<void> = Promise.resolve();
  let systemText: Promise<string> | undefined;

  const drive = async (model: string): Promise<void> => {
    try {
      systemText ??= systemPrompt(run.cwd, new Date());
      const system = await systemText;
      for (let text = inbox.shift(); text !== undefined && !stopping; text = inbox.shift()) {
        messages.push({ role: "user", content: text, timestamp: Date.now() });
        await runTurn(model, system);
      }
      if (!stopping) setStatus("idle");
    } catch (error) {
      if (!stopping) {
        emit({ kind: "error", message: errorMessage(error) });
        setStatus("failed", errorMessage(error));
      }
    }
  };

  sink.emit({ kind: "status", status });
  const model = run.model?.trim();
  if (model === undefined || !/^[^/\s]+\/\S+$/.test(model)) {
    const message =
      model === undefined || model === ""
        ? "The cockpit engine needs a model: pick one as provider/model, e.g. anthropic/claude-sonnet-4-5."
        : `"${model}" is not a model reference; use provider/model, e.g. anthropic/claude-sonnet-4-5.`;
    sink.emit({ kind: "error", message });
    setStatus("failed", message);
  } else {
    inbox.push(run.prompt);
    setStatus("working");
    driving = drive(model);
  }

  return {
    send(text) {
      if (stopping || isFinal() || model === undefined) return;
      inbox.push(text);
      // While working the text waits in the inbox; the running drive picks it up after the turn.
      if (status === "idle") {
        setStatus("working");
        driving = drive(model);
      }
    },
    answer(approvalId, decision) {
      approvals.get(approvalId)?.(decision);
    },
    async stop() {
      if (isFinal() || stopping) {
        await driving;
        return;
      }
      stopping = true;
      const final: RunStatus = status === "idle" ? "done" : "cancelled";
      for (const settle of [...approvals.values()]) settle({ allow: false, message: "The run was stopped." });
      abort.abort();
      await driving;
      stopping = false;
      setStatus(final);
    },
  };
}

export function createCockpitEngine(llm: Llm): Engine {
  return {
    id: "cockpit",
    label: "cockpit",
    // Accounts are checked per model call; a run without a usable account reports it as an error.
    available: async () => ({ ok: true }),
    start: (run, sink) => start(llm, run, sink),
  };
}
