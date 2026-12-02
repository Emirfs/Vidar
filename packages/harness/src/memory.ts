/**
 * The agent's persistent memory (F10; cards since ADR 0028): one `memory` tool over the user's
 * `MemoryAccess`, which the service keeps per user across chats and runs. Search goes in three steps, each
 * cheaper than reading everything: recall lists matching cards by title, get reads the chosen ones whole
 * with their source, and the source (a session) can be read with the agent tools. Reading runs unasked;
 * storing and deleting (retain, forget) are `write` calls, so "Always ask" asks before the agent changes
 * what it knows.
 */
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalPositiveInt, optionalString, stringArg, type ToolArgs } from "./tools.ts";
import { MEMORY_KINDS, type MemoryAccess, type MemoryCardKind, type MemoryItem } from "./turn.ts";

const ACTIONS = ["recall", "get", "retain", "forget", "reflect"] as const;
type Action = (typeof ACTIONS)[number];
const DEFAULT_RECALL = 8;
/** What reflect shows at most; recall with a query or a filter reaches the rest. */
const REFLECT_CHARS = 30_000;
const SUMMARY_CHARS = 160;

const label = (item: MemoryItem): string => {
  const tags = item.tags.length > 0 ? ` [${item.tags.join(", ")}]` : "";
  const kind = item.kind ? `${item.kind}${item.pinned ? ", pinned" : ""}: ` : item.pinned ? "pinned: " : "";
  return `${item.id}${tags} (${item.updatedAt.slice(0, 10)})`.concat(kind ? ` ${kind}` : ": ");
};

function render(item: MemoryItem): string {
  return `- ${label(item)}${item.text}`;
}

/** The first step of a search: what each card is about, not what it says. */
function line(item: MemoryItem): string {
  return `- ${label(item)}${item.title ?? clip(item.text)}`;
}

/** The second step: the whole card and where it came from. */
function whole(item: MemoryItem): string {
  return [
    `## ${item.id}${item.title ? ` — ${item.title}` : ""}`,
    item.text,
    `(${[item.kind, item.source && `from ${item.source}`, `changed ${item.updatedAt.slice(0, 10)}`, item.tags.length > 0 && `tags ${item.tags.join(", ")}`].filter(Boolean).join("; ")})`,
  ].join("\n");
}

/** The fixed block a new session starts with (ADR 0028): what the agent must know about the user first. */
export function pinnedBlock(items: readonly MemoryItem[]): string | undefined {
  if (items.length === 0) return undefined;
  return [
    "What you remember about this user (pinned memory; recall finds the rest):",
    ...items.map((item) => `- ${item.text} (${item.id})`),
  ].join("\n");
}

const clip = (text: string) => (text.length > SUMMARY_CHARS ? `${text.slice(0, SUMMARY_CHARS - 1)}…` : text);

function tagsArg(args: ToolArgs): string[] {
  const value = args.tags;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((tag) => typeof tag !== "string"))
    throw new ToolError('"tags" must be a list of words.');
  return value as string[];
}

function kindArg(args: ToolArgs): MemoryCardKind | undefined {
  const kind = optionalString(args, "kind");
  if (kind === undefined) return undefined;
  if (!(MEMORY_KINDS as readonly string[]).includes(kind))
    throw new ToolError(`kind must be one of ${MEMORY_KINDS.join(", ")}.`);
  return kind as MemoryCardKind;
}

function idsArg(args: ToolArgs): string[] {
  const value = args.ids;
  if (!Array.isArray(value) || value.length === 0 || value.some((id) => typeof id !== "string"))
    throw new ToolError('"ids" must list the memory ids recall showed.');
  return value as string[];
}

