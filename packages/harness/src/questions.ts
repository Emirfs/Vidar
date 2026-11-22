/**
 * The `ask` tool: the agent asks the user something it cannot decide alone. The engine turns the call
 * into a `question` run event and waits, like an approval, until the user answers or stops the run.
 */
import { ToolError } from "./paths.ts";
import type { HarnessTool } from "./tools.ts";

const MAX_OPTIONS = 8;

export interface Question {
  question: string;
  options: string[];
  allowText: boolean;
}

/** `ask` resolves with the user's answer, or undefined when the run stopped first. */
export function askTool(ask: (question: Question) => Promise<string | undefined>): HarnessTool {
  return {
    definition: {
      name: "ask",
      description:
        "Ask the user a question and wait for the answer. Use it only for decisions you cannot make from " +
        "the code or the instructions. Offer options when there are clear choices; allow_text lets the user " +
        "answer in their own words (always allowed when there are no options).",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", minLength: 1, description: "The question, short and specific." },
          options: {
            type: "array",
            maxItems: MAX_OPTIONS,
            items: { type: "string", minLength: 1 },
            description: "Answers the user can pick with one click.",
          },
          allow_text: { type: "boolean", description: "Whether the user may type an answer. Default: true." },
        },
        required: ["question"],
        additionalProperties: false,
      },
    },
    needsApproval: false,
    async prepare(args) {
      const question = String(args.question).trim();
      const options = Array.isArray(args.options)
        ? [...new Set((args.options as string[]).map((option) => option.trim()).filter(Boolean))]
        : [];
      const allowText = options.length === 0 || args.allow_text !== false;
      if (question === "") throw new ToolError("question is empty.");
      return {
        summary: question,
        async run() {
          const answer = await ask({ question, options, allowText });
          return answer === undefined
            ? { ok: false, output: "The run was stopped before the user answered." }
            : { ok: true, output: `The user answered: ${answer}` };
        },
      };
    },
  };
}
