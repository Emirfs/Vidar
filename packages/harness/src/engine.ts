import type { Engine, RunHandle, RunSink, RunStart } from "@cockpit/engines";
import type {
  Account,
  AssistantMessage,
  Context,
  Llm,
  Message,
  ModelCall,
  ToolCall,
  ToolResultMessage,
} from "@cockpit/llm";
import { type ApprovalDecision, FINAL_STATUSES, type RunEvent, type RunStatus } from "@cockpit/protocol";
import { Checkpoints } from "./checkpoints.ts";
import {
  COMPACT_AT,
  compactedMessages,
  compactionCut,
  DEFAULT_CONTEXT_WINDOW,
  KEEP_SHARE,
  promptTokens,
  SUMMARY_SYSTEM_PROMPT,
  summaryRequest,
  transcript,
} from "./compaction.ts";
import { findRules, findSkills, type Skill, skillRoots, skillTool } from "./context.ts";
import { ToolError } from "./paths.ts";
import { helperPrompt, type PromptContext, systemPrompt } from "./prompt.ts";
import { askTool, type Question } from "./questions.ts";
import { type HelperTask, taskTool } from "./subagents.ts";
import { createTodo, renderTodo } from "./todo.ts";
import type { HarnessTool, ToolContext, ToolOutcome } from "./tools.ts";
import { TOOLS } from "./toolset.ts";
import { validateArguments } from "./validate.ts";

/** Model calls one turn may make before the loop gives the turn back to the user. */
export const MAX_CALLS_PER_TURN = 60;
/** Model calls one helper agent may make before it must stop. */
export const MAX_HELPER_CALLS = 40;
const EVENT_OUTPUT_CHARS = 4096;

/** One conversation the loop drives: the run's own agent, or a helper the `task` tool started. */
interface Agent {
  /** A helper's name, which tags its events; undefined for the run's own agent. */
  name?: string;
  system: string;
  messages: Message[];
  tools: readonly HarnessTool[];
  maxCalls: number;
  /** Prompt tokens of the last call when they passed the compaction threshold; the next call compacts first. */
  compactFrom?: number;
}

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

/** Fields that mark an event as caused by a helper agent. */
function tagOf(agent: Agent): { agent?: string } {
  return agent.name === undefined ? {} : { agent: agent.name };
}

