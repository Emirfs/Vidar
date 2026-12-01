/**
 * Context notes (F10): a small notebook the main agent keeps with the `notes` tool. They are not part of the
 * system prompt (that would cost its prompt cache on every write, ADR 0028): the write call itself carries
 * them, and the loop puts them back where the conversation loses that call (a restored session, a
 * compaction, a rewind). Each change is reported as a `notes` conversation change for storage.
 */
import { type HarnessTool, optionalString, stringArg } from "./tools.ts";

/** Where the loop keeps the notebook; `write` replaces it whole. */
export interface Notebook {
  read(): string;
  write(text: string): void;
}

/** The notebook as the loop shows it again; nothing while it is empty. */
export function notesSection(text: string): string[] {
  if (text.trim() === "") return [];
  return ["", "Your notes (kept with the notes tool; they survive summaries):", "<notes>", text, "</notes>"];
}

export function notesTool(notebook: Notebook): HarnessTool {
  return {
    definition: {
      name: "notes",
      description:
        "Your notebook for this session: facts, decisions and paths you will need later. It survives when " +
        "older messages are summarised or rewound. read returns it; write replaces the whole notebook with " +
        "text, so include what you keep.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["read", "write"] },
          text: { type: "string", description: "write: the new notebook, replacing the old one." },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    // Only the agent's own context changes; nothing in the folder or outside.
    tier: "read",
    async prepare(args) {
      if (stringArg(args, "action") === "read") {
        return {
          summary: "read notes",
          async run() {
            const text = notebook.read();
            return { ok: true, output: text === "" ? "Your notebook is empty." : text };
          },
        };
      }
      const text = optionalString(args, "text")?.trim() ?? "";
      return {
        summary: "write notes",
        async run() {
          notebook.write(text);
          return {
            ok: true,
            output:
              text === ""
                ? "Your notebook is now empty."
                : `Notes saved (${Buffer.byteLength(text, "utf8")} bytes).`,
          };
        },
      };
    },
  };
}
