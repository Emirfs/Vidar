/**
 * Anthropic's Messages API (`POST /v1/messages`, streamed). Also spoken by OpenRouter and GitHub Copilot for
 * Claude models. Docs: https://docs.anthropic.com/en/api/messages-streaming
 */
import type { AssistantMessageEvent, Message, Tool } from "../messages.ts";
import { effortControls, takesEffortChanges, thinkingFields } from "../thinking.ts";
import {
  cleanHistory,
  forcedTool,
  json,
  num,
  outputBudget,
  record,
  runOnce,
  runStream,
  type StreamHandler,
  sameSource,
  str,
  toolId,
  visibleContent,
  type WireRequest,
} from "./common.ts";

export interface AnthropicRequest extends WireRequest {
  /**
   * A Claude subscription login: Anthropic serves these only to requests shaped like Claude Code's, so the system
   * prompt starts with its identity line and tools that Claude Code also has use its spelling.
   */
  claudeCode?: boolean;
}

export const ANTHROPIC_VERSION = "2023-06-01";
const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
const CLAUDE_CODE_TOOLS = [
  "Bash",
  "Edit",
  "Glob",
  "Grep",
  "LS",
  "MultiEdit",
  "Read",
  "Task",
  "TodoWrite",
  "WebFetch",
  "WebSearch",
  "Write",
];
/**
 * Prompt-cache breakpoints. API keys keep the 5-minute entry (a write costs 1.25×). A Claude subscription
 * login uses the 1-hour entry (a write costs 2×) for a `long` call, as Claude Code and omp do: a chat's next
 * message usually comes more than five minutes later, and a 5-minute entry would have the whole conversation
 * written again for it. A `short` call takes the 5-minute entry everywhere; a `none` call writes nothing.
 */
const CACHE = { type: "ephemeral" } as const;
const CACHE_1H = { type: "ephemeral", ttl: "1h" } as const;
/**
 * How far after the previous call's newest breakpoint the second message breakpoint may sit. Anthropic looks
 * for an earlier cache entry only about 20 blocks back from each breakpoint; 16 leaves room for that "about".
 */
const BREAKPOINT_REACH = 16;

/**
 * The betas a per-message `output_config` needs (ADR 0065): Anthropic's name, and Claude Code's for the same
 * beta on a subscription.
 */
const EFFORT_BETA = "mid-conversation-output-config-2026-07-01";
const CLAUDE_CODE_EFFORT_BETA = "per-turn-control-2026-07-01";

type Block = Record<string, unknown>;
/** A `system` turn is a per-message control: empty, with the thinking level in force from the next turn on. */
interface Turn {
  role: "user" | "assistant" | "system";
  content: Block[];
  output_config?: { effort: string };
}

function wireToolName(name: string, claudeCode: boolean): string {
  if (!claudeCode) return name;
  return CLAUDE_CODE_TOOLS.find((known) => known.toLowerCase() === name.toLowerCase()) ?? name;
}

/** Maps a tool name the model used back to the caller's spelling. */
function callerToolName(name: string, tools: readonly Tool[] | undefined): string {
  return tools?.find((tool) => tool.name.toLowerCase() === name.toLowerCase())?.name ?? name;
}

function userBlocks(content: Parameters<typeof visibleContent>[0], request: AnthropicRequest): Block[] {
  return visibleContent(content, request.model).flatMap((block): Block[] => {
    if (block.type === "image") {
      return [{ type: "image", source: { type: "base64", media_type: block.mimeType, data: block.data } }];
    }
    return block.text.trim() ? [{ type: "text", text: block.text }] : [];
  });
}

function convertMessage(message: Message, request: AnthropicRequest): Turn | undefined {
  const claudeCode = request.claudeCode === true;
  if (message.role === "user") {
    const content = userBlocks(message.content, request);
    return content.length > 0 ? { role: "user", content } : undefined;
  }
  if (message.role === "toolResult") {
    const content = userBlocks(message.content, request);
    return {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: toolId(message.toolCallId),
          content: content.length > 0 ? content : [{ type: "text", text: "(no output)" }],
          is_error: message.isError,
        },
      ],
    };
  }
  const own = sameSource(message, request);
  const content: Block[] = [];
  for (const block of message.content) {
    if (block.type === "thinking") {
      // Reasoning goes back only to the model that signed it; without a signature Anthropic rejects it.
      if (!own || !block.thinkingSignature) continue;
      content.push(
        block.redacted
          ? { type: "redacted_thinking", data: block.thinkingSignature }
          : { type: "thinking", thinking: block.thinking, signature: block.thinkingSignature },
      );
    } else if (block.type === "text") {
      if (block.text.trim()) content.push({ type: "text", text: block.text });
    } else {
      content.push({
        type: "tool_use",
        id: toolId(block.id),
        name: wireToolName(block.name, claudeCode),
        input: block.arguments,
      });
    }
  }
  return content.length > 0 ? { role: "assistant", content } : undefined;
}

