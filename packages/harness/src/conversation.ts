/**
 * Small rules that keep a conversation valid for every provider when it was cut short: an answer
 * stopped halfway, or tool calls whose results never arrived (stopped turn, service restart).
 */
import type { AssistantMessage, Message, ToolCall, ToolResultMessage } from "@cockpit/llm";

/**
 * Text kept without the provider's message (a stopped answer), as an answer from a model no provider
 * knows: every provider treats it as foreign history and keeps only the text.
 */
export function plainAssistant(text: string, timestamp: number): AssistantMessage {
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
