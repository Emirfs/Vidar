/**
 * OpenAI's Responses API (`POST /responses`, streamed). Spoken by OpenAI (API keys and ChatGPT sign-in) and by
 * GitHub Copilot for GPT models. Docs: https://platform.openai.com/docs/api-reference/responses-streaming
 *
 * Vidar sends `store: false`, so OpenAI keeps nothing between calls: reasoning comes back encrypted
 * (`reasoning.encrypted_content`) and is replayed from the message's `thinkingSignature`.
 */
import type { AssistantMessageEvent, Message } from "../messages.ts";
import { thinkingFields } from "../thinking.ts";
import {
  cleanHistory,
  forcedTool,
  json,
  num,
  record,
  runOnce,
  runStream,
  type StreamHandler,
  sameSource,
  str,
  textOf,
  toolId,
  visibleContent,
  type WireRequest,
} from "./common.ts";

type Item = Record<string, unknown>;

function inputContent(content: Parameters<typeof visibleContent>[0], request: WireRequest): Item[] {
  return visibleContent(content, request.model).map((block) =>
    block.type === "text"
      ? { type: "input_text", text: block.text }
      : { type: "input_image", image_url: `data:${block.mimeType};base64,${block.data}` },
  );
}

function convertMessages(messages: readonly Message[], request: WireRequest): Item[] {
  const items: Item[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      items.push({ role: "user", content: inputContent(message.content, request) });
      continue;
    }
    if (message.role === "toolResult") {
      const blocks = visibleContent(message.content, request.model);
      items.push({
        type: "function_call_output",
        call_id: toolId(message.toolCallId),
        output: textOf(blocks) || "(no output)",
      });
      if (blocks.some((block) => block.type === "image")) {
        items.push({
          role: "user",
          content: [
            { type: "input_text", text: `Images from the ${message.toolName} result:` },
            ...inputContent(
              blocks.filter((block) => block.type === "image"),
              request,
            ),
          ],
        });
      }
      continue;
    }
    // Item ids and encrypted reasoning only mean something to the model that produced them.
    const own = sameSource(message, request);
    for (const block of message.content) {
      if (block.type === "thinking") {
        if (!own || !block.thinkingSignature) continue;
        try {
          const reasoning = record(JSON.parse(block.thinkingSignature));
          if (reasoning) items.push({ ...reasoning, type: "reasoning" });
        } catch {
          // A signature from elsewhere is not a reasoning item; leave it out.
        }
      } else if (block.type === "text") {
        if (!block.text) continue;
        items.push({
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: block.text, annotations: [] }],
          ...(own && block.textSignature ? { id: block.textSignature } : {}),
        });
      } else {
        items.push({
          type: "function_call",
          call_id: toolId(block.id),
          name: block.name,
          arguments: JSON.stringify(block.arguments),
          ...(own && block.thoughtSignature ? { id: block.thoughtSignature } : {}),
        });
      }
    }
  }
  return items;
}

/**
 * OpenAI's prompt-cache controls (https://developers.openai.com/api/docs/guides/prompt-caching), which only
 * OpenAI's own API documents, for GPT-5.6 and later: `prompt_cache_options` (implicit mode: a breakpoint at the
 * latest user message or tool results), explicit `prompt_cache_breakpoint`s, and a minimum lifetime of 30
 * minutes that each read renews. Earlier models (and Copilot's GPT models) keep the request as it was.
 */
export function openAiCacheControls(provider: string, modelId: string): boolean {
  if (provider !== "openai") return false;
  const version = /^gpt-(\d+)(?:\.(\d+))?(?:[-.]|$)/.exec(modelId);
  if (!version) return false;
  const major = Number(version[1]);
  const minor = Number(version[2] ?? 0);
  return major > 5 || (major === 5 && minor >= 6);
}

/** The documented minimum lifetime of an entry under `prompt_cache_options.ttl: "30m"`, renewed by a read. */
export const OPENAI_CACHE_TTL_MS = 30 * 60_000;

/** The request body. Exported for tests. */
export function responsesBody(request: WireRequest): Record<string, unknown> {
  const { context, model } = request;
  const thinking = thinkingFields(request.provider, model, context.thinking, model.maxTokens);
  const forced = forcedTool(context, thinking);
  const controls = openAiCacheControls(request.provider, model.id);
  const system = context.systemPrompt?.trim() ? context.systemPrompt : undefined;
  const input = convertMessages(cleanHistory(context.messages), request);
  return {
    model: model.id,
    // GPT-5.6 and later: the system prompt is the first developer message, with a breakpoint after it, so the
    // system prompt and tools are a cached prefix of their own (kept through a compaction or a clear). From
    // GPT-6.2 top-level `instructions` would be billed uncached on every call.
    input:
      controls && system !== undefined
        ? [
            {
              role: "developer",
              content: [{ type: "input_text", text: system, prompt_cache_breakpoint: { mode: "explicit" } }],
            },
            ...input,
          ]
        : input,
    ...(!controls && system !== undefined ? { instructions: system } : {}),
    stream: true,
    store: false,
    ...(context.outputTokenLimit === undefined
      ? {}
      : { max_output_tokens: Math.min(model.maxTokens, context.outputTokenLimit) }),
    prompt_cache_key: request.sessionId.slice(0, 64),
    ...(controls ? { prompt_cache_options: { mode: "implicit", ttl: "30m" } } : {}),
    ...(model.reasoning ? { include: ["reasoning.encrypted_content"] } : {}),
    ...thinking,
    ...(forced === undefined ? {} : { tool_choice: { type: "function", name: forced } }),
    ...(context.tools && context.tools.length > 0
      ? {
          tools: context.tools.map((tool) => ({
            type: "function",
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            strict: false,
          })),
        }
      : {}),
  };
}

