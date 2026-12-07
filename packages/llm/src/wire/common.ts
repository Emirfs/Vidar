/**
 * What every wire client shares: the request it gets, the loop that turns a streamed HTTP body into events, and
 * the clean-up a conversation needs before any provider sees it.
 */
import type { ModelSpec } from "../catalog.ts";
import type {
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  ImageContent,
  Message,
  TextContent,
  ToolResultMessage,
} from "../messages.ts";
import { Assembler } from "./assembler.ts";
import { send } from "./http.ts";
import { readSse, type SseEvent } from "./sse.ts";

export interface WireRequest {
  /** Provider id written into the answer, e.g. "anthropic". */
  provider: string;
  model: ModelSpec;
  /** Where the protocol's paths start, e.g. `https://api.openai.com/v1`. */
  baseUrl: string;
  /** Auth and provider-specific headers. */
  headers: Record<string, string>;
  context: Context;
  signal: AbortSignal;
  /** Stable per run; used as a prompt-cache key where the protocol has one. */
  sessionId: string;
  /** See `SendOptions.maxRetryDelayMs`. */
  maxRetryDelayMs: number;
  observeHeaders?(headers: Headers): void;
}

export interface StreamHandler {
  /** One server-sent event; may finish or fail the assembler. */
  event(event: SseEvent): void;
  /** The body ended; finish the message if the protocol allows ending without a final event. */
  end(): void;
}

export const ABORTED_TEXT = "The request was aborted.";

/** Sends `body` to `url` and streams the answer through `handler`; always ends with `done` or `error`. */
export async function* runStream(
  request: WireRequest,
  url: string,
  body: unknown,
  handler: (assembler: Assembler) => StreamHandler,
): AsyncGenerator<AssistantMessageEvent> {
  const queue: AssistantMessageEvent[] = [];
  const assembler = new Assembler(request.provider, request.model, (event) => queue.push(event));
  function* drain(): Generator<AssistantMessageEvent> {
    while (queue.length > 0) {
      const next = queue.shift();
      if (next) yield next;
    }
  }
  try {
    const response = await send({
      url,
      headers: request.headers,
      body,
      signal: request.signal,
      maxRetryDelayMs: request.maxRetryDelayMs,
      observeHeaders: request.observeHeaders,
      disallowRedirects: request.context.disallowRedirects,
    });
    assembler.start();
    yield* drain();
    if (!response.body) throw new Error("The provider answered without a body.");
    const handle = handler(assembler);
    for await (const event of readSse(response.body)) {
      handle.event(event);
      yield* drain();
      if (assembler.ended) break;
    }
    if (!assembler.ended) handle.end();
  } catch (error) {
    if (!assembler.ended) {
      const aborted = request.signal.aborted;
      assembler.fail(
        aborted ? ABORTED_TEXT : error instanceof Error ? error.message : String(error),
        aborted,
      );
    }
  }
  yield* drain();
}

/**
 * Sends `body` once without streaming and turns the JSON answer into events through `read`; always ends with
 * `done` or `error`. For requests that want no answer, such as a prompt-cache refresh.
 */
export async function* runOnce(
  request: WireRequest,
  url: string,
  body: unknown,
  read: (answer: Record<string, unknown>, assembler: Assembler) => void,
): AsyncGenerator<AssistantMessageEvent> {
  const queue: AssistantMessageEvent[] = [];
  const assembler = new Assembler(request.provider, request.model, (event) => queue.push(event));
  try {
    const response = await send({
      url,
      headers: request.headers,
      body,
      signal: request.signal,
      maxRetryDelayMs: request.maxRetryDelayMs,
      observeHeaders: request.observeHeaders,
      disallowRedirects: request.context.disallowRedirects,
    });
    assembler.start();
    read(record(await response.json()) ?? {}, assembler);
    if (!assembler.ended) assembler.finish("stop");
  } catch (error) {
    if (!assembler.ended) {
      const aborted = request.signal.aborted;
      assembler.fail(
        aborted ? ABORTED_TEXT : error instanceof Error ? error.message : String(error),
        aborted,
      );
    }
  }
  yield* queue;
}

