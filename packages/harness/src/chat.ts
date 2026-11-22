/**
 * One answer in a chat: the stored conversation goes to the model, the reply streams back. No tools,
 * no project. The service owns storage; this file owns turning it into model messages.
 */
import type { Account, AssistantMessage, Llm, Message, ModelCall } from "@cockpit/llm";

/** A stored chat message as the turn needs it. Only `user` and `assistant` messages reach the model. */
export interface ChatHistoryItem {
  role: "user" | "assistant";
  text: string;
  at: string;
  /** For assistant messages: the provider's full message, replayed as is (thinking, signatures). */
  payload?: unknown;
}

export interface ChatTurnRequest {
  llm: Llm;
  /** `provider/modelId`. */
  model: string;
  accountId?: string;
  /** The conversation so far, ending with the user's new message. */
  history: readonly ChatHistoryItem[];
  /** Stable per chat; lets providers reuse prompt caches. */
  sessionId: string;
  signal: AbortSignal;
  /** Text as the model writes it. */
  onDelta(text: string): void;
}

export interface ChatUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  costIsEstimate: boolean;
}

export interface ChatTurnResult {
  /** ok: a full answer · aborted: stopped by the user · error: the call failed. */
  outcome: "ok" | "aborted" | "error";
  /** The answer, or the part written before a stop or failure. */
  text: string;
  /** ok only: the provider's message, to store and replay with the next turn. */
  payload?: AssistantMessage;
  /** `provider/modelId` that answered. */
  model?: string;
  usage?: ChatUsage;
  error?: string;
  /** Account switches after limits, in words. */
  notes: string[];
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Our own stored payload, checked before it is replayed: a damaged row must not break the chat. */
function isAssistantMessage(value: unknown): value is AssistantMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    value.role === "assistant" &&
    "content" in value &&
    Array.isArray(value.content)
  );
}

/**
 * An answer kept without the provider's message (a stopped one) is replayed as plain text from a
 * model no provider knows, so every provider treats it as foreign history and keeps only the text.
 */
function plainAssistant(text: string, timestamp: number): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "cockpit",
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

export function toModelMessages(history: readonly ChatHistoryItem[]): Message[] {
  return history.map((item): Message => {
    const timestamp = Date.parse(item.at);
    if (item.role === "user") return { role: "user", content: item.text, timestamp };
    return isAssistantMessage(item.payload) ? item.payload : plainAssistant(item.text, timestamp);
  });
}

export async function chatTurn(request: ChatTurnRequest): Promise<ChatTurnResult> {
  const { signal } = request;
  const notes: string[] = [];
  let partial = "";
  const aborted = (): ChatTurnResult => ({ outcome: "aborted", text: partial.trim(), notes });
  if (signal.aborted) return aborted();

  let call: ModelCall;
  try {
    call = request.llm.call({
      model: request.model,
      ...(request.accountId === undefined ? {} : { accountId: request.accountId }),
      context: {
        systemPrompt: [
          "You are cockpit's assistant, chatting with its user on their own computer.",
          `Today's date: ${new Date().toISOString().slice(0, 10)}`,
          "Answer in the language the user writes in. Be direct and concise unless asked for depth.",
          "In this chat you have no tools: you cannot read files, open folders or run commands, and you must never write",
          "tool calls or commands as if you ran them. When the user asks for work on their files or projects, say so in one",
          "sentence and tell them to start a run on that folder (Runs, or Ctrl+K → New run), where the agent has tools.",
          "Format with Markdown when it helps: lists, tables, fenced code blocks with a language.",
        ].join("\n"),
        messages: toModelMessages(request.history),
      },
      signal,
      sessionId: request.sessionId,
      onSwitch: (from: Account, to: Account, reason: string) => {
        notes.push(`Account "${from.label}" hit a limit (${reason}); switched to "${to.label}".`);
      },
    });
  } catch (error) {
    return { outcome: "error", text: "", error: errorText(error), notes };
  }

  const streaming = (async () => {
    try {
      for await (const event of call.events) {
        if (event.type !== "text_delta" || signal.aborted) continue;
        partial += event.delta;
        request.onDelta(event.delta);
      }
    } catch {
      // The call's result reports failures; the stream only feeds the live draft.
    }
  })();

  // The abort wins even if the provider ignores the signal, so a stop never waits on the network.
  const { promise: stopped, resolve: wake } = Promise.withResolvers<undefined>();
  const onAbort = (): void => wake(undefined);
  signal.addEventListener("abort", onAbort, { once: true });
  let message: AssistantMessage | undefined;
  try {
    message = await Promise.race([call.result(), stopped]);
  } catch (error) {
    if (signal.aborted) return aborted();
    return { outcome: "error", text: partial.trim(), error: errorText(error), notes };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  if (message === undefined || message.stopReason === "aborted" || signal.aborted) return aborted();
  await streaming;

  const account = call.account();
  const { usage } = message;
  const result: ChatTurnResult = {
    outcome: "ok",
    text: message.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n")
      .trim(),
    model: `${message.provider}/${message.model}`,
    usage: {
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
      costUsd: usage.cost.total,
      costIsEstimate: account?.kind === "oauth",
    },
    notes,
  };
  if (message.stopReason === "error") {
    return { ...result, outcome: "error", error: message.errorMessage ?? "The model call failed." };
  }
  if (message.stopReason === "length")
    notes.push("The model hit its output limit; the answer may be cut off.");
  return { ...result, payload: message };
}