/** The cache entry this request's breakpoints ask for; undefined when it writes none. */
function cacheControl(request: AnthropicRequest): Block | undefined {
  const lifetime = request.context.cacheLifetime ?? "long";
  if (lifetime === "none") return undefined;
  return lifetime === "long" && request.claudeCode ? CACHE_1H : CACHE;
}

/**
 * Puts `cache` on the newest block at or before `turns[turn].content[block]` that may carry it, walking back
 * into earlier turns when needed. Thinking is never marked: Anthropic refuses `cache_control` on it.
 */
function markBefore(turns: Turn[], turn: number, block: number, cache: Block): void {
  for (let t = turn; t >= 0; t--) {
    const content = (turns[t] as Turn).content;
    for (let b = t === turn ? Math.min(block, content.length - 1) : content.length - 1; b >= 0; b--) {
      const candidate = content[b] as Block;
      if (candidate.type === "thinking" || candidate.type === "redacted_thinking") continue;
      candidate.cache_control = cache;
      return;
    }
  }
}

/**
 * The two message breakpoints (the tools and the system prompt hold the other two of Anthropic's four), as
 * omp lays them out. The newest turn's: the next call reads everything up to it. The second-newest turn's:
 * in a tool loop the previous call's newest breakpoint ended the turn before it, so this one finds that entry
 * even when the newest turn alone holds more blocks than Anthropic looks back over (many parallel tool
 * results). It moves back to stay within `BREAKPOINT_REACH` blocks of that entry when the turn is longer
 * (many parallel tool calls), and the next call's second breakpoint finds the newest one this call writes.
 */
function markTail(turns: Turn[], cache: Block): void {
  const newest = turns.length - 1;
  if (newest < 0) return;
  markBefore(turns, newest, Number.POSITIVE_INFINITY, cache);
  if (newest < 1) return;
  markBefore(turns, newest - 1, newest < 2 ? Number.POSITIVE_INFINITY : BREAKPOINT_REACH - 1, cache);
}

/** The request body. Exported for tests. */
export function anthropicBody(request: AnthropicRequest): Record<string, unknown> {
  const { context, model } = request;
  const turns: Turn[] = [];
  // The top-level effort stays the conversation's; a later level goes as a control before its message.
  const control = effortControls(request.provider, model, context.thinking);
  for (const message of cleanHistory(context.messages)) {
    const effort = control?.(message);
    if (effort !== undefined) turns.push({ role: "system", content: [], output_config: { effort } });
    const turn = convertMessage(message, request);
    if (!turn) continue;
    const last = turns.at(-1);
    // Consecutive turns of one role merge, e.g. tool results followed by the user's next message.
    if (last?.role === turn.role) last.content.push(...turn.content);
    else turns.push(turn);
  }
  const cache = cacheControl(request);
  // Cache everything up to the newest turn, so the next call of this run reads it back cheaply.
  if (cache) markTail(turns, cache);

  const system: Block[] = [];
  if (request.claudeCode) system.push({ type: "text", text: CLAUDE_CODE_IDENTITY });
  if (context.systemPrompt?.trim()) system.push({ type: "text", text: context.systemPrompt });
  const lastSystem = system.at(-1);
  if (cache && lastSystem) lastSystem.cache_control = cache;

  const tools = (context.tools ?? []).map(
    (tool): Block => ({
      name: wireToolName(tool.name, request.claudeCode === true),
      description: tool.description,
      input_schema: tool.parameters,
      // A call's input arrives as written, not held back until each parameter is whole: the loop can start
      // a read as soon as its call ends. Fixed per model, so the cached tool prefix stays the same bytes.
      ...(model.eagerToolInput === true ? { eager_input_streaming: true } : {}),
    }),
  );
  // The tools come first in the cached prefix: their own breakpoint keeps them when the system prompt changes
  // (a `cd`, another turn profile). Only on Anthropic's own endpoint: relays are not known to accept it there.
  const own = request.provider === "anthropic" || request.claudeCode === true;
  const lastTool = own ? tools.at(-1) : undefined;
  if (cache && lastTool) lastTool.cache_control = cache;

  const maxTokens = outputBudget(model, context);
  const thinking = thinkingFields(request.provider, model, context.thinking, maxTokens);
  const forced = forcedTool(context, thinking);
  return {
    model: model.id,
    max_tokens: maxTokens,
    ...thinking,
    stream: true,
    ...(system.length > 0 ? { system } : {}),
    messages: turns,
    ...(tools.length > 0 ? { tools } : {}),
    ...(forced === undefined
      ? {}
      : { tool_choice: { type: "tool", name: wireToolName(forced, request.claudeCode === true) } }),
  };
}

/** The request's headers; a model that takes per-message effort controls gets their beta on every call. */
function wireHeaders(request: AnthropicRequest, accept: string): Record<string, string> {
  const headers: Record<string, string> = {
    accept,
    "anthropic-version": ANTHROPIC_VERSION,
    ...request.headers,
  };
  if (!takesEffortChanges(request.provider, request.model)) return headers;
  const beta = request.claudeCode ? CLAUDE_CODE_EFFORT_BETA : EFFORT_BETA;
  const betas = headers["anthropic-beta"];
  return { ...headers, "anthropic-beta": betas ? `${betas},${beta}` : beta };
}