export function memoryTool(access: MemoryAccess): HarnessTool {
  return {
    definition: {
      name: "memory",
      description:
        "Your memory of this user that lasts across chats and runs, as cards. Search in steps: recall lists " +
        "matching cards by title (filter by kind, tag, since); get reads the chosen ones whole with their " +
        "source. retain stores one durable card: who the user is, their projects, preferences, decisions, " +
        "lessons and conventions, not the state of the current task, and never passwords, tokens or other " +
        "secrets; a near-identical card is updated instead of duplicated, and replaces marks an outdated one. " +
        "pinned cards (and preferences) are shown to every new session, so pin only what always matters. " +
        "forget deletes one card by id. reflect lists everything so you can merge duplicates and fix stale " +
        "cards. The user can see, undo and delete every memory.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...ACTIONS] },
          query: { type: "string", description: "recall: words to look for; empty gives the newest." },
          limit: {
            type: "integer",
            minimum: 1,
            description: `recall: how many to return. Default ${DEFAULT_RECALL}.`,
          },
          kind: {
            type: "string",
            enum: [...MEMORY_KINDS],
            description: "recall: only this kind. retain: the card's kind.",
          },
          tag: { type: "string", description: "recall: only cards with this tag." },
          since: { type: "string", description: "recall: only cards changed since this date (YYYY-MM-DD)." },
          ids: { type: "array", items: { type: "string" }, description: "get: the cards to read whole." },
          text: {
            type: "string",
            minLength: 1,
            description: "retain: the card, one or two self-contained sentences.",
          },
          title: { type: "string", description: "retain: a few words recall shows for it." },
          tags: {
            type: "array",
            items: { type: "string", minLength: 1 },
            description: "retain: a few short lowercase words to find it by (a project, a topic).",
          },
          pinned: { type: "boolean", description: "retain: show it to every new session." },
          replaces: { type: "string", description: "retain: the id of the card this one corrects." },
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
          const limit = optionalPositiveInt(args, "limit") ?? DEFAULT_RECALL;
          const kind = kindArg(args);
          const tag = optionalString(args, "tag")?.trim();
          const since = optionalString(args, "since")?.trim();
          const filter = { ...(kind ? { kind } : {}), ...(tag ? { tag } : {}), ...(since ? { since } : {}) };
          return {
            summary: query === "" ? "recall the newest memories" : `recall: ${clip(query)}`,
            tier: "read",
            async run() {
              const items = await access.recall(query, limit, filter);
              if (items.length === 0)
                return { ok: true, output: query === "" ? "You remember nothing yet." : "Nothing matches." };
              // Without get, the cards come whole as before; with it, titles first (ADR 0028).
              if (!access.get) return { ok: true, output: items.map(render).join("\n") };
              return {
                ok: true,
                output: `${items.map(line).join("\n")}\n\nRead the ones you need whole with get and their ids.`,
              };
            },
          };
        }
        case "get": {
          const ids = idsArg(args);
          const get = access.get;
          if (!get) throw new ToolError("recall shows whole cards here; get is not needed.");
          return {
            summary: `read memories ${ids.join(", ")}`,
            tier: "read",
            async run() {
              const items = await get(ids);
              if (items.length === 0)
                return { ok: false, output: "None of these ids exists; recall shows the ids." };
              return { ok: true, output: items.map(whole).join("\n\n") };
            },
          };
        }
        case "retain": {
          const text = stringArg(args, "text").trim();
          if (text === "") throw new ToolError("text is empty.");
          const tags = tagsArg(args);
          const kind = kindArg(args);
          const title = optionalString(args, "title")?.trim();
          const replaces = optionalString(args, "replaces")?.trim();
          const pinned = args.pinned === true;
          return {
            summary: `remember${pinned ? " (pinned)" : ""}: ${clip(text)}`,
            tier: "write",
            async run() {
              const item = await access.retain(text, tags, {
                ...(kind ? { kind } : {}),
                ...(title ? { title } : {}),
                ...(pinned ? { pinned } : {}),
                ...(replaces ? { replaces } : {}),
              });
              return {
                ok: true,
                output: `Remembered as ${item.id}${replaces ? `, replacing ${replaces}` : ""}.`,
              };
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
              const rows: string[] = [];
              let size = 0;
              for (const item of items) {
                const row = render(item);
                if (size + row.length > REFLECT_CHARS) break;
                rows.push(row);
                size += row.length + 1;
              }
              const rest =
                rows.length < items.length
                  ? `\n(${items.length - rows.length} older ones not shown: recall them with a query or a filter.)`
                  : "";
              return {
                ok: true,
                output:
                  `${items.length} memories, newest change first:\n${rows.join("\n")}${rest}\n\n` +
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
