/**
 * The `ask` tool: the agent asks the user something it cannot decide alone. The engine turns the call
 * into `question` run events and waits, like an approval, until the user answers or stops the run.
 * Several questions asked at once go out as one set: the user answers each on its own, and the tool
 * returns once every one has an answer.
 */
import type { QuestionSet } from "@vidar/protocol";
import { ToolError } from "./paths.ts";
import type { HarnessTool } from "./tools.ts";

export interface Question {
  question: string;
  options: string[];
  allowText: boolean;
  /** Present when the question is one of several asked in the same call. */
  set?: QuestionSet;
}

/** The most questions one call may ask; more is a form, not a question. */
export const MAX_QUESTIONS = 5;

const QUESTION_PROPERTIES = {
  question: { type: "string", minLength: 1, description: "The question, short and specific." },
  options: {
    type: "array",
    items: { type: "string", minLength: 1 },
    description: "Answers the user can pick with one click.",
  },
  allow_text: { type: "boolean", description: "Whether the user may type an answer. Default: true." },
};

/** One question from the call's arguments; `where` names it in errors. */
function questionOf(raw: Record<string, unknown>, where: string): Omit<Question, "set"> {
  const question = typeof raw.question === "string" ? raw.question.trim() : "";
  if (question === "") throw new ToolError(`${where} is empty.`);
  const options = Array.isArray(raw.options)
    ? [
        ...new Set(
          raw.options
            .filter((option): option is string => typeof option === "string")
            .map((option) => option.trim())
            .filter(Boolean),
        ),
      ]
    : [];
  return { question, options, allowText: options.length === 0 || raw.allow_text !== false };
}

/** `ask` resolves with the user's answer, or undefined when the run stopped first. */
export function askTool(ask: (question: Question) => Promise<string | undefined>): HarnessTool {
  return {
    definition: {
      name: "ask",
      description:
        "Ask the user and wait for the answer. Use it only for decisions you cannot make from the code or " +
        "the instructions. Offer options when there are clear choices; allow_text lets the user answer in " +
        "their own words (always allowed when there are no options). When you have several questions, ask " +
        `them in one call with \`questions\` (2 to ${MAX_QUESTIONS}): the user gets a separate answer for each. ` +
        "Never number several questions inside one `question`.",
      parameters: {
        type: "object",
        properties: {
          ...QUESTION_PROPERTIES,
          questions: {
            type: "array",
            minItems: 2,
            maxItems: MAX_QUESTIONS,
            items: {
              type: "object",
              properties: QUESTION_PROPERTIES,
              required: ["question"],
              additionalProperties: false,
            },
            description: "Several questions at once, each answered on its own. Use instead of `question`.",
          },
        },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const many = Array.isArray(args.questions) ? (args.questions as unknown[]) : undefined;
      if (many !== undefined && args.question !== undefined)
        throw new ToolError("Give either question or questions, not both.");
      if (many !== undefined && many.length > MAX_QUESTIONS)
        throw new ToolError(`Ask at most ${MAX_QUESTIONS} questions at once.`);
      const list =
        many === undefined
          ? [questionOf(args, "question")]
          : many.map((raw, index) =>
              questionOf(
                typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {},
                `questions[${index}].question`,
              ),
            );
      const [first] = list;
      if (first === undefined) throw new ToolError("questions is empty.");
      // One question in a list is still a single question, without a set around it.
      if (list.length === 1)
        return {
          summary: first.question,
          async run() {
            const answer = await ask(first);
            return answer === undefined
              ? { ok: false, output: "The run was stopped before the user answered." }
              : { ok: true, output: `The user answered: ${answer}` };
          },
        };
      return {
        summary: list.map((item) => item.question).join(" · "),
        async run() {
          const id = crypto.randomUUID();
          const answers = await Promise.all(
            list.map((item, index) => ask({ ...item, set: { id, index, count: list.length } })),
          );
          if (answers.some((answer) => answer === undefined))
            return { ok: false, output: "The run was stopped before the user answered every question." };
          return {
            ok: true,
            output: `The user answered:\n${list
              .map((item, index) => `${index + 1}. ${item.question}\n   → ${answers[index]}`)
              .join("\n")}`,
          };
        },
      };
    },
  };
}
