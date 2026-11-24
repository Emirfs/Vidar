/**
 * Rewind (F10): the main agent folds the exploration of the current turn (searches, reads, dead ends)
 * into a short report. The loop keeps the `rewind` call's result like any other, finishes the model
 * message's calls, and then replaces everything after the turn's user message with the report.
 */
import type { Message } from "@cockpit/llm";
import { closeOpenToolCalls } from "./conversation.ts";
import { ToolError } from "./paths.ts";
import { type HarnessTool, stringArg } from "./tools.ts";

export const REWIND_REPORT_MAX_CHARS = 8000;
const REWIND_HEADER = "[You rewound your exploration of this turn. Your report:]";

/** `onRewind` gets the report once the call runs; the loop applies it after the message's calls. */
export function rewindTool(onRewind: (report: string) => void): HarnessTool {
  return {
    definition: {
      name: "rewind",
      description:
        "Fold this turn's exploration into a report: every message of this turn after the user's message " +
        "(your calls and their results) is replaced by your report, which frees context. Use it after a long " +
        "search or reading many files, once you know what matters. The report must hold everything you still " +
        "need: findings, file paths and line numbers, decisions. Call it alone, as the only call of its message.",
      parameters: {
        type: "object",
        properties: {
          report: {
            type: "string",
            minLength: 1,
            maxLength: REWIND_REPORT_MAX_CHARS,
            description: "What you found and what you will do next.",
          },
        },
        required: ["report"],
        additionalProperties: false,
      },
    },
    // Only the agent's own context changes.
    tier: "read",
    async prepare(args) {
      const report = stringArg(args, "report").trim();
      if (report === "") throw new ToolError("report is empty.");
      if (report.length > REWIND_REPORT_MAX_CHARS) {
        throw new ToolError(`report has ${report.length} characters; at most ${REWIND_REPORT_MAX_CHARS}.`);
      }
      return {
        summary: "rewind this turn's exploration",
        async run() {
          onRewind(report);
          return { ok: true, output: "Rewound: your exploration of this turn is replaced by your report." };
        },
      };
    },
  };
}

/**
 * The conversation after a rewind: everything after the turn's user message (the last user message: within
 * a turn only assistant messages and tool results follow it, and a compaction keeps the turn's request in
 * its user message) is dropped, and the report joins that user message so user and assistant messages still
 * alternate for every provider. Undefined when there is nothing to fold.
 */
export function rewoundMessages(
  messages: readonly Message[],
  report: string,
): { messages: Message[]; removed: number } | undefined {
  const index = messages.findLastIndex((message) => message.role === "user");
  const request = messages[index];
  if (request?.role !== "user" || index === messages.length - 1) return undefined;
  const text = `${REWIND_HEADER}\n${report}`;
  const content =
    typeof request.content === "string"
      ? `${request.content}\n\n${text}`
      : [...request.content, { type: "text" as const, text }];
  return {
    messages: closeOpenToolCalls([...messages.slice(0, index), { ...request, content }]),
    removed: messages.length - 1 - index,
  };
}
