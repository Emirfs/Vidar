/**
 * The conversation shapes every model call speaks, independent of any provider: what goes in (a system
 * prompt, messages, tools), what streams back, and the final assistant message. Provider clients in this
 * package translate them to and from each wire format.
 */

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

export interface TextContent {
  type: "text";
  text: string;
  /** Opaque provider data that must go back unchanged with the text (some APIs sign their output). */
  textSignature?: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  /** Opaque provider data that must go back unchanged so the model can continue its reasoning. */
  thinkingSignature?: string;
  /** The provider hid this reasoning; the signature carries it in encrypted form. */
  redacted?: boolean;
}

export interface ImageContent {
  type: "image";
  /** Base64. */
  data: string;
  mimeType: string;
}

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: JsonObject;
  /** Opaque provider data tied to this call (Gemini thought signatures). */
  thoughtSignature?: string;
  /** Set when the model's arguments were not valid JSON; `arguments` is then `{}`. */
  argumentsError?: string;
}

/**
 * The provider's own summary of the conversation before it (remote compaction, `Context.compaction`). It
 * stands in for the messages it summarises and goes first in every later request. Only the provider and model
 * that wrote it read it back; for any other it is the readable summary, when there is one.
 */
export interface CompactionContent {
  type: "compaction";
  /** The summary as text the user and another model can read; empty when the provider encrypts it (OpenAI). */
  summary: string;
  /** The block or item exactly as the provider returned it (JSON), sent back unchanged. */
  signature: string;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Part of `cacheWrite` kept for an hour (billed higher by Anthropic). */
  cacheWrite1h?: number;
  /**
   * How long the provider keeps what this call wrote to or read from its prompt cache, counted from the call,
   * when its documentation guarantees a lifetime (OpenAI GPT-5.6 and later: 30 minutes, renewed by each read).
   */
  cacheTtlMs?: number;
  /** Part of `output` spent on reasoning, when the provider says. */
  reasoning?: number;
  totalTokens: number;
  /** Dollars, from the model catalog unless the provider reported its own charge. */
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
}

export type StopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export interface UserMessage {
  role: "user";
  content: string | (TextContent | ImageContent)[];
  timestamp: number;
  /**
   * The thinking level in force from this message on, recorded where the conversation's level was set or
   * changed (ADR 0065). The caller sends the first one as `Context.thinking`, the request's top-level value
   * for the whole conversation; a later one goes as a per-message control before this message where the
   * protocol takes one (`effortControls`), and is left out elsewhere.
   */
  thinking?: ThinkingEffort;
}

export interface AssistantMessage {
  role: "assistant";
  content: (TextContent | ThinkingContent | ToolCall | CompactionContent)[];
  /** The wire protocol that produced it, e.g. `anthropic-messages`. */
  api: string;
  provider: string;
  model: string;
  /** The provider's id for this response, when it gives one. */
  responseId?: string;
  usage: Usage;
  stopReason: StopReason;
  errorMessage?: string;
  timestamp: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: (TextContent | ImageContent)[];
  isError: boolean;
  timestamp: number;
}

export type Message = UserMessage | AssistantMessage | ToolResultMessage;

/** A tool the model may call. `parameters` is a JSON Schema object. */
export interface Tool {
  name: string;
  description: string;
  parameters: JsonObject;
}

/** How hard a reasoning model thinks; the protocol's `ThinkingEffort` lists the same values. */
export type ThinkingEffort = "low" | "medium" | "high";

export interface Context {
  /**
   * Sent only to models whose provider accepts this effort (`thinking.ts`); otherwise the call goes without.
   * In a conversation it is the conversation's level, the first `UserMessage.thinking`: later changes ride on
   * their messages so the request's head stays the same (ADR 0065).
   */
  thinking?: ThinkingEffort;
  systemPrompt?: string;
  messages: Message[];
  tools?: Tool[];
  /**
   * The name of one of `tools` the answer must call. Sent where the protocol can force a tool; dropped (the
   * call goes on unforced) when thinking is on for Anthropic's Messages API or DeepSeek, which refuse both
   * at once.
   */
  toolChoice?: string;
  /** Optional application ceiling including reasoning tokens. */
  outputTokenLimit?: number;
  /** Private inputs must not be reposted to a location other than the selected endpoint. */
  disallowRedirects?: boolean;
  /**
   * Only refresh the provider's prompt cache for this exact request: no answer is written, the usage says what
   * was read. Anthropic's Messages API only; other protocols fail the call at once.
   */
  cacheWarm?: boolean;
  /**
   * How long the provider keeps this request's prompt in its cache, where the protocol lets the caller choose
   * (Anthropic's Messages API). `long`, the default: an hour on a Claude subscription, where a chat's next
   * message often comes more than five minutes later (API keys keep five minutes, whose writes cost less).
   * `short`: five minutes, for a prompt sent again within minutes and then dropped (a helper's loop, a
   * summary's draft and check). `none`: nothing is written, for a prompt sent once.
   */
  cacheLifetime?: "long" | "short" | "none";
  /**
   * The prompt-cache key for a call whose prompt shares nothing with the rest of its session (a helper, a
   * review), so it does not land on the session's cache. Unset: the session id is the key.
   */
  cacheKey?: string;
  /**
   * Have the provider summarise `messages` instead of answering (remote compaction): the answer is a single
   * `compaction` block, or none when the provider wrote no summary. `instructions` replace the provider's own
   * summary prompt where it takes one (Anthropic). Served where `remoteCompaction` holds; any other call fails
   * at once, without a request.
   */
  compaction?: { instructions?: string };
}

/** What a call streams while it runs; `done` or `error` comes last and carries the final message. */
export type AssistantMessageEvent =
  | { type: "start"; partial: AssistantMessage }
  | { type: "text_start"; contentIndex: number; partial: AssistantMessage }
  | { type: "text_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
  | { type: "text_end"; contentIndex: number; content: string; partial: AssistantMessage }
  | { type: "thinking_start"; contentIndex: number; partial: AssistantMessage }
  | { type: "thinking_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
  | { type: "thinking_end"; contentIndex: number; content: string; partial: AssistantMessage }
  | { type: "toolcall_start"; contentIndex: number; partial: AssistantMessage }
  | { type: "toolcall_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
  | { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall; partial: AssistantMessage }
  | { type: "done"; reason: "stop" | "length" | "toolUse"; message: AssistantMessage }
  | { type: "error"; reason: "error" | "aborted"; error: AssistantMessage };

export const emptyUsage = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});
