/**
 * The proof a goal tool's `done` takes (ADR 0038): one entry per criterion of the goal, with what shows it is
 * met. The service refuses `done` while a criterion has none; this only reads what the model wrote.
 */
import { ToolError } from "./paths.ts";
import type { ToolArgs } from "./tools.ts";

export interface GoalProofInput {
  /** The criterion's number, from 1, as the goal reminder lists them. */
  criterion: number;
  evidence: string;
}

export const GOAL_PROOF_SCHEMA = {
  type: "array",
  description:
    "done: one entry per criterion of your goal (its number from 1, as your goal reminder lists them) with what shows it is met: a bus frame, a photo in camera/, a file, a tool result, the owner's words. done is refused while a criterion has none.",
  items: {
    type: "object",
    properties: {
      criterion: { type: "integer" },
      evidence: { type: "string" },
    },
    required: ["criterion", "evidence"],
  },
} as const;

/** The `proof` argument, checked for shape. */
export function goalProofArg(args: ToolArgs): GoalProofInput[] {
  const raw = args.proof;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new ToolError("proof is a list of { criterion, evidence }.");
  return raw.map((entry, index) => {
    const item = entry as { criterion?: unknown; evidence?: unknown };
    if (typeof item?.criterion !== "number" || !Number.isInteger(item.criterion) || item.criterion < 1)
      throw new ToolError(`proof[${index}].criterion is the criterion's number, from 1.`);
    if (typeof item.evidence !== "string" || !item.evidence.trim())
      throw new ToolError(`proof[${index}].evidence says what shows criterion ${item.criterion} is met.`);
    return { criterion: item.criterion, evidence: item.evidence.trim() };
  });
}
