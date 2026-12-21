/**
 * Rules that keep a conversation valid for every provider: when it was cut short (an answer stopped
 * halfway, tool calls whose results never arrived) and when it is rebuilt from what the service stored
 * (a chat's rows, a run's context entries) after the service restarted or released the agent.
 */
import type { AssistantMessage, Message, ToolCall, ToolResultMessage, UserMessage } from "@vidar/llm";
import type { ConversationChange } from "./engine.ts";
import type { ToldContext } from "./prompt.ts";

/**
 * A stored item of a conversation. `user` and `assistant` items are what people see; `context` items hold
 * the rest of what the model saw: tool results, compactions and rewinds, and the agent's notes.
 */
export interface ChatHistoryItem {
  role: "user" | "assistant" | "context";
  text: string;
  at: string;
  /**
   * user: the message as the model got it, when it differs from `text` (notes in front) · assistant:
   * the provider's full message, replayed as is (thinking, signatures, tool calls) · context: the
   * `ConversationChange` the loop reported.
   */
  payload?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Our own stored payloads, checked before they are replayed: a damaged row must not break the conversation. */
function isMessage(value: unknown): value is Message {
  if (!isObject(value)) return false;
  if (value.role === "user") return typeof value.content === "string" || Array.isArray(value.content);
  if (value.role === "assistant") return Array.isArray(value.content);
  return value.role === "toolResult" && typeof value.toolCallId === "string" && Array.isArray(value.content);
}

function isChange(value: unknown): value is ConversationChange {
  if (!isObject(value)) return false;
  if (value.kind === "message") return isMessage(value.message);
  if (value.kind === "notes") return typeof value.text === "string";
  if (value.kind === "directory") return typeof value.cwd === "string";
  if (value.kind === "pruned")
    return (
      Array.isArray(value.results) &&
      value.results.every(
        (result) =>
          isObject(result) && typeof result.toolCallId === "string" && typeof result.text === "string",
      )
    );
  if (value.kind === "reminded") return isObject(value.told) && typeof value.told.root === "string";
  return value.kind === "compacted" && Array.isArray(value.messages) && value.messages.every(isMessage);
}

/** The folder the agent last moved to with `cd`, from the stored items; undefined when it never moved. */
export function directoryFrom(history: readonly ChatHistoryItem[]): string | undefined {
  for (let index = history.length - 1; index >= 0; index--) {
    const { role, payload } = history[index] as ChatHistoryItem;
    if (role === "context" && isChange(payload) && payload.kind === "directory") return payload.cwd;
  }
  return undefined;
}

/** The agent's context notes as last written (`notes` tool), from the stored items; undefined when never. */
export function notesFrom(history: readonly ChatHistoryItem[]): string | undefined {
  for (let index = history.length - 1; index >= 0; index--) {
    const { role, payload } = history[index] as ChatHistoryItem;
    if (role === "context" && isChange(payload) && payload.kind === "notes") return payload.text;
  }
  return undefined;
}

/**
 * What the conversation was last told of its surroundings (context reminders, ADR 0062), from the stored
 * items; undefined for a conversation from before they were journaled.
 */
export function toldFrom(history: readonly ChatHistoryItem[]): ToldContext | undefined {
  for (let index = history.length - 1; index >= 0; index--) {
    const { role, payload } = history[index] as ChatHistoryItem;
    if (role === "context" && isChange(payload) && payload.kind === "reminded") return payload.told;
  }
  return undefined;
}

/** The conversation the model saw, rebuilt from the stored items. */
export function toModelMessages(history: readonly ChatHistoryItem[]): Message[] {
  let messages: Message[] = [];
  for (const item of history) {
    const timestamp = Date.parse(item.at);
    const { payload } = item;
    if (item.role === "user") {
      const stored = isMessage(payload) && payload.role === "user" ? payload : undefined;
      messages.push(stored ?? ({ role: "user", content: item.text, timestamp } satisfies UserMessage));
    } else if (item.role === "assistant") {
      // An answer kept without the provider's message (stopped by an older service) goes back as text.
      messages.push(
        isMessage(payload) && payload.role === "assistant" ? payload : plainAssistant(item.text, timestamp),
      );
    } else if (isChange(payload)) {
      // Notes, directories and reminders are not messages: the reminders' text is in the user messages.
      if (payload.kind === "compacted") messages = [...payload.messages];
      else if (payload.kind === "message") messages.push(payload.message);
      else if (payload.kind === "pruned") {
        const stubs = new Map(payload.results.map(({ toolCallId, text }) => [toolCallId, text]));
        messages = messages.map((message) => {
          const text = message.role === "toolResult" ? stubs.get(message.toolCallId) : undefined;
          return text === undefined || message.role !== "toolResult"
            ? message
            : { ...message, content: [{ type: "text", text }] };
        });
      }
    }
  }
  return closeOpenToolCalls(messages);
}

const REMINDER_BLOCK = /<system-reminder>[\s\S]*?<\/system-reminder>\s*/g;

/**
 * The messages with the loop's `<system-reminder>` blocks taken out of user messages (context and plan
 * reminders): what a summary quotes as the user's words or summarises from a transcript. A summary tells
 * the surroundings again on its own (`compactedMessages` `lossless.reminder`).
 */
export function withoutReminders(messages: readonly Message[]): Message[] {
  return messages.map((message) => {
    if (message.role !== "user") return message;
    if (typeof message.content === "string")
      return { ...message, content: message.content.replace(REMINDER_BLOCK, "").trim() };
    return {
      ...message,
      content: message.content.map((block) =>
        block.type === "text" ? { ...block, text: block.text.replace(REMINDER_BLOCK, "").trim() } : block,
      ),
    };
  });
}

/**
 * Text kept without the provider's message (a stopped answer), as an answer from a model no provider
 * knows: every provider treats it as foreign history and keeps only the text.
 */
export function plainAssistant(text: string, timestamp: number): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "vidar",
    model: "stored-text",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp,
  };
}

const NOT_RUN = "This tool call did not finish: the turn was stopped before it ran.";

/**
 * Every tool call answered: providers refuse a conversation where a tool call has no result. Missing
 * results are added right after the ones that did arrive, saying the call did not finish.
 */
export function closeOpenToolCalls(messages: readonly Message[]): Message[] {
  const closed: Message[] = [];
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index] as Message;
    closed.push(message);
    if (message.role !== "assistant") continue;
    const calls = message.content.filter((block): block is ToolCall => block.type === "toolCall");
    if (calls.length === 0) continue;
    const answered = new Set<string>();
    while (messages[index + 1]?.role === "toolResult") {
      const result = messages[++index] as ToolResultMessage;
      answered.add(result.toolCallId);
      closed.push(result);
    }
    for (const call of calls) {
      if (answered.has(call.id)) continue;
      closed.push({
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: NOT_RUN }],
        isError: true,
        timestamp: message.timestamp,
      });
    }
  }
  return closed;
}
