/**
 * Self handover (ADR 0028, M0d): when its context gets full, the agent writes a short handover and the
 * service opens a new conversation that starts from it and goes on with the work. The old conversation
 * stays as it is, linked to the new one both ways; the user types nothing.
 */
import { COMPACT_AT, compactThreshold } from "./compaction.ts";
import { ToolError } from "./paths.ts";
import { type HarnessTool, stringArg } from "./tools.ts";

/** The service's side: opens the new conversation with the handover as its first message; returns its id. */
export type Handover = (text: string) => Promise<string>;

/** Past this share of the context window the loop asks the agent once to hand over. */
export const HANDOVER_AT = 0.6;

/**
 * Prompt tokens past which the agent is asked to hand over: the same share of the compaction threshold as
 * 60 % is of 75 %, so on a 1M-token window it follows the compaction ceiling instead of waiting for 600k.
 */
export function handoverThreshold(window: number): number {
  return (compactThreshold(window) * HANDOVER_AT) / COMPACT_AT;
}

/**
 * What the loop tells the agent once its context is getting full. `call` is how it calls `handover`: by name, or
 * through `call_tool` while its group is mounted (`callFor`, ADR 0064).
 */
export const handoverNudge = (call: string): string =>
  `[Vidar] This conversation's context is getting full. Finish the step you are on, save what must last (notes, memory), then write a short handover and call ${call}, so a fresh conversation goes on with the work. Do not start new large reads first.`;

export function handoverTool(handover: Handover, notes: () => string, onDone: () => void): HarnessTool {
  return {
    definition: {
      name: "handover",
      description:
        "Hand the work over to a new conversation that starts from your handover and goes on at once, when this one's context is full or getting full. Write the handover for an agent that knows nothing of this conversation: the user's goal and preferences, what is done (with paths and commits), decisions, and the next steps, first one first. Your notes go with it. Afterwards answer the user in one line, saying where the work went on.",
      parameters: {
        type: "object",
        properties: { text: { type: "string", minLength: 1, description: "The handover." } },
        required: ["text"],
        additionalProperties: false,
      },
    },
    // A new conversation of the same user, in the same folder, with what the agent may do already.
    tier: "read",
    async prepare(args) {
      const text = stringArg(args, "text").trim();
      if (text === "") throw new ToolError("text is empty.");
      return {
        summary: "hand over to a new conversation",
        async run() {
          const kept = notes().trim();
          const id = await handover(
            kept === "" ? text : `${text}\n\nNotes from before:\n<notes>\n${kept}\n</notes>`,
          );
          onDone();
          return {
            ok: true,
            output: `Handed over: the work goes on in conversation ${id}. Answer the user in one line and stop.`,
          };
        },
      };
    },
  };
}
