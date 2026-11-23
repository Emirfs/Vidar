import type { Engine, RunHandle, RunResume, RunSink } from "@cockpit/engines";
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
import {
  type ApprovalDecision,
  CONSULT_ANSWER_CHARS,
  type RunEvent,
  type RunStatus,
} from "@cockpit/protocol";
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
import { closeOpenToolCalls, plainAssistant, toModelMessages } from "./conversation.ts";
import { DEVICE_RULES, type DeviceAccess, deviceTools } from "./devices.ts";
import { ToolError } from "./paths.ts";
import { CONSULT_CALLS, CONSULT_TOOLS, type PeerAccess, peerTools } from "./consult.ts";
import { chatPrompt, consultPrompt, helperPrompt, type PromptContext, systemPrompt } from "./prompt.ts";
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
const MODEL_REF = /^[^/\s]+\/\S+$/;

/** How a session of the loop starts: as a run of the `cockpit` engine, or as a chat. */
export interface AgentStart {
  /** The run or chat id: the providers' session id (prompt caches) and what the ledger files calls under. */
  sessionId: string;
  /** Canonical absolute folder the tools work in; rules and skills are found from it. */
  cwd: string;
  /** `provider/modelId`. */
  model?: string;
  /** A specific account, or undefined for the provider's rotation. */
  accountId?: string;
  /**
   * run: cockpit's coding agent · chat: the chat assistant · consult: a read-only session answering another
   * computer's question (consultation.ts), with read/search tools only.
   */
  mode: "run" | "chat" | "consult";
  /** The first message: the session starts working on it at once. Without it the session starts idle. */
  prompt?: string;
  /** Earlier conversation the session continues, e.g. a chat's after the service restarted. */
  history?: readonly Message[];
  /** The user's ESP devices, offered to the session's own agent through the device_* tools. */
  devices?: DeviceAccess;
  /** Other joined computers the session may consult, through the peer_* tools; only the owner's chats. */
  peers?: PeerAccess;
  /** Added to the system prompt, e.g. which device a device's chat is about. */
  context?: string;
  /** Turns the session had before (a run resumed after its agent was released): turns count on from there. */
  turns?: number;
}

/** A change to the main agent's conversation, reported so a chat can store it and replay it later. */
export type ConversationChange =
  | { kind: "message"; message: Message }
  /** Compaction replaced the whole conversation with `messages`. */
  | { kind: "compacted"; messages: Message[] };

export interface AgentSink extends RunSink {
  /** Text the main agent is writing in the current model call, as it arrives (chats show it live). */
  delta?(text: string): void;
  conversation?(change: ConversationChange): void;
}

export interface AgentHandle extends Required<RunHandle> {
  /**
   * Ends the current turn but keeps the session: open approvals and questions are denied, tools and the
   * model call stop, the part of the answer already written is kept, and the session goes back to idle.
   */
  interrupt(): Promise<void>;
  /** Model and account for the next model calls. */
  setModel(model: string, accountId: string | undefined): void;
  /** Told to the model in front of the user's next message, e.g. what a device did meanwhile. */
  note(text: string): void;
}