/** Token counts from a response's `usage`: read and written cache tokens apart from new input. */
function usageOf(usage: Record<string, unknown>, request: WireRequest) {
  const details = record(usage.input_tokens_details);
  const cacheRead = num(details?.cached_tokens);
  const cacheWrite = num(details?.cache_write_tokens);
  const reasoning = num(record(usage.output_tokens_details)?.reasoning_tokens);
  return {
    input: Math.max(0, num(usage.input_tokens) - cacheRead - cacheWrite),
    output: num(usage.output_tokens),
    cacheRead,
    cacheWrite,
    ...(reasoning ? { reasoning } : {}),
    ...(openAiCacheControls(request.provider, request.model.id) ? { cacheTtlMs: OPENAI_CACHE_TTL_MS } : {}),
  };
}

/**
 * Fewest output tokens the Responses API takes. A refresh asks for this many and no more; the answer is
 * dropped. Provisional: from the API's refusal of smaller values, not checked against today's API.
 */
const WARM_OUTPUT_TOKENS = 16;

/**
 * A prompt-cache refresh (`context.cacheWarm`) for models with a documented lifetime: the same request,
 * unstreamed, with the smallest answer. Its read renews the entry for another 30 minutes.
 */
function warmResponses(request: WireRequest, url: string): AsyncIterable<AssistantMessageEvent> {
  const body = { ...responsesBody(request), stream: false, max_output_tokens: WARM_OUTPUT_TOKENS };
  return runOnce(
    { ...request, headers: { accept: "application/json", ...request.headers } },
    url,
    body,
    (answer, out) => {
      const usage = record(answer.usage);
      if (usage) out.setUsage(usageOf(usage, request));
      out.finish("length");
    },
  );
}

function failureText(data: Record<string, unknown>, raw: string): string {
  const error = record(record(data.response)?.error) ?? record(data.error) ?? data;
  const code = str(error.code) ?? str(error.type);
  const message = str(error.message);
  return message ? `${code ? `${code}: ` : ""}${message}` : raw;
}

export function streamResponses(request: WireRequest): AsyncIterable<AssistantMessageEvent> {
  const url = `${request.baseUrl}/responses`;
  if (request.context.cacheWarm) return warmResponses(request, url);
  return runStream(
    { ...request, headers: { accept: "text/event-stream", ...request.headers } },
    url,
    responsesBody(request),
    (out): StreamHandler => {
      const finish = (response: Record<string, unknown> | undefined, incomplete: boolean) => {
        const usage = record(response?.usage);
        if (usage) out.setUsage(usageOf(usage, request));
        const reason = str(record(response?.incomplete_details)?.reason);
        if (incomplete && reason === "content_filter") {
          out.fail("The provider's content filter stopped the answer (content_filter).", false);
        } else if (incomplete) {
          out.finish("length");
        } else {
          out.finish(out.hasToolCalls() ? "toolUse" : "stop");
        }
      };
      return {
        event(event) {
          const data = json(event);
          const type = str(data.type) ?? event.event;
          const itemKey = str(data.item_id) ?? String(data.output_index ?? "");
          switch (type) {
            case "response.created": {
              const id = str(record(data.response)?.id);
              if (id) out.message.responseId = id;
              break;
            }
            case "response.output_item.added": {
              const item = record(data.item);
              const key = str(item?.id) ?? String(data.output_index ?? "");
              if (item?.type === "function_call") {
                const call = out.toolCall(key, str(item.call_id) ?? key, str(item.name) ?? "");
                if (str(item.id)) call.thoughtSignature = str(item.id);
                out.toolArguments(key, str(item.arguments) ?? "");
              } else if (item?.type === "reasoning") {
                out.thinking(key, "");
              } else if (item?.type === "message") {
                const text = out.text(key, "");
                if (str(item.id)) text.textSignature = str(item.id);
              }
              break;
            }
            case "response.output_text.delta":
            case "response.refusal.delta":
              out.text(itemKey, str(data.delta) ?? "");
              break;
            case "response.reasoning_summary_text.delta":
            case "response.reasoning_text.delta":
              out.thinking(itemKey, str(data.delta) ?? "");
              break;
            case "response.reasoning_summary_part.added":
              // Summary parts are separate paragraphs.
              if (num(data.summary_index) > 0) out.thinking(itemKey, "\n\n");
              break;
            case "response.function_call_arguments.delta":
              out.toolArguments(itemKey, str(data.delta) ?? "");
              break;
            case "response.output_item.done": {
              const item = record(data.item);
              const key = str(item?.id) ?? String(data.output_index ?? "");
              if (item?.type === "reasoning") {
                const thinking = out.thinking(key, "");
                // The whole item is what goes back next turn: id, summary and the encrypted reasoning.
                thinking.thinkingSignature = JSON.stringify({
                  id: item.id,
                  summary: item.summary ?? [],
                  ...(item.encrypted_content ? { encrypted_content: item.encrypted_content } : {}),
                });
              } else if (item?.type === "function_call" && typeof item.arguments === "string") {
                out.setToolArguments(key, item.arguments);
              }
              out.close(key);
              break;
            }
            case "response.completed":
              finish(record(data.response), false);
              break;
            case "response.incomplete":
              finish(record(data.response), true);
              break;
            case "response.failed":
            case "error":
              out.fail(failureText(data, event.data), false);
              break;
          }
        },
        end() {
          out.fail("The stream ended before the answer was complete.", false);
        },
      };
    },
  );
}
