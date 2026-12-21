/**
 * OpenAI's Responses API (`POST /responses`, streamed). Spoken by OpenAI (API keys and ChatGPT sign-in) and by
 * GitHub Copilot for GPT models. Docs: https://platform.openai.com/docs/api-reference/responses-streaming
 *
 * Vidar sends `store: false`, so OpenAI keeps nothing between calls: reasoning comes back encrypted
 * (`reasoning.encrypted_content`). Each output item is kept as the server returned it, on its block's
 * signature, and goes back unchanged (`outputItem`).
 */
import type { AssistantMessageEvent, Message } from "../messages.ts";
import { effortControls, thinkingFields } from "../thinking.ts";
import { parseArguments } from "./assembler.ts";
import {
  cacheKeyOf,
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

/**
 * The output item a block came from, as the server returned it (`response.output_item.done`), so the next call
 * sends back what the server wrote, in its order and shape: id, `status`, `phase`, encrypted fields and any
 * field added later. The server checks a replayed conversation against what it wrote: from GPT-6.2 a call
 * sent back without its `status` counts as an edited prefix and every later reasoning item is dropped
 * (`input_transformations`, reason `prefix_mismatch`). Text and arguments stay on the block, not here.
 * Messages and calls stored before whole items were kept carry their bare id.
 */
function outputItem(signature: string | undefined): Item | undefined {
  if (!signature) return undefined;
  if (!signature.startsWith("{")) return { id: signature };
  try {
    return record(JSON.parse(signature));
  } catch {
    return undefined;
  }
}

/**
 * A function call item to keep: all of it but `arguments`, which the block holds parsed. The server's text goes
 * too when re-serializing the parsed arguments would not give it back byte for byte, so the call is replayed
 * as the model wrote it. Broken JSON is not kept: the API refuses to read it back.
 */
function callSignature(item: Item): string {
  const { arguments: raw, ...rest } = item;
  if (typeof raw !== "string") return JSON.stringify(rest);
  const parsed = parseArguments(raw);
  return JSON.stringify(
    parsed.argumentsError === undefined && JSON.stringify(parsed.arguments) !== raw ? item : rest,
  );
}

function inputContent(content: Parameters<typeof visibleContent>[0], request: WireRequest): Item[] {
  return visibleContent(content, request.model).map((block) =>
    block.type === "text"
      ? { type: "input_text", text: block.text }
      : { type: "input_image", image_url: `data:${block.mimeType};base64,${block.data}` },
  );
}

function convertMessages(messages: readonly Message[], request: ResponsesRequest): Item[] {
  const items: Item[] = [];
  // `reasoning.effort` stays the conversation's; a later level goes as an item before its message (GPT-6).
  // A ChatGPT sign-in refuses the item (400 `subscription_sharing_unsupported_capability`), so there the
  // conversation's level stays.
  const control = request.chatGpt
    ? undefined
    : effortControls(request.provider, request.model, request.context.thinking);
  for (const message of messages) {
    const effort = control?.(message);
    if (effort !== undefined) items.push({ type: "configuration_update", reasoning: { effort } });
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
    // Stored items (ids, encrypted reasoning) only mean something to the model that produced them. Another
    // model's text and calls go as new items, with the `status` the server gives finished ones.
    const own = sameSource(message, request);
    for (const block of message.content) {
      if (block.type === "thinking") {
        // Reasoning is always stored as JSON: the whole item, or (stored earlier) its id, summary and encryption.
        const item =
          own && block.thinkingSignature?.startsWith("{") ? outputItem(block.thinkingSignature) : undefined;
        if (item) items.push({ type: "reasoning", ...item });
      } else if (block.type === "compaction") {
        // The encrypted item goes back as the server wrote it; another model's summary goes as its text.
        const item = own ? outputItem(block.signature) : undefined;
        if (item) items.push(item);
        else if (block.summary)
          items.push({
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: block.summary, annotations: [] }],
          });
      } else if (block.type === "text") {
        if (!block.text) continue;
        items.push({
          type: "message",
          role: "assistant",
          status: "completed",
          ...(own ? outputItem(block.textSignature) : undefined),
          content: [{ type: "output_text", text: block.text, annotations: [] }],
        });
      } else {
        const item = own ? outputItem(block.thoughtSignature) : undefined;
        items.push({
          type: "function_call",
          status: "completed",
          ...item,
          call_id: toolId(block.id),
          name: block.name,
          arguments: str(item?.arguments) ?? JSON.stringify(block.arguments),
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
 * minutes that each read renews. Earlier models (and Copilot's GPT models) keep the request as it was, and so does
 * a ChatGPT sign-in: it answers `prompt_cache_options` with 400 "not supported on this model" even for GPT-6.
 */
export function openAiCacheControls(provider: string, modelId: string, chatGpt = false): boolean {
  if (provider !== "openai" || chatGpt) return false;
  const version = /^gpt-(\d+)(?:\.(\d+))?(?:[-.]|$)/.exec(modelId);
  if (!version) return false;
  const major = Number(version[1]);
  const minor = Number(version[2] ?? 0);
  return major > 5 || (major === 5 && minor >= 6);
}

/** The documented minimum lifetime of an entry under `prompt_cache_options.ttl: "30m"`, renewed by a read. */
export const OPENAI_CACHE_TTL_MS = 30 * 60_000;

export interface ResponsesRequest extends WireRequest {
  /** Signed in with a ChatGPT account rather than an API key; see `openAiCacheControls`. */
  chatGpt?: boolean;
}

/** The request body. Exported for tests. */
export function responsesBody(request: ResponsesRequest): Record<string, unknown> {
  const { context, model } = request;
  const thinking = thinkingFields(request.provider, model, context.thinking, model.maxTokens);
  // A compaction request is answered with the summary alone; no tool is forced on it.
  const forced = context.compaction === undefined ? forcedTool(context, thinking) : undefined;
  const controls = openAiCacheControls(request.provider, model.id, request.chatGpt);
  const system = context.systemPrompt?.trim() ? context.systemPrompt : undefined;
  const input = convertMessages(cleanHistory(context.messages), request);
  // The explicit trigger, last: the server summarises everything before it into one `compaction` item
  // (https://developers.openai.com/api/docs/guides/compaction).
  if (context.compaction !== undefined) input.push({ type: "compaction_trigger" });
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
    prompt_cache_key: cacheKeyOf(context, request.sessionId),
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
function usageOf(usage: Record<string, unknown>, request: ResponsesRequest) {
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
    ...(openAiCacheControls(request.provider, request.model.id, request.chatGpt)
      ? { cacheTtlMs: OPENAI_CACHE_TTL_MS }
      : {}),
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
function warmResponses(request: ResponsesRequest, url: string): AsyncIterable<AssistantMessageEvent> {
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

export function streamResponses(request: ResponsesRequest): AsyncIterable<AssistantMessageEvent> {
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
                out.toolCall(key, str(item.call_id) ?? key, str(item.name) ?? "");
                out.toolArguments(key, str(item.arguments) ?? "");
              } else if (item?.type === "reasoning") {
                out.thinking(key, "");
              } else if (item?.type === "message") {
                out.text(key, "");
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
              // Each item goes back next turn as the server wrote it (`outputItem`).
              if (item?.type === "reasoning") {
                out.thinking(key, "").thinkingSignature = JSON.stringify(item);
              } else if (item?.type === "message") {
                const { content: _text, ...rest } = item;
                out.text(key, "").textSignature = JSON.stringify(rest);
              } else if (item?.type === "function_call") {
                const call = out.toolCall(key, str(item.call_id) ?? key, str(item.name) ?? "");
                call.thoughtSignature = callSignature(item);
                if (typeof item.arguments === "string") out.setToolArguments(key, item.arguments);
              } else if (item?.type === "compaction") {
                // Encrypted: nothing in it is readable, so the summary text stays empty.
                out.compaction("", JSON.stringify(item));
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