/** One conversation the loop drives: the session's own agent, or a helper the `task` tool started. */
interface Agent {
  /** A helper's name, which tags its events; undefined for the session's own agent. */
  name?: string;
  batchId?: string;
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

/** Runs the loop for one session (a run or a chat) until it is stopped. */
export function startAgent(llm: Llm, session: AgentStart, sink: AgentSink): AgentHandle {
  let status: RunStatus = "starting";
  /** The session is ending: nothing is emitted any more. */
  let stopping = false;
  /** The current turn is being ended by `interrupt()`; the session goes on. */
  let interrupting = false;
  const halted = (): boolean => stopping || interrupting;
  /** Replaced after an interrupt: one controller per stretch of work, so the next turn starts unaborted. */
  let abort = new AbortController();
  const approvals = new Map<string, (decision: ApprovalDecision) => void>();
  const questions = new Map<string, (answer: string | undefined) => void>();
  const inbox: string[] = [];
  /** Told to the model in front of the user's next message (e.g. that files were undone). */
  const notes: string[] = [];
  const { cwd } = session;
  const checkpoints = new Checkpoints(cwd);
  const toolContext: ToolContext = {
    root: cwd,
    get signal() {
      return abort.signal;
    },
    beforeWrite: (path) => checkpoints.beforeWrite(path),
  };
  let model = session.model?.trim() ?? "";
  let accountId = session.accountId;
  let lastModel: string | undefined;
  let turn = session.turns ?? 0;
  let skills: readonly Skill[] = [];
  let manualSkills: readonly Skill[] = [];
  let promptContext: Promise<PromptContext> | undefined;
  let windowSize: Promise<number> | undefined;
  let undoing: Promise<unknown> = Promise.resolve();
  /** Text the main agent has written in the current model call; kept as its answer when interrupted. */
  let liveText = "";
  const stoppedOutput = (): string =>
    interrupting ? "The user stopped this turn." : "The turn was stopped.";
  /** Failed or stopped: nothing is emitted any more, and the session takes no more messages. */
  let ended = false;

  const setStatus = (next: RunStatus, detail?: string): void => {
    if (ended || next === status) return;
    status = next;
    sink.emit(detail === undefined ? { kind: "status", status } : { kind: "status", status, detail });
    if (status === "failed") ended = true;
  };

  const emit = (event: RunEvent): void => {
    if (!stopping && !ended) sink.emit(event);
  };

  /** Errors of a helper carry its name: the timeline shows them among the run's own. */
  const report = (agent: Agent, message: string): void =>
    emit({ kind: "error", message: agent.name === undefined ? message : `${agent.name}: ${message}` });

  /** Back to working once nothing waits on the user any more. */
  const resumeIfAnswered = (): void => {
    if (approvals.size === 0 && questions.size === 0 && status === "waiting" && !halted())
      setStatus("working");
  };

  const askApproval = (approvalId: string, call: ToolCall, summary: string, agent: Agent) => {
    const { promise, resolve } = Promise.withResolvers<ApprovalDecision>();
    approvals.set(approvalId, (decision) => {
      if (!approvals.delete(approvalId)) return;
      // Resolved even while stopping, so no approval card outlives its run.
      if (!ended) sink.emit({ kind: "approval_resolved", approvalId, allowed: decision.allow });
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
      if (!ended) {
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
      if (prepared.needsApproval ?? tool.needsApproval) {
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
      if (abort.signal.aborted) return { ok: false, output: stoppedOutput() };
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
   * model visibly makes progress. Batched: raw lines are frames, not characters. A `live` call (the main
   * agent's answer) also streams its text to `sink.delta` and keeps it in `liveText`.
   */
  const forwardDeltas = async (
    call: ModelCall,
    agent: Agent,
    signal: AbortSignal,
    live: boolean,
  ): Promise<void> => {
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
        // After an abort the answer is what was shown so far; late pieces would make it differ.
        if (signal.aborted) break;
        if (event.type === "text_delta" || event.type === "thinking_delta") pending += event.delta;
        else if (event.type === "toolcall_end") pending += `\n[tool call: ${event.toolCall.name}]\n`;
        if (live && event.type === "text_delta") {
          liveText += event.delta;
          sink.delta?.(event.delta);
        }
        if (pending.length > 400 || Date.now() - flushedAt > 500) flush();
      }
    } catch {
      // The call's own result reports failures; this stream is only a progress view.
    }
    flush();
  };

  /**
   * One model call with `context`; undefined when it failed (reported) or the session stops. `live`
   * marks the main agent's answer, whose text streams to the sink.
   */
  const callModel = async (
    agent: Agent,
    context: Context,
    live = false,
  ): Promise<AssistantMessage | undefined> => {
    const switches: string[] = [];
    const { signal } = abort;
    const { promise: aborted, resolve: wake } = Promise.withResolvers<undefined>();
    const onAbort = (): void => wake(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    if (live) liveText = "";
    let call: ModelCall;
    let message: AssistantMessage | undefined;
    try {
      call = llm.call({
        model,
        ...(accountId === undefined ? {} : { accountId }),
        context,
        signal,
        sessionId: session.sessionId,
        onSwitch: (from: Account, to: Account, reason: string) => {
          switches.push(`Account "${from.label}" hit a limit (${reason}); switched to "${to.label}".`);
        },
      });
      void forwardDeltas(call, agent, signal, live);
      // The abort wins even if the provider ignores the signal, so stop() never waits on the network.
      message = await Promise.race([call.result(), aborted]);
    } catch (error) {
      if (!signal.aborted) report(agent, `The model call failed: ${errorMessage(error)}`);
      return undefined;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    if (message === undefined || message.stopReason === "aborted" || halted()) return undefined;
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
        ...(agent.name && agent.batchId ? { helper: { name: agent.name, batchId: agent.batchId } } : {}),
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
    if (agent.name === undefined) sink.conversation?.({ kind: "compacted", messages: [...agent.messages] });
    emit({ kind: "compacted", messages: older.length, tokens, ...tagOf(agent) });
  };

  /** Adds a message to the agent's conversation; the main agent's changes are reported for storage. */
  const keep = (agent: Agent, message: Message): void => {
    agent.messages.push(message);
    if (agent.name === undefined) sink.conversation?.({ kind: "message", message });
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
        if (halted()) return undefined;
      }
      const live = agent.name === undefined;
      const message = await callModel(
        agent,
        {
          systemPrompt: agent.system,
          messages: [...agent.messages],
          tools: agent.tools.map((tool) => tool.definition),
        },
        live,
      );
      if (message === undefined) {
        // A stopped answer stays as far as it got, as plain text: the user saw it, the model should too.
        const partial = liveText.trim();
        if (live && interrupting && partial !== "") keep(agent, plainAssistant(partial, Date.now()));
        return undefined;
      }
      keep(agent, message);
      const tokens = promptTokens(message.usage);
      if (tokens > COMPACT_AT * (await contextWindow())) agent.compactFrom = tokens;
      const text = textOf(message);
      // A helper's text goes back to the agent that started it, not to the user.
      if (text !== "" && agent.name === undefined) emit({ kind: "message", role: "assistant", text });
      // Partial output is visible to the user in the main conversation, never a completed prerequisite.
      if (!live && message.stopReason === "length")
        throw new Error("The helper hit its output limit before completing the assignment.");
      const toolCalls = message.content.filter((block): block is ToolCall => block.type === "toolCall");
      if (toolCalls.length === 0) {
        if (message.stopReason === "length") {
          report(agent, "The model hit its output limit; its answer may be cut off.");
        }
        return text;
      }
      for (const call of toolCalls) {
        keep(agent, await executeToolCall(agent, call));
        if (halted()) return undefined;
      }
    }
    report(
      agent,
      agent.name === undefined
        ? `Stopped after ${agent.maxCalls} model calls in one turn. Send a follow-up to let it continue.`
        : `Stopped after ${agent.maxCalls} model calls without an answer.`,
    );
    return undefined;
  };

  /** Rules and skills of the folder, found once per session. */
  const prepare = (): Promise<PromptContext> => {
    promptContext ??= Promise.all([findRules(cwd), findSkills(skillRoots(cwd))]).then(([rules, found]) => {
      manualSkills = found.filter((skill) => skill.manual);
      skills = found.filter((skill) => !skill.manual);
      return { rules, skills };
    });
    return promptContext;
  };

  const loadSkill = skillTool(() => skills);
  const explicitSkill = skillTool(() => manualSkills);
  const helperTools = {
    read: [...TOOLS.filter((tool) => !tool.needsApproval), loadSkill],
    write: [...TOOLS, loadSkill],
  };

  const runHelper = async (task: HelperTask, write: boolean, batchId: string): Promise<string> => {
    const available = write ? helperTools.write : helperTools.read;
    const requested = task.tools && new Set(task.tools);
    const tools = requested ? available.filter((tool) => requested.has(tool.definition.name)) : available;
    if (requested && tools.length !== requested.size)
      throw new Error(
        `Unavailable helper tool. Allowed: ${available.map((tool) => tool.definition.name).join(", ")}.`,
      );
    const context = await prepare();
    const helper: Agent = {
      name: task.name,
      batchId,
      system: helperPrompt(
        cwd,
        new Date(),
        tools.includes(loadSkill) ? context : { rules: context.rules, skills: [] },
        {
          name: task.name,
          access: tools.length === 0 ? "none" : tools.some((tool) => tool.needsApproval) ? "write" : "read",
        },
      ),
      messages: [{ role: "user", content: task.prompt, timestamp: Date.now() }],
      tools,
      maxCalls: MAX_HELPER_CALLS,
    };
    const answer = await runTurn(helper);
    if (halted()) throw new Error(stoppedOutput());
    if (!answer) throw new Error("The helper stopped without an answer (see the run's errors).");
    return answer;
  };

  const todo = createTodo((items) => emit({ kind: "todo", items: [...items] }));
  const consulting = session.mode === "consult";
  const main: Agent = {
    system: "",
    messages: [...(session.history ?? [])],
    // An answering session gets read/search tools only: never a consult tool, so it cannot ask in turn.
    tools: consulting
      ? TOOLS.filter((tool) => CONSULT_TOOLS.includes(tool.definition.name))
      : [
          ...TOOLS,
          ...(session.devices ? deviceTools(session.devices) : []),
          ...(session.peers ? peerTools(session.peers) : []),
          todo.tool,
          askTool(askQuestion),
          taskTool(runHelper, emit),
          loadSkill,
        ],
    maxCalls: consulting ? CONSULT_CALLS : MAX_CALLS_PER_TURN,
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
      if (main.system === "") {
        const base = consulting
          ? consultPrompt(cwd, new Date(), context, CONSULT_ANSWER_CHARS)
          : (session.mode === "chat" ? chatPrompt : systemPrompt)(cwd, new Date(), context);
        main.system = [
          base,
          ...(session.devices ? DEVICE_RULES : []),
          ...(session.context ? ["", session.context] : []),
        ].join("\n");
      }
      for (let text = inbox.shift(); text !== undefined && !halted(); text = inbox.shift()) {
        turn++;
        const name = consulting ? undefined : /^\/([a-z\d][\w-]*)(?:\s|$)/i.exec(text)?.[1];
        if (name && manualSkills.some((skill) => skill.name === name)) {
          const loaded = await (await explicitSkill.prepare({ name }, toolContext)).run();
          if (!loaded.ok) throw new Error(loaded.output);
          notes.push(`User-invoked workflow /${name}:\n${loaded.output}`);
        }
        const content = notes.length > 0 ? `${notes.splice(0).join("\n")}\n\n${text}` : text;
        // A turn stopped mid-tools (or a replayed history) may leave calls without results.
        main.messages = closeOpenToolCalls(main.messages);
        keep(main, { role: "user", content, timestamp: Date.now() });
        try {
          await runTurn(main);
        } finally {
          await closeTurn();
        }
      }
      if (!halted()) setStatus("idle");
    } catch (error) {
      if (!stopping) {
        emit({ kind: "error", message: errorMessage(error) });
        setStatus("failed", errorMessage(error));
      }
    }
  };

  sink.emit({ kind: "status", status });
  let modelOk = MODEL_REF.test(model);
  if (!modelOk) {
    const message =
      model === ""
        ? "The cockpit engine needs a model: pick one as provider/model, e.g. anthropic/claude-sonnet-4-5."
        : `"${model}" is not a model reference; use provider/model, e.g. anthropic/claude-sonnet-4-5.`;
    sink.emit({ kind: "error", message });
    setStatus("failed", message);
  } else if (session.prompt === undefined) {
    setStatus("idle");
  } else {
    inbox.push(session.prompt);
    setStatus("working");
    driving = drive();
  }

  return {
    send(text) {
      if (stopping || ended || !modelOk) return;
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
    async interrupt() {
      if (ended || stopping || interrupting || status === "idle") {
        await driving;
        return;
      }
      interrupting = true;
      inbox.length = 0;
      for (const settle of [...approvals.values()]) {
        settle({ allow: false, message: "The user stopped this turn." });
      }
      for (const settle of [...questions.values()]) settle(undefined);
      abort.abort();
      await driving;
      abort = new AbortController();
      interrupting = false;
      setStatus("idle");
    },
    setModel(next, nextAccount) {
      model = next.trim();
      accountId = nextAccount;
      modelOk = MODEL_REF.test(model);
      windowSize = undefined;
    },
    note(text) {
      notes.push(text);
    },
    async stop() {
      if (ended || stopping) {
        await driving;
        return;
      }
      stopping = true;
      for (const settle of [...approvals.values()])
        settle({ allow: false, message: "The turn was stopped." });
      for (const settle of [...questions.values()]) settle(undefined);
      abort.abort();
      await driving;
      ended = true;
      stopping = false;
    },
  };
}

/**
 * The conversation a resumed run goes on with: the changes its agent reported (`sink.context`), or for a
 * run from before those were kept, its messages as plain text.
 */
function resumedHistory(resume: RunResume | undefined): Message[] {
  if (resume === undefined) return [];
  if (resume.context.length > 0) {
    return toModelMessages(resume.context.map((payload) => ({ role: "context", text: "", at: "", payload })));
  }
  const at = new Date().toISOString();
  return toModelMessages(resume.transcript.map((message) => ({ ...message, at })));
}

export function createCockpitEngine(llm: Llm): Engine {
  return {
    id: "cockpit",
    label: "cockpit",
    // Accounts are checked per model call; a run without a usable account reports it as an error.
    available: async () => ({ ok: true }),
    start: (run, sink) =>
      startAgent(
        llm,
        {
          sessionId: run.runId,
          cwd: run.cwd,
          model: run.model,
          accountId: run.accountId,
          mode: "run",
          prompt: run.prompt,
          history: resumedHistory(run.resume),
          turns: run.resume?.turns ?? 0,
        },
        {
          emit: (event) => sink.emit(event),
          raw: (line) => sink.raw(line),
          // The service stores the conversation for the run, so a later agent can go on with it.
          conversation: (change) => sink.context?.(change),
        },
      ),
  };
}