function start(llm: Llm, run: RunStart, sink: RunSink): RunHandle {
  let status: RunStatus = "starting";
  let stopping = false;
  const abort = new AbortController();
  const approvals = new Map<string, (decision: ApprovalDecision) => void>();
  const questions = new Map<string, (answer: string | undefined) => void>();
  const inbox: string[] = [];
  /** Told to the model in front of the user's next message (e.g. that files were undone). */
  const notes: string[] = [];
  const checkpoints = new Checkpoints(run.cwd);
  const toolContext: ToolContext = {
    root: run.cwd,
    signal: abort.signal,
    beforeWrite: (path) => checkpoints.beforeWrite(path),
  };
  const model = run.model?.trim() ?? "";
  let lastModel: string | undefined;
  let turn = 0;
  let skills: readonly Skill[] = [];
  let promptContext: Promise<PromptContext> | undefined;
  let windowSize: Promise<number> | undefined;
  let undoing: Promise<unknown> = Promise.resolve();

  const isFinal = (): boolean => FINAL_STATUSES.includes(status);

  const setStatus = (next: RunStatus, detail?: string): void => {
    if (isFinal() || next === status) return;
    status = next;
    sink.emit(detail === undefined ? { kind: "status", status } : { kind: "status", status, detail });
  };

  const emit = (event: RunEvent): void => {
    if (!stopping && !isFinal()) sink.emit(event);
  };

  /** Errors of a helper carry its name: the timeline shows them among the run's own. */
  const report = (agent: Agent, message: string): void =>
    emit({ kind: "error", message: agent.name === undefined ? message : `${agent.name}: ${message}` });

  /** Back to working once nothing waits on the user any more. */
  const resumeIfAnswered = (): void => {
    if (approvals.size === 0 && questions.size === 0 && status === "waiting" && !stopping)
      setStatus("working");
  };

  const askApproval = (approvalId: string, call: ToolCall, summary: string, agent: Agent) => {
    const { promise, resolve } = Promise.withResolvers<ApprovalDecision>();
    approvals.set(approvalId, (decision) => {
      if (!approvals.delete(approvalId)) return;
      // Resolved even while stopping, so no approval card outlives its run.
      if (!isFinal()) sink.emit({ kind: "approval_resolved", approvalId, allowed: decision.allow });
      resumeIfAnswered();
      resolve(decision);
    });
    // Waiting goes out first: an answer can arrive synchronously from inside the approval emit.
    setStatus("waiting");
    emit({ kind: "approval", approvalId, tool: call.name, summary, input: call.arguments, ...tagOf(agent) });
    return promise;
  };

  const askQuestion = ({ question, options, allowText }: Question): Promise<string | undefined> => {
    const questionId = crypto.randomUUID();
    const { promise, resolve } = Promise.withResolvers<string | undefined>();
    questions.set(questionId, (answer) => {
      if (!questions.delete(questionId)) return;
      if (!isFinal()) {
        sink.emit({ kind: "question_answered", questionId, ...(answer === undefined ? {} : { answer }) });
      }
      resumeIfAnswered();
      resolve(answer);
    });
    setStatus("waiting");
    emit({ kind: "question", questionId, question, options, allowText });
    return promise;
  };

  const runTool = async (
    agent: Agent,
    tool: HarnessTool,
    call: ToolCall,
    id: string,
  ): Promise<ToolOutcome> => {
    try {
      const args: Record<string, unknown> = validateArguments(tool.definition, call);
      const prepared = await tool.prepare(args, toolContext);
      if (tool.needsApproval) {
        const decision = await askApproval(id, call, prepared.summary, agent);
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

  const executeToolCall = async (agent: Agent, call: ToolCall): Promise<ToolResultMessage> => {
    // Helpers' calls get their name in front: two helpers' providers may hand out the same call ids.
    const id = agent.name === undefined ? call.id : `${agent.name}:${call.id}`;
    emit({ kind: "tool_call", callId: id, name: call.name, input: call.arguments, ...tagOf(agent) });
    const tool = agent.tools.find((candidate) => candidate.definition.name === call.name);
    const outcome: ToolOutcome =
      tool === undefined
        ? {
            ok: false,
            output: `There is no tool named "${call.name}". Available: ${agent.tools.map((t) => t.definition.name).join(", ")}.`,
          }
        : await runTool(agent, tool, call, id);
    emit({
      kind: "tool_result",
      callId: id,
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
  const forwardDeltas = async (call: ModelCall, agent: Agent): Promise<void> => {
    const prefix = agent.name === undefined ? "" : `[${agent.name}] `;
    let pending = "";
    let flushedAt = Date.now();
    const flush = () => {
      if (pending) sink.raw(prefix + pending);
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

  /** One model call with `context`; undefined when it failed (reported) or the run stops. */
  const callModel = async (agent: Agent, context: Context): Promise<AssistantMessage | undefined> => {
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
        context,
        signal: abort.signal,
        sessionId: run.runId,
        onSwitch: (from: Account, to: Account, reason: string) => {
          switches.push(`Account "${from.label}" hit a limit (${reason}); switched to "${to.label}".`);
        },
      });
      void forwardDeltas(call, agent);
      // The abort wins even if the provider ignores the signal, so stop() never waits on the network.
      message = await Promise.race([call.result(), aborted]);
    } catch (error) {
      if (!abort.signal.aborted) report(agent, `The model call failed: ${errorMessage(error)}`);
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
      report(agent, message.errorMessage ?? "The model call failed.");
      return undefined;
    }
    return message;
  };

  /** The model's context window, from the model list once per run. */
  const contextWindow = (): Promise<number> => {
    windowSize ??= llm
      .models()
      .then((models) => models.find((info) => info.ref === model)?.contextWindow ?? DEFAULT_CONTEXT_WINDOW)
      .catch(() => DEFAULT_CONTEXT_WINDOW);
    return windowSize;
  };

  /** Replaces the agent's older messages with a summary the model writes; on failure the conversation stays. */
  const compact = async (agent: Agent, tokens: number): Promise<void> => {
    const window = await contextWindow();
    const cut = compactionCut(agent.messages, window * KEEP_SHARE);
    if (cut === undefined) return;
    const older = agent.messages.slice(0, cut);
    const answer = await callModel(agent, {
      systemPrompt: SUMMARY_SYSTEM_PROMPT,
      // About four characters per token: the transcript may fill half the window.
      messages: [
        { role: "user", content: summaryRequest(transcript(older, window * 2)), timestamp: Date.now() },
      ],
    });
    if (answer === undefined) return;
    const summary = textOf(answer);
    if (summary === "") {
      report(agent, "The summary for compaction came back empty; the conversation goes on uncompacted.");
      return;
    }
    const plan = agent.name === undefined && todo.items().length > 0 ? renderTodo(todo.items()) : undefined;
    agent.messages = compactedMessages(summary, older, agent.messages.slice(cut), plan);
    emit({ kind: "compacted", messages: older.length, tokens, ...tagOf(agent) });
  };

  /**
   * Model calls and tool calls until the model answers without tools, an error, the cap, or stop.
   * Returns the final answer's text; undefined when the turn ended without one.
   */
  const runTurn = async (agent: Agent): Promise<string | undefined> => {
    for (let calls = 0; calls < agent.maxCalls; calls++) {
      if (agent.compactFrom !== undefined) {
        const tokens = agent.compactFrom;
        agent.compactFrom = undefined;
        await compact(agent, tokens);
        if (stopping) return undefined;
      }
      const message = await callModel(agent, {
        systemPrompt: agent.system,
        messages: [...agent.messages],
        tools: agent.tools.map((tool) => tool.definition),
      });
      if (message === undefined) return undefined;
      agent.messages.push(message);
      const tokens = promptTokens(message.usage);
      if (tokens > COMPACT_AT * (await contextWindow())) agent.compactFrom = tokens;
      const text = textOf(message);
      // A helper's text goes back to the agent that started it, not to the user.
      if (text !== "" && agent.name === undefined) emit({ kind: "message", role: "assistant", text });
      const toolCalls = message.content.filter((block): block is ToolCall => block.type === "toolCall");
      if (toolCalls.length === 0) {
        if (message.stopReason === "length") {
          report(agent, "The model hit its output limit; its answer may be cut off.");
        }
        return text;
      }
      for (const call of toolCalls) {
        agent.messages.push(await executeToolCall(agent, call));
        if (stopping) return undefined;
      }
    }
    report(
      agent,
      agent.name === undefined
        ? `Stopped after ${MAX_CALLS_PER_TURN} model calls in one turn. Send a follow-up to let it continue.`
        : `Stopped after ${MAX_HELPER_CALLS} model calls without an answer.`,
    );
    return undefined;
  };

  /** Rules and skills of the folder, found once per run. */
  const prepare = (): Promise<PromptContext> => {
    promptContext ??= Promise.all([findRules(run.cwd), findSkills(skillRoots(run.cwd))]).then(
      ([rules, found]) => {
        skills = found;
        return { rules, skills: found };
      },
    );
    return promptContext;
  };

  const loadSkill = skillTool(() => skills);
  const helperTools = {
    read: [...TOOLS.filter((tool) => !tool.needsApproval), loadSkill],
    write: [...TOOLS, loadSkill],
  };

  const runHelper = async (task: HelperTask, write: boolean): Promise<string> => {
    const helper: Agent = {
      name: task.name,
      system: helperPrompt(run.cwd, new Date(), await prepare(), { name: task.name, write }),
      messages: [{ role: "user", content: task.prompt, timestamp: Date.now() }],
      tools: write ? helperTools.write : helperTools.read,
      maxCalls: MAX_HELPER_CALLS,
    };
    const answer = await runTurn(helper);
    if (stopping) return "The run was stopped.";
    if (answer === undefined) return "The helper stopped without an answer (see the run's errors).";
    return answer === "" ? "The helper ended without writing an answer." : answer;
  };

  const todo = createTodo((items) => emit({ kind: "todo", items: [...items] }));
  const main: Agent = {
    system: "",
    messages: [],
    tools: [...TOOLS, todo.tool, askTool(askQuestion), taskTool(runHelper), loadSkill],
    maxCalls: MAX_CALLS_PER_TURN,
  };

  /** Ends a turn: when it changed files, its checkpoint goes out so the user can undo them. */
  const closeTurn = async (): Promise<void> => {
    const checkpoint = await checkpoints.endTurn(turn);
    if (checkpoint === undefined) return;
    emit({
      kind: "checkpoint",
      checkpointId: checkpoint.id,
      turn: checkpoint.turn,
      files: checkpoint.files.map(({ path, change }) => ({ path, change })),
    });
  };

  let driving: Promise<void> = Promise.resolve();

  const drive = async (): Promise<void> => {
    try {
      // A message sent right after an undo must see the restored files.
      await undoing;
      const context = await prepare();
      if (main.system === "") main.system = systemPrompt(run.cwd, new Date(), context);
      for (let text = inbox.shift(); text !== undefined && !stopping; text = inbox.shift()) {
        turn++;
        const content = notes.length > 0 ? `${notes.splice(0).join("\n")}\n\n${text}` : text;
        main.messages.push({ role: "user", content, timestamp: Date.now() });
        try {
          await runTurn(main);
        } finally {
          await closeTurn();
        }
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
  const modelOk = /^[^/\s]+\/\S+$/.test(model);
  if (!modelOk) {
    const message =
      model === ""
        ? "The cockpit engine needs a model: pick one as provider/model, e.g. anthropic/claude-sonnet-4-5."
        : `"${model}" is not a model reference; use provider/model, e.g. anthropic/claude-sonnet-4-5.`;
    sink.emit({ kind: "error", message });
    setStatus("failed", message);
  } else {
    inbox.push(run.prompt);
    setStatus("working");
    driving = drive();
  }

  return {
    send(text) {
      if (stopping || isFinal() || !modelOk) return;
      inbox.push(text);
      // While working the text waits in the inbox; the running drive picks it up after the turn.
      if (status === "idle") {
        setStatus("working");
        driving = drive();
      }
    },
    answer(approvalId, decision) {
      approvals.get(approvalId)?.(decision);
    },
    reply(questionId, answer) {
      questions.get(questionId)?.(answer);
    },
    async undo(checkpointId) {
      if (status !== "idle")
        throw new Error("Changes can be undone only once the agent has finished its turn.");
      const undoingNow = checkpoints.undo(checkpointId);
      undoing = undoingNow.catch(() => undefined);
      const undone = await undoingNow;
      for (const checkpoint of undone) emit({ kind: "checkpoint_undone", checkpointId: checkpoint.id });
      const files = [...new Set(undone.flatMap((checkpoint) => checkpoint.files.map((file) => file.path)))];
      notes.push(
        `[The user undid your earlier file changes: ${files.join(", ")} are back as they were before. ` +
          "Read them again before relying on what you saw.]",
      );
    },
    async stop() {
      if (isFinal() || stopping) {
        await driving;
        return;
      }
      stopping = true;
      const final: RunStatus = status === "idle" ? "done" : "cancelled";
      for (const settle of [...approvals.values()]) settle({ allow: false, message: "The run was stopped." });
      for (const settle of [...questions.values()]) settle(undefined);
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
