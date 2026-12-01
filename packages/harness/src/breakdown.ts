/**
 * Token breakdown of one model call (ADR 0028, M0a): where the prompt's tokens go, estimated at about four
 * characters per token like `compaction.ts`. The provider's usage stays the source of truth for the total;
 * this only splits it, so each later saving can be measured.
 */
import type { Context } from "@cockpit/llm";

export interface ContextBreakdown {
  /** The system prompt without the notes. */
  system: number;
  /** A part of the system prompt the caller names (`notesChars`); 0 since notes left it (ADR 0028). */
  notes: number;
  /** Tool schemas: names, descriptions and parameters. */
  tools: number;
  toolCount: number;
  user: number;
  assistant: number;
  toolResults: number;
  /** Tool results per tool name, largest first, at most `TOP_TOOLS`. */
  byTool: Record<string, number>;
}

const TOP_TOOLS = 8;

const tokens = (chars: number): number => Math.ceil(chars / 4);
const size = (value: unknown): number =>
  typeof value === "string" ? value.length : JSON.stringify(value).length;

/** `notesChars`: the part of the system prompt that is the notes section (0 when it has none). */
export function contextBreakdown(context: Context, notesChars = 0): ContextBreakdown {
  const systemChars = context.systemPrompt?.length ?? 0;
  const tools = context.tools ?? [];
  let user = 0;
  let assistant = 0;
  let toolResults = 0;
  const perTool = new Map<string, number>();
  for (const message of context.messages) {
    const chars = size(message.content);
    if (message.role === "user") user += chars;
    else if (message.role === "assistant") assistant += chars;
    else {
      toolResults += chars;
      perTool.set(message.toolName, (perTool.get(message.toolName) ?? 0) + chars);
    }
  }
  const byTool = Object.fromEntries(
    [...perTool]
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP_TOOLS)
      .map(([name, chars]) => [name, tokens(chars)]),
  );
  return {
    system: tokens(Math.max(0, systemChars - notesChars)),
    notes: tokens(Math.min(notesChars, systemChars)),
    tools: tokens(tools.reduce((sum, tool) => sum + size(tool), 0)),
    toolCount: tools.length,
    user: tokens(user),
    assistant: tokens(assistant),
    toolResults: tokens(toolResults),
    byTool,
  };
}
