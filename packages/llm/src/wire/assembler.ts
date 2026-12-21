/**
 * Builds an assistant message from a provider's stream and emits Vidar's events for it. Every wire client
 * feeds it the same way: open a block under a key of its choosing, append to it, close it, finish.
 */
import type { ModelSpec } from "../catalog.ts";
import { costOf } from "../catalog.ts";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  type CompactionContent,
  emptyUsage,
  type JsonObject,
  type StopReason,
  type TextContent,
  type ThinkingContent,
  type ToolCall,
  type Usage,
} from "../messages.ts";

type Open =
  | { kind: "text"; index: number; block: TextContent }
  | { kind: "thinking"; index: number; block: ThinkingContent }
  | { kind: "toolCall"; index: number; block: ToolCall; json: string };

/** Parses streamed tool arguments; a model that wrote broken JSON gets `{}` and an error it can read. */
export function parseArguments(json: string): { arguments: JsonObject; argumentsError?: string } {
  if (json.trim() === "") return { arguments: {} };
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      return { arguments: value as JsonObject };
    return { arguments: {}, argumentsError: "The tool arguments were not a JSON object." };
  } catch (error) {
    return {
      arguments: {},
      argumentsError: `The tool arguments were not valid JSON (${error instanceof Error ? error.message : String(error)}).`,
    };
  }
}

export class Assembler {
  readonly message: AssistantMessage;
  readonly #open = new Map<string, Open>();
  readonly #emit: (event: AssistantMessageEvent) => void;
  readonly #model: ModelSpec;
  #ended = false;

  constructor(provider: string, model: ModelSpec, emit: (event: AssistantMessageEvent) => void) {
    this.#model = model;
    this.#emit = emit;
    this.message = {
      role: "assistant",
      content: [],
      api: model.api,
      provider,
      model: model.id,
      usage: emptyUsage(),
      stopReason: "stop",
      timestamp: Date.now(),
    };
  }

  start(): void {
    this.#emit({ type: "start", partial: this.message });
  }

  get ended(): boolean {
    return this.#ended;
  }

  /** True once any text, reasoning or tool call has started. */
  get hasContent(): boolean {
    return this.message.content.length > 0;
  }

  hasToolCalls(): boolean {
    return this.message.content.some((block) => block.type === "toolCall");
  }

  text(key: string, delta: string): TextContent {
    const open = this.#ensure(key, "text");
    if (open.kind !== "text") throw new Error(`Block ${key} is not text`);
    if (delta) {
      open.block.text += delta;
      this.#emit({ type: "text_delta", contentIndex: open.index, delta, partial: this.message });
    }
    return open.block;
  }

  thinking(key: string, delta: string): ThinkingContent {
    const open = this.#ensure(key, "thinking");
    if (open.kind !== "thinking") throw new Error(`Block ${key} is not thinking`);
    if (delta) {
      open.block.thinking += delta;
      this.#emit({ type: "thinking_delta", contentIndex: open.index, delta, partial: this.message });
    }
    return open.block;
  }

  /** Opens a tool call; later argument fragments go through `toolArguments`. */
  toolCall(key: string, id: string, name: string): ToolCall {
    const existing = this.#open.get(key);
    if (existing?.kind === "toolCall") return existing.block;
    if (existing) this.close(key);
    const block: ToolCall = { type: "toolCall", id, name, arguments: {} };
    const index = this.message.content.push(block) - 1;
    this.#open.set(key, { kind: "toolCall", index, block, json: "" });
    this.#emit({ type: "toolcall_start", contentIndex: index, partial: this.message });
    return block;
  }

  toolArguments(key: string, delta: string): void {
    const open = this.#open.get(key);
    if (open?.kind !== "toolCall" || !delta) return;
    open.json += delta;
    this.#emit({ type: "toolcall_delta", contentIndex: open.index, delta, partial: this.message });
  }

  /** Replaces a tool call's streamed argument text, for providers that send the arguments whole at the end. */
  setToolArguments(key: string, json: string): void {
    const open = this.#open.get(key);
    if (open?.kind === "toolCall") open.json = json;
  }

  /** Adds a compaction block, which providers send whole: it streams no deltas, the final message carries it. */
  compaction(summary: string, signature: string): CompactionContent {
    const block: CompactionContent = { type: "compaction", summary, signature };
    this.message.content.push(block);
    return block;
  }

  isOpen(key: string): boolean {
    return this.#open.has(key);
  }

  close(key: string): void {
    const open = this.#open.get(key);
    if (!open) return;
    this.#open.delete(key);
    if (open.kind === "text") {
      this.#emit({
        type: "text_end",
        contentIndex: open.index,
        content: open.block.text,
        partial: this.message,
      });
    } else if (open.kind === "thinking") {
      this.#emit({
        type: "thinking_end",
        contentIndex: open.index,
        content: open.block.thinking,
        partial: this.message,
      });
    } else {
      const parsed = parseArguments(open.json);
      open.block.arguments = parsed.arguments;
      if (parsed.argumentsError) open.block.argumentsError = parsed.argumentsError;
      this.#emit({
        type: "toolcall_end",
        contentIndex: open.index,
        toolCall: open.block,
        partial: this.message,
      });
    }
  }

  closeAll(): void {
    for (const key of [...this.#open.keys()]) this.close(key);
  }

  /** Sets token counts and prices them from the catalog. */
  setUsage(tokens: Omit<Usage, "totalTokens" | "cost">): void {
    const totalTokens = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    this.message.usage = { ...tokens, totalTokens, cost: costOf(this.#model.prices, tokens) };
  }

  finish(reason: Exclude<StopReason, "error" | "aborted">): AssistantMessage {
    this.closeAll();
    this.#ended = true;
    this.message.stopReason = reason;
    this.#emit({ type: "done", reason, message: this.message });
    return this.message;
  }

  fail(errorMessage: string, aborted: boolean): AssistantMessage {
    this.closeAll();
    this.#ended = true;
    const reason = aborted ? "aborted" : "error";
    this.message.stopReason = reason;
    this.message.errorMessage = errorMessage;
    this.#emit({ type: "error", reason, error: this.message });
    return this.message;
  }

  #ensure(key: string, kind: "text" | "thinking"): Open {
    const existing = this.#open.get(key);
    if (existing) return existing;
    const block: TextContent | ThinkingContent =
      kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" };
    const index = this.message.content.push(block) - 1;
    const open: Open =
      block.type === "text" ? { kind: "text", index, block } : { kind: "thinking", index, block };
    this.#open.set(key, open);
    this.#emit({
      type: kind === "text" ? "text_start" : "thinking_start",
      contentIndex: index,
      partial: this.message,
    });
    return open;
  }
}
