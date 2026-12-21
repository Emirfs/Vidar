/** Builders for tests that script model answers without a provider. */
import type { ModelSpec } from "./catalog.ts";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  type CompactionContent,
  emptyUsage,
  type JsonObject,
  type TextContent,
  type ThinkingContent,
  type ToolCall,
} from "./messages.ts";
import type { OAuthFlow, Provider, ProviderCall } from "./providers.ts";

/** The request body Anthropic's Messages API gets: tests compare the bytes callers would send. */
export { anthropicBody } from "./wire/anthropic.ts";

type Block = TextContent | ThinkingContent | ToolCall | CompactionContent;

export const textBlock = (text: string): TextContent => ({ type: "text", text });

let nextCall = 0;
export const toolCallBlock = (name: string, args: JsonObject, options: { id?: string } = {}): ToolCall => ({
  type: "toolCall",
  id: options.id ?? `call-${++nextCall}`,
  name,
  arguments: args,
});

/** An assistant answer from a scripted model: text, blocks, and any field to override. */
export function scriptedAnswer(
  content: string | Block | Block[],
  overrides: Partial<AssistantMessage> = {},
): AssistantMessage {
  const blocks =
    typeof content === "string" ? [textBlock(content)] : Array.isArray(content) ? content : [content];
  return {
    role: "assistant",
    content: blocks,
    api: "scripted",
    provider: "scripted",
    model: "scripted-1",
    usage: emptyUsage(),
    stopReason: blocks.some((b) => b.type === "toolCall") ? "toolUse" : "stop",
    timestamp: Date.now(),
    ...overrides,
  };
}

/** The events a provider would stream for `message`, ending with `done` or `error`. */
export function eventsFor(message: AssistantMessage): AssistantMessageEvent[] {
  const partial: AssistantMessage = { ...message, content: [] };
  const events: AssistantMessageEvent[] = [{ type: "start", partial }];
  for (const [contentIndex, block] of message.content.entries()) {
    partial.content.push(block);
    if (block.type === "text") {
      events.push({ type: "text_start", contentIndex, partial });
      events.push({ type: "text_delta", contentIndex, delta: block.text, partial });
      events.push({ type: "text_end", contentIndex, content: block.text, partial });
    } else if (block.type === "thinking") {
      events.push({ type: "thinking_start", contentIndex, partial });
      events.push({ type: "thinking_delta", contentIndex, delta: block.thinking, partial });
      events.push({ type: "thinking_end", contentIndex, content: block.thinking, partial });
    } else if (block.type === "toolCall") {
      // A compaction block streams no events: providers send it whole, the final message carries it.
      events.push({ type: "toolcall_start", contentIndex, partial });
      events.push({ type: "toolcall_delta", contentIndex, delta: JSON.stringify(block.arguments), partial });
      events.push({ type: "toolcall_end", contentIndex, toolCall: block, partial });
    }
  }
  const reason = message.stopReason;
  events.push(
    reason === "error" || reason === "aborted"
      ? { type: "error", reason, error: message }
      : { type: "done", reason, message },
  );
  return events;
}

export type ScriptedReply = AssistantMessage | ((call: ProviderCall) => AssistantMessage);

export interface ScriptedProvider extends Provider {
  /** Replaces the answers still to give; each call takes the next one. */
  setReplies(replies: ScriptedReply[]): void;
  /** How many calls reached the provider. */
  readonly callCount: number;
}

/** A provider that answers from a script, for tests of everything above the wire. */
export function scriptedProvider(options: {
  id: string;
  name?: string;
  models: readonly string[];
  apiKeyName?: string;
  oauth?: OAuthFlow;
  /** Its models take `Context.compaction`: the script answers it, e.g. with a `compaction` block. */
  remoteCompaction?: boolean;
}): ScriptedProvider {
  const models: ModelSpec[] = options.models.map((id) => ({
    id,
    name: id,
    api: "openai-completions",
    contextWindow: 100_000,
    maxTokens: 4096,
    reasoning: false,
    images: false,
    prices: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 },
  }));
  let replies: ScriptedReply[] = [];
  let callCount = 0;
  return {
    id: options.id,
    name: options.name ?? options.id,
    ...(options.apiKeyName ? { apiKeyName: options.apiKeyName } : {}),
    ...(options.oauth ? { oauth: options.oauth } : {}),
    ...(options.remoteCompaction ? { remoteCompaction: () => true } : {}),
    models: () => models,
    get callCount() {
      return callCount;
    },
    setReplies(next) {
      replies = [...next];
    },
    async *stream(call) {
      callCount++;
      const reply = replies.shift();
      const answer =
        reply === undefined
          ? scriptedAnswer([], { stopReason: "error", errorMessage: "No scripted answer left." })
          : typeof reply === "function"
            ? reply(call)
            : reply;
      yield* eventsFor({ ...answer, provider: options.id, model: call.model.id });
    },
  };
}
