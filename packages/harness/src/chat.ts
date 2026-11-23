/**
 * Chats run cockpit's agent loop (engine.ts) in the chat's folder, with every tool a run has. The service
 * stores what the loop reports; this file turns those stored rows back into the model's conversation, so
 * a chat goes on after the service restarted, and starts a chat's session.
 */
import type { Llm, Message, UserMessage } from "@cockpit/llm";
import { closeOpenToolCalls, plainAssistant } from "./conversation.ts";
import type { DeviceAccess } from "./devices.ts";
import { type AgentHandle, type AgentSink, type ConversationChange, startAgent } from "./engine.ts";

/**
 * A stored chat row as the conversation needs it. `user` and `assistant` rows are what people see;
 * `context` rows hold the rest of what the model saw: tool results and compactions.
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

/** Our own stored payloads, checked before they are replayed: a damaged row must not break the chat. */
function isMessage(value: unknown): value is Message {
  if (!isObject(value)) return false;
  if (value.role === "user") return typeof value.content === "string" || Array.isArray(value.content);
  if (value.role === "assistant") return Array.isArray(value.content);
  return value.role === "toolResult" && typeof value.toolCallId === "string" && Array.isArray(value.content);
}

function isChange(value: unknown): value is ConversationChange {
  if (!isObject(value)) return false;
  if (value.kind === "message") return isMessage(value.message);
  return value.kind === "compacted" && Array.isArray(value.messages) && value.messages.every(isMessage);
}

/** The conversation the model saw, rebuilt from the stored rows. */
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
      if (payload.kind === "compacted") messages = [...payload.messages];
      else messages.push(payload.message);
    }
  }
  return closeOpenToolCalls(messages);
}

export interface ChatStart {
  chatId: string;
  /** Canonical absolute folder the chat's tools work in. */
  cwd: string;
  /** `provider/modelId`. */
  model: string;
  accountId?: string;
  /** The stored conversation so far; empty for a new chat. */
  history: readonly ChatHistoryItem[];
  /** The user's ESP devices, for the device_* tools; only the owner's chats get them. */
  devices?: DeviceAccess;
  /** Added to the system prompt (a device chat says which device it is about). */
  context?: string;
}

/** Starts a chat's session, idle and holding its history; each `send` is one turn of the agent. */
export function startChat(llm: Llm, chat: ChatStart, sink: AgentSink): AgentHandle {
  return startAgent(
    llm,
    {
      sessionId: chat.chatId,
      cwd: chat.cwd,
      model: chat.model,
      accountId: chat.accountId,
      mode: "chat",
      history: toModelMessages(chat.history),
      ...(chat.devices ? { devices: chat.devices } : {}),
      ...(chat.context ? { context: chat.context } : {}),
    },
    sink,
  );
}
