/**
 * The agent's persistent memory (F10): one `memory` tool over the user's `MemoryAccess`, which the service
 * keeps per user across chats and runs. Reading (recall, reflect) runs unasked; storing and deleting
 * (retain, forget) are `write` calls, so the "Always ask" mode asks before the agent changes what it knows.
 */
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalPositiveInt, stringArg, type ToolArgs } from "./tools.ts";
import type { MemoryAccess, MemoryItem } from "./turn.ts";

/** The limits the service's store enforces; the tool refuses past them so the model can fix its call. */
export const MEMORY_LIMITS = { textChars: 2000, tags: 8, tagChars: 32, recall: 20, reflect: 200 } as const;

const ACTIONS = ["recall", "retain", "forget", "reflect"] as const;
type Action = (typeof ACTIONS)[number];
const DEFAULT_RECALL = 8;
const SUMMARY_CHARS = 160;

function render(item: MemoryItem): string {
  const tags = item.tags.length > 0 ? ` [${item.tags.join(", ")}]` : "";
  return `- ${item.id}${tags} (${item.updatedAt.slice(0, 10)}): ${item.text}`;
}

const clip = (text: string) => (text.length > SUMMARY_CHARS ? `${text.slice(0, SUMMARY_CHARS - 1)}…` : text);

function tagsArg(args: ToolArgs): string[] {
  const value = args.tags;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((tag) => typeof tag !== "string"))
    throw new ToolError('"tags" must be a list of words.');
  if (value.length > MEMORY_LIMITS.tags) throw new ToolError(`Give at most ${MEMORY_LIMITS.tags} tags.`);
  return value as string[];
}

export function memoryTool(access: MemoryAccess): HarnessTool {
  return {
    definition: {
      name: "memory",
      description:
        "Your memory of this user that lasts across chats and runs. recall finds what you remembered " +
        "(search it when earlier knowledge could help); retain stores one durable fact: who the user is, " +
        "their projects, preferences, decisions and conventions, not the state of the current task, and " +
        "never passwords, tokens or other secrets; a near-identical fact is updated instead of duplicated. " +
        "forget deletes one memory by id when it is wrong or outdated. reflect lists everything so you can " +
        "merge duplicates and fix stale facts. The user can see and delete every memory.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...ACTIONS] },
          query: { type: "string", description: "recall: words to look for; empty gives the newest." },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: MEMORY_LIMITS.recall,
            description: `recall: how many to return. Default ${DEFAULT_RECALL}.`,
          },
          text: {
            type: "string",
            minLength: 1,
            description: `retain: the fact, one or two self-contained sentences (at most ${MEMORY_LIMITS.textChars} characters).`,
          },
          tags: {
            type: "array",
            maxItems: MEMORY_LIMITS.tags,
            items: { type: "string", minLength: 1 },
            description: "retain: a few short lowercase words to find it by (a project, a topic).",
          },
          id: { type: "string", minLength: 1, description: "forget: the memory's id." },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const action = stringArg(args, "action") as Action;
      switch (action) {
        case "recall": {
          const query = typeof args.query === "string" ? args.query.trim() : "";
          const limit = Math.min(optionalPositiveInt(args, "limit") ?? DEFAULT_RECALL, MEMORY_LIMITS.recall);
          return {
            summary: query === "" ? "recall the newest memories" : `recall: ${clip(query)}`,
            tier: "read",
            async run() {
              const items = await access.recall(query, limit);
              if (items.length === 0)
                return { ok: true, output: query === "" ? "You remember nothing yet." : "Nothing matches." };
              return { ok: true, output: items.map(render).join("\n") };
            },
          };
        }
        case "retain": {
          const text = stringArg(args, "text").trim();
          if (text === "") throw new ToolError("text is empty.");
          if (text.length > MEMORY_LIMITS.textChars)
            throw new ToolError(
              `text has ${text.length} characters; keep one fact under ${MEMORY_LIMITS.textChars}.`,
            );
          const tags = tagsArg(args);
          return {
            summary: `remember: ${clip(text)}`,
            tier: "write",
            async run() {
              const item = await access.retain(text, tags);
              return { ok: true, output: `Remembered as ${item.id}.` };
            },
          };
        }
        case "forget": {
          const id = stringArg(args, "id").trim();
          // Looked up now so the user approves a deletion they can read, and never a doomed one.
          const item = (await access.all()).find((candidate) => candidate.id === id);
          if (item === undefined)
            throw new ToolError(`There is no memory ${id}; recall or reflect to see ids.`);
          return {
            summary: `forget: ${clip(item.text)}`,
            tier: "write",
            async run() {
              await access.forget(id);
              return { ok: true, output: `Forgot ${id}.` };
            },
          };
        }
        case "reflect":
          return {
            summary: "review every memory",
            tier: "read",
            async run() {
              const items = await access.all();
              if (items.length === 0) return { ok: true, output: "You remember nothing yet." };
              const shown = items.slice(0, MEMORY_LIMITS.reflect);
              const more =
                items.length > shown.length
                  ? `\n(${items.length - shown.length} older memories not shown.)`
                  : "";
              return {
                ok: true,
                output:
                  `${items.length} memories, newest change first:\n${shown.map(render).join("\n")}${more}\n\n` +
                  "Merge duplicates and fix outdated facts: retain the combined or corrected fact, then " +
                  "forget the ids it replaces. Leave the rest as it is.",
              };
            },
          };
        default:
          throw new ToolError(`action must be one of ${ACTIONS.join(", ")}.`);
      }
    },
  };
}