/** Parses an event's JSON data; a provider that sends something else fails the call with its text. */
export function json(event: SseEvent): Record<string, unknown> {
  const value: unknown = JSON.parse(event.data);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Unexpected stream data: ${event.data.slice(0, 200)}`);
  }
  return value as Record<string, unknown>;
}

/** Narrowing helpers for provider JSON. */
export const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
export const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
export const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** True when `message` came from this very provider, protocol and model, so its opaque signatures still apply. */
export function sameSource(message: AssistantMessage, request: WireRequest): boolean {
  return (
    message.provider === request.provider &&
    message.api === request.model.api &&
    message.model === request.model.id
  );
}

/** Tool call ids as every protocol accepts them: letters, digits, `_` and `-`, at most 64 characters. */
export function toolId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "call";
}

export function textOf(content: string | readonly (TextContent | ImageContent)[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

const IMAGE_OMITTED = "(An image was here; this model does not accept images.)";

/** Content for a model: images become a note when the model cannot see them. */
export function visibleContent(
  content: string | readonly (TextContent | ImageContent)[],
  model: ModelSpec,
): (TextContent | ImageContent)[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return content.map((block) =>
    block.type === "image" && !model.images ? { type: "text", text: IMAGE_OMITTED } : block,
  );
}

const NO_RESULT = "No result: the tool call was interrupted before it finished.";

/**
 * The history as every provider accepts it: failed or aborted answers are dropped (they may hold half a reasoning
 * block or half a tool call), results of calls that are no longer there are dropped, and calls that never got a
 * result get an error result, because protocols reject a tool call without its answer.
 */
export function cleanHistory(messages: readonly Message[]): Message[] {
  const kept = messages.filter(
    (m) => m.role !== "assistant" || (m.stopReason !== "error" && m.stopReason !== "aborted"),
  );
  const out: Message[] = [];
  let pending: { id: string; name: string }[] = [];
  const answered = new Set<string>();
  const flush = () => {
    for (const call of pending) {
      if (answered.has(call.id)) continue;
      const result: ToolResultMessage = {
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: NO_RESULT }],
        isError: true,
        timestamp: Date.now(),
      };
      out.push(result);
    }
    pending = [];
    answered.clear();
  };
  for (const message of kept) {
    if (message.role === "toolResult") {
      if (!pending.some((call) => call.id === message.toolCallId) || answered.has(message.toolCallId))
        continue;
      answered.add(message.toolCallId);
      out.push(message);
      continue;
    }
    flush();
    out.push(message);
    if (message.role === "assistant") {
      pending = message.content.flatMap((block) =>
        block.type === "toolCall" ? [{ id: block.id, name: block.name }] : [],
      );
    }
  }
  flush();
  return out;
}

/** Rough token count of a context (4 characters a token), to keep the output budget inside the window. */
function estimateTokens(context: Context): number {
  let chars = context.systemPrompt?.length ?? 0;
  for (const tool of context.tools ?? []) chars += JSON.stringify(tool).length;
  for (const message of context.messages) chars += JSON.stringify(message.content).length;
  return Math.ceil(chars / 4);
}

const MIN_OUTPUT_TOKENS = 1024;

/** The output budget to ask for: the model's maximum, unless the prompt leaves less room in the window. */
export function outputBudget(model: ModelSpec, context: Context): number {
  const room = model.contextWindow - estimateTokens(context) - 1024;
  const available = Math.max(MIN_OUTPUT_TOKENS, Math.min(model.maxTokens, room));
  return context.outputTokenLimit === undefined ? available : Math.min(available, context.outputTokenLimit);
}

/**
 * The tool `context.toolChoice` forces, when the request can carry it: the tool must be offered, and thinking
 * fields that refuse a forced tool (Anthropic's `thinking`, DeepSeek's) leave the call unforced.
 */
export function forcedTool(context: Context, thinking: Record<string, unknown>): string | undefined {
  const name = context.toolChoice;
  if (name === undefined || !(context.tools ?? []).some((tool) => tool.name === name)) return undefined;
  return "thinking" in thinking ? undefined : name;
}
