/**
 * OpenAI-compatible Chat Completions (`POST /chat/completions`, streamed). Spoken by OpenRouter, DeepSeek,
 * Moonshot, Kimi, GitHub Copilot (for some models) and local servers such as Ollama and LM Studio.
 * Docs: https://platform.openai.com/docs/api-reference/chat-streaming
 */
import type { AssistantMessageEvent, Message } from "../messages.ts";
import { thinkingFields } from "../thinking.ts";
import {
  cleanHistory,
  forcedTool,
  json,
  num,
  outputBudget,
  record,
  runStream,
  type StreamHandler,
  sameSource,
  str,
  textOf,
  toolId,
  visibleContent,
  type WireRequest,
} from "./common.ts";

export interface CompletionsRequest extends WireRequest {
  /**
   * Send the model's earlier reasoning back as `reasoning_content` on assistant messages. DeepSeek, Moonshot and
   * Kimi require it when a thinking model calls tools.
   */
  replayReasoning?: boolean;
}

type WireMessage = Record<string, unknown>;

function contentParts(content: Parameters<typeof visibleContent>[0], request: CompletionsRequest): unknown {
  const blocks = visibleContent(content, request.model);
  // Plain strings where possible: some local servers accept nothing else.
  if (blocks.every((block) => block.type === "text")) return textOf(blocks);
  return blocks.map((block) =>
    block.type === "text"
      ? { type: "text", text: block.text }
      : { type: "image_url", image_url: { url: `data:${block.mimeType};base64,${block.data}` } },
  );
}

function convertMessages(messages: readonly Message[], request: CompletionsRequest): WireMessage[] {
  const out: WireMessage[] = [];
  if (request.context.systemPrompt?.trim())
    out.push({ role: "system", content: request.context.systemPrompt });
  // Tool messages may carry only text; their images follow in one user message after the run of tool messages.
  let toolImages: unknown[] = [];
  const flushImages = () => {
    if (toolImages.length === 0) return;
    out.push({
      role: "user",
      content: [{ type: "text", text: "Images from the tool results above:" }, ...toolImages],
    });
    toolImages = [];
  };
  for (const message of messages) {
    if (message.role === "toolResult") {
      const blocks = visibleContent(message.content, request.model);
      out.push({
        role: "tool",
        tool_call_id: toolId(message.toolCallId),
        content: textOf(blocks) || "(no output)",
      });
      for (const block of blocks) {
        if (block.type === "image")
          toolImages.push({
            type: "image_url",
            image_url: { url: `data:${block.mimeType};base64,${block.data}` },
          });
      }
      continue;
    }
    flushImages();
    if (message.role === "user") {
      out.push({ role: "user", content: contentParts(message.content, request) });
      continue;
    }
    // Another provider's compaction goes as its summary, when it has readable text.
    const text = message.content
      .flatMap((block) =>
        block.type === "text" ? [block.text] : block.type === "compaction" ? [block.summary] : [],
      )
      .join("");
    const calls = message.content.flatMap((block) =>
      block.type === "toolCall"
        ? [
            {
              id: toolId(block.id),
              type: "function",
              function: { name: block.name, arguments: JSON.stringify(block.arguments) },
            },
          ]
        : [],
    );
    if (!text && calls.length === 0) continue;
    const wire: WireMessage = { role: "assistant", content: text || null };
    if (calls.length > 0) wire.tool_calls = calls;
    if (request.replayReasoning) {
      wire.reasoning_content = sameSource(message, request)
        ? message.content.flatMap((block) => (block.type === "thinking" ? [block.thinking] : [])).join("")
        : "";
    }
    out.push(wire);
  }
  flushImages();
  return out;
}

/** The request body. Exported for tests. */
export function completionsBody(request: CompletionsRequest): Record<string, unknown> {
  const { context, model } = request;
  const thinking = thinkingFields(request.provider, model, context.thinking, model.maxTokens);
  const forced = forcedTool(context, thinking);
  return {
    model: model.id,
    messages: convertMessages(cleanHistory(context.messages), request),
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: outputBudget(model, context),
    ...thinking,
    ...(forced === undefined ? {} : { tool_choice: { type: "function", function: { name: forced } } }),
    ...(context.tools && context.tools.length > 0
      ? {
          tools: context.tools.map((tool) => ({
            type: "function",
            function: { name: tool.name, description: tool.description, parameters: tool.parameters },
          })),
        }
      : {}),
  };
}

/** Providers name the reasoning field differently. */
const REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_text"] as const;

export function streamCompletions(request: CompletionsRequest): AsyncIterable<AssistantMessageEvent> {
  return runStream(
    { ...request, headers: { accept: "text/event-stream", ...request.headers } },
    `${request.baseUrl}/chat/completions`,
    completionsBody(request),
    (out): StreamHandler => {
      let finishReason: string | undefined;
      const started = new Set<number>();
      return {
        event(event) {
          if (event.data.trim() === "[DONE]") {
            this.end();
            return;
          }
          const data = json(event);
          if (record(data.error)) {
            // OpenRouter reports upstream failures mid-stream; the raw JSON keeps the code `failures.ts` reads.
            out.fail(event.data, false);
            return;
          }
          const id = str(data.id);
          if (id && !out.message.responseId) out.message.responseId = id;
          const usage = record(data.usage);
          if (usage) {
            const details = record(usage.prompt_tokens_details);
            const cacheRead =
              num(details?.cached_tokens) || num(usage.prompt_cache_hit_tokens) || num(usage.cached_tokens);
            const cacheWrite = num(details?.cache_write_tokens);
            const reasoning = num(record(usage.completion_tokens_details)?.reasoning_tokens);
            out.setUsage({
              input: Math.max(0, num(usage.prompt_tokens) - cacheRead - cacheWrite),
              output: num(usage.completion_tokens),
              cacheRead,
              cacheWrite,
              ...(reasoning ? { reasoning } : {}),
            });
          }
          const choices = Array.isArray(data.choices) ? data.choices : [];
          const choice = record(choices[0]);
          if (!choice) return;
          const delta = record(choice.delta);
          for (const field of REASONING_FIELDS) {
            const text = str(delta?.[field]);
            if (text) {
              out.close("text");
              out.thinking("thinking", text);
              break;
            }
          }
          const content = str(delta?.content);
          if (content) {
            out.close("thinking");
            out.text("text", content);
          }
          const calls = Array.isArray(delta?.tool_calls) ? delta.tool_calls : [];
          for (const raw of calls) {
            const call = record(raw);
            if (!call) continue;
            const index = typeof call.index === "number" ? call.index : 0;
            const key = `tool:${index}`;
            const fn = record(call.function);
            if (!started.has(index)) {
              started.add(index);
              out.close("thinking");
              out.close("text");
              out.toolCall(
                key,
                str(call.id) || `call_${index}_${Date.now().toString(36)}`,
                str(fn?.name) ?? "",
              );
            }
            out.toolArguments(key, str(fn?.arguments) ?? "");
          }
          const finish = str(choice.finish_reason);
          if (finish) finishReason = finish;
        },
        end() {
          if (finishReason === undefined) {
            out.fail("The stream ended before the answer was complete.", false);
          } else if (finishReason === "content_filter") {
            out.fail(
              "The provider's content filter stopped the answer (finish reason: content_filter).",
              false,
            );
          } else if (finishReason === "length") {
            out.finish("length");
          } else {
            out.finish(out.hasToolCalls() ? "toolUse" : "stop");
          }
        },
      };
    },
  );
}