const STOP_REASONS: Record<string, "stop" | "length" | "toolUse"> = {
  end_turn: "stop",
  stop_sequence: "stop",
  pause_turn: "stop",
  tool_use: "toolUse",
  max_tokens: "length",
  model_context_window_exceeded: "length",
};

/**
 * A prompt-cache refresh (`context.cacheWarm`): the same request with `max_tokens: 0`, which Anthropic answers
 * at once with usage and no output, refreshing the cached prefix's lifetime for the price of a cache read.
 * It cannot stream, and a request with a fixed thinking budget refuses it.
 */
function warmAnthropic(request: AnthropicRequest, url: string): AsyncIterable<AssistantMessageEvent> {
  const body = { ...anthropicBody(request), max_tokens: 0, stream: false };
  return runOnce(
    { ...request, headers: wireHeaders(request, "application/json") },
    url,
    body,
    (answer, out) => {
      const usage = record(answer.usage);
      const creation = record(usage?.cache_creation);
      out.setUsage({
        input: num(usage?.input_tokens),
        output: num(usage?.output_tokens),
        cacheRead: num(usage?.cache_read_input_tokens),
        cacheWrite: num(usage?.cache_creation_input_tokens),
        cacheWrite1h: num(creation?.ephemeral_1h_input_tokens),
      });
      out.finish("length");
    },
  );
}

export function streamAnthropic(request: AnthropicRequest): AsyncIterable<AssistantMessageEvent> {
  const url = `${request.baseUrl}/v1/messages`;
  if (request.context.cacheWarm) return warmAnthropic(request, url);
  const body = anthropicBody(request);
  return runStream(
    { ...request, headers: wireHeaders(request, "text/event-stream") },
    url,
    body,
    (out): StreamHandler => {
      const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
      let stopReason: string | undefined;
      const readUsage = (usage: Record<string, unknown> | undefined) => {
        if (!usage) return;
        if (usage.input_tokens != null) tokens.input = num(usage.input_tokens);
        if (usage.output_tokens != null) tokens.output = num(usage.output_tokens);
        if (usage.cache_read_input_tokens != null) tokens.cacheRead = num(usage.cache_read_input_tokens);
        if (usage.cache_creation_input_tokens != null)
          tokens.cacheWrite = num(usage.cache_creation_input_tokens);
        const creation = record(usage.cache_creation);
        if (creation?.ephemeral_1h_input_tokens != null)
          tokens.cacheWrite1h = num(creation.ephemeral_1h_input_tokens);
        out.setUsage(tokens);
      };
      return {
        event(event) {
          if (event.event === "ping") return;
          const data = json(event);
          const key = String(data.index ?? "");
          switch (data.type) {
            case "message_start": {
              const message = record(data.message);
              const id = str(message?.id);
              if (id) out.message.responseId = id;
              readUsage(record(message?.usage));
              break;
            }
            case "content_block_start": {
              const block = record(data.content_block);
              if (block?.type === "text") out.text(key, str(block.text) ?? "");
              else if (block?.type === "thinking") {
                const thinking = out.thinking(key, str(block.thinking) ?? "");
                const signature = str(block.signature);
                if (signature) thinking.thinkingSignature = signature;
              } else if (block?.type === "redacted_thinking") {
                const thinking = out.thinking(key, "");
                thinking.redacted = true;
                thinking.thinkingSignature = str(block.data) ?? "";
              } else if (block?.type === "tool_use") {
                out.toolCall(
                  key,
                  str(block.id) ?? key,
                  callerToolName(str(block.name) ?? "", request.context.tools),
                );
              }
              break;
            }
            case "content_block_delta": {
              const delta = record(data.delta);
              if (delta?.type === "text_delta") out.text(key, str(delta.text) ?? "");
              else if (delta?.type === "thinking_delta") out.thinking(key, str(delta.thinking) ?? "");
              else if (delta?.type === "signature_delta") {
                const thinking = out.thinking(key, "");
                thinking.thinkingSignature =
                  (thinking.thinkingSignature ?? "") + (str(delta.signature) ?? "");
              } else if (delta?.type === "input_json_delta")
                out.toolArguments(key, str(delta.partial_json) ?? "");
              break;
            }
            case "content_block_stop":
              out.close(key);
              break;
            case "message_delta":
              stopReason = str(record(data.delta)?.stop_reason) ?? stopReason;
              readUsage(record(data.usage));
              break;
            case "message_stop":
              this.end();
              break;
            case "error":
              out.fail(event.data, false);
              break;
          }
        },
        end() {
          if (stopReason === undefined) {
            out.fail("The Anthropic stream ended before the answer was complete.", false);
          } else if (stopReason === "refusal") {
            out.fail("The model declined to answer (stop reason: refusal).", false);
          } else {
            out.finish(STOP_REASONS[stopReason] ?? (out.hasToolCalls() ? "toolUse" : "stop"));
          }
        },
      };
    },
  );
}
