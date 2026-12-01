/**
 * CAD tools (ADR 0023): the agent draws in the CAD pane beside the conversation, which runs SolidCraft's
 * editor. Every call goes through the service to the window that holds the design, so the user watches
 * each step as it happens (SolidCraft's agent cursor glides to each command) and can edit by hand at the
 * same time. After a change the pane saves the design as the next revision, by the agent, named by `step`.
 *
 * The tools follow SolidCraft's own MCP tools, so its modeling guides (`cad-guides/`, read with
 * `cad_guide`) apply as they are written.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DesignComment, RunEvent } from "@cockpit/protocol";
import { ToolError } from "./paths.ts";
import type { BoardAccess } from "./pcb.ts";
import { type HarnessTool, optionalString, stringArg, type ToolOutcome, type ToolTier } from "./tools.ts";

/** A design as the agent sees it in a list. */
export interface CadDesignInfo {
  id: string;
  name: string;
  description: string;
  revision: number;
  ownerName: string;
  sharing: "private" | "team";
  updatedAt: string;
  /** Made in (or bound to) this conversation. */
  here: boolean;
}

/** One call into the pane, as the service relays it (`CadCall` in the protocol). */
export interface CadCallInput {
  op: "request" | "execute" | "commands" | "capture" | "save";
  method?: string;
  command?: string;
  params?: unknown;
  maxWidth?: number;
  summary?: string;
}

export const CAD_EXPORT_FORMATS = ["step", "iges", "stl", "3mf", "obj", "glb", "json"] as const;
export type CadExportFormat = (typeof CAD_EXPORT_FORMATS)[number];

/** What the service offers a session: the designs it may open, and the panes that hold them. */
export interface CadAccess {
  /** The designs the session may open; with `query`, those whose card matches it, best first. */
  list(query?: string): Promise<CadDesignInfo[]>;
  /** What a design is, measures and still has open, with its revisions: read without opening it. */
  details(designId: string): Promise<string>;
  create(input: { name: string; description?: string }): Promise<CadDesignInfo>;
  get(designId: string): Promise<CadDesignInfo>;
  describe(designId: string, description: string): Promise<void>;
  /** The comments pinned to the design, open and resolved. */
  comments(designId: string): Promise<DesignComment[]>;
  /** Answers a comment, as the session owner's agent. */
  reply(commentId: string, text: string): Promise<void>;
  /** Resolves a comment, saying what was done. */
  resolve(commentId: string, note: string): Promise<void>;
  /** Some window's CAD pane holds the design now. */
  holds(designId: string): boolean;
  /**
   * Runs a call in the pane that holds the design, waiting a moment for one to open; with no window, in a
   * headless SolidCraft on the service.
   */
  call(designId: string, call: CadCallInput, signal?: AbortSignal): Promise<unknown>;
  /** Writes the design as a file (`path`, else the design's folder) and returns where it went. */
  exportTo(designId: string, format: CadExportFormat, path?: string): Promise<string>;
  /** Brings a file in as a new design, bound to this conversation. */
  importFile(path: string, name?: string): Promise<CadDesignInfo>;
  /** Circuit boards (ADR 0027), designs too, through the pcb_* tools. */
  boards?: BoardAccess;
}

export const CAD_RULES = [
  "",
  "## CAD (SolidCraft)",
  "You can draw 3D parts in the CAD pane beside the conversation, which runs SolidCraft, a parametric CAD. The user watches every step as it happens and may edit the model by hand at the same time; read the design again (cad_execute inspect_design) before you change something they may have touched.",
  "- Start with cad_design: new for a new part, open for one that exists. Designs are kept with what they measure: before drawing something that may already exist, or when asked about a part someone made, look with cad_design list and a query, and read one with details (no pane needed). Describe what you made with describe, so others find it. Every change is saved as a revision of the design by itself; there is no file to save, open or export in the pane.",
  "- Before you model, read cad_guide modeling (and its reference); editing, mechanisms and sheetmetal for that kind of work. The guides name SolidCraft's MCP tools. Here: batch is cad_batch; execute is cad_execute; measure, inspect_design, body_topology, set_parameter, describe_command, undo and redo are cad_execute with that name as command; screenshot is cad_screenshot; skill_reference is cad_guide; find_commands and list_commands are cad_find_commands. new_design, open, save, export and check_parameters are not available.",
  "- People pin comments to points of a design. cad_comments lists them with where each is pinned (point, body, face); when you fixed one, resolve it with a note saying what you did; if you cannot, reply saying why and leave it open.",
  "- cad_export writes a design as STEP, IGES, STL, 3MF, OBJ, GLB or SolidCraft JSON for other programs, printers and suppliers; cad_import brings a STEP, IGES, STL, KiCad board or SolidCraft file in as a new design. When no window is open you still work on designs: the user sees the result when they open it.",
  "- Give every change a short step (a few words, in the user's language) saying what it does: the user reads it beside the model. Check your work with measure and cad_screenshot before you say it is done.",
];

const GUIDES = ["modeling", "editing", "mechanisms", "sheetmetal"] as const;
const GUIDE_DIR = join(import.meta.dir, "cad-guides");
/** Tool outputs longer than this are cut; a large design's inspection runs to megabytes. */
const OUTPUT_CHARS = 24_000;

/** Commands that only read: they never change the design, so they run unasked and save nothing. */
const READS = new Set([
  "measure",
  "inspect_design",
  "body_topology",
  "describe_command",
  "inspect.measure",
  "engine.describe",
  "selection.get",
  "model.edges",
  "model.faces",
  "note.list",
  "sketch.inspect",
  "joint.inspect",
  "view.status_items",
]);

const isRead = (command: string) =>
  READS.has(command) ||
  command.startsWith("inspect.") ||
  command.startsWith("view.") ||
  command.startsWith("model.");

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** SolidCraft's MCP step names as engine commands (`crates/mcp/src/tools.rs`, `batch` steps). */
export function mapStep(
  command: string,
  params: unknown,
): { command: string; params: Record<string, unknown> } {
  const p = record(params);
  switch (command) {
    case "measure": {
      const { body, summary: _summary, ...rest } = p;
      return {
        command: "inspect.measure",
        params: { ...rest, ...(typeof body === "string" ? { bodies: [body] } : {}) },
      };
    }
    case "set_parameter": {
      const { value, expression, ...rest } = p;
      const given = expression ?? value;
      if (given === undefined) throw new ToolError("set_parameter needs value or expression.");
      return { command: "parameters.change", params: { ...rest, expression: String(given) } };
    }
    case "inspect_design":
      return { command: "document.inspect", params: { ...p, measure: p.measure ?? true } };
    case "describe_command":
      return { command: "engine.describe", params: { command: p.id ?? p.command } };
    case "undo":
      return { command: "edit.undo", params: {} };
    case "redo":
      return { command: "edit.redo", params: {} };
    default:
      return { command, params: p };
  }
}

const show = (value: unknown): string => {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  return text.length > OUTPUT_CHARS
    ? `${text.slice(0, OUTPUT_CHARS)}\n… (${text.length - OUTPUT_CHARS} more characters cut; ask for less, e.g. one body)`
    : (text ?? "null");
};

const designLine = (d: CadDesignInfo) =>
  `${d.id} · ${d.name} · revision ${d.revision}${d.here ? " · this conversation" : ""}${d.sharing === "team" ? " · shared with the team" : ""} · by ${d.ownerName}${d.description ? ` · ${d.description}` : ""}`;

const round = (p: readonly number[]) => `(${p.map((n) => Math.round(n * 100) / 100).join(", ")})`;

/** A comment with where it is pinned, as the agent reads it. */
export function commentLine(c: DesignComment): string {
  const target = c.anchor.target;
  // A board comment (ADR 0027) is pinned to a part, pin, net or trace; a CAD one to a point of a body.
  const where = target
    ? `${target.kind === "board" ? "on the board" : `on ${target.kind} ${target.ref}`} in the ${c.anchor.view === "schematic" ? "schematic" : c.anchor.view === "3d" ? "3D view" : "layout"} at ${round(c.anchor.point.slice(0, 2))}`
    : [
        `at ${round(c.anchor.point)} mm`,
        ...(c.anchor.body ? [`body "${c.anchor.body}"`] : []),
        ...(c.anchor.face !== undefined ? [`face ${c.anchor.face}`] : []),
        ...(c.anchor.normal ? [`normal ${round(c.anchor.normal)}`] : []),
      ].join(", ");
  const replies = c.replies.map((r) => `\n    ${r.authorName}: ${r.text}`).join("");
  const state = c.status === "resolved" ? ` [resolved${c.resolution ? `: ${c.resolution}` : ""}]` : "";
  return `${c.id} · ${c.authorName}: "${c.text}" (${where}, written on revision ${c.revision})${state}${replies}`;
}

interface CommandEntry {
  id: string;
  label?: string;
  params?: string;
  enabled?: boolean;
}

/** The catalog entries that best match `query`'s words, best first. */
export function findCommands(catalog: readonly CommandEntry[], query: string, limit: number): CommandEntry[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9_.]+/)
    .filter(Boolean);
  if (words.length === 0) return [];
  return catalog
    .map((entry) => {
      const id = entry.id.toLowerCase();
      const label = (entry.label ?? "").toLowerCase();
      const params = (entry.params ?? "").toLowerCase();
      let score = 0;
      for (const word of words) {
        if (id === word) score += 10;
        else if (id.includes(word)) score += 4;
        if (label.includes(word)) score += 3;
        if (params.includes(word)) score += 1;
      }
      return { entry, score };
    })
    .filter((found) => found.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
    .slice(0, limit)
    .map((found) => found.entry);
}

/**
 * A pane opening for the first time loads SolidCraft for a few seconds; the app is asked again only when
 * no pane held the design this long after it was asked.
 */
export const ANNOUNCE_AGAIN_MS = 20_000;

export function cadTools(
  access: CadAccess,
  emit: (event: RunEvent) => void,
  now: () => number = Date.now,
): HarnessTool[] {
  /** The design this session works on, set by cad_design new or open. */
  let current: CadDesignInfo | undefined;
  let catalog: CommandEntry[] | undefined;

  const target = async (args: Record<string, unknown>): Promise<CadDesignInfo> => {
    const id = optionalString(args, "design")?.trim();
    if (id) return access.get(id);
    if (!current) throw new ToolError("No design is open: call cad_design with new or open first.");
    return current;
  };

  /** When each design was last shown to the app, so a pane still starting is not asked for twice. */
  const announced = new Map<string, number>();
  const announce = (design: CadDesignInfo) => {
    announced.set(design.id, now());
    emit({ kind: "design", designId: design.id, name: design.name });
  };

  /** Asks the app to show the design beside the conversation when no window holds it, then runs `call`. */
  const inPane = (design: CadDesignInfo, call: CadCallInput) => {
    if (!access.holds(design.id) && now() - (announced.get(design.id) ?? 0) > ANNOUNCE_AGAIN_MS)
      announce(design);
    return access.call(design.id, call);
  };

  /** Makes what the pane holds the design's next revision; nothing is written when nothing changed. */
  const save = async (design: CadDesignInfo, summary: string): Promise<string> => {
    const saved = record(await inPane(design, { op: "save", summary }));
    return typeof saved.revision === "number" && saved.saved === true
      ? `Saved as revision ${saved.revision}.`
      : "Nothing changed in the design.";
  };

  const stepOf = (args: Record<string, unknown>, fallback: string) =>
    (optionalString(args, "step")?.trim() || fallback).slice(0, 200);

  const designParam = {
    type: "string",
    description: "A design id; the one opened with cad_design when left out.",
  } as const;
  const stepParam = {
    type: "string",
    description:
      "What this change does, in a few words in the user's language; the user reads it beside the model.",
  } as const;

  const designTool: HarnessTool = {
    definition: {
      name: "cad_design",
      description:
        "Lists the designs you may open (query: words to find them by what they are or measure), reads one's details without opening it (sizes, volumes, parameters, features, open comments, revisions), starts a new one or opens one in the CAD pane beside the conversation (the user watches it there), or writes what a design is for (describe).",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "details", "new", "open", "describe"] },
          query: {
            type: "string",
            description: "For list: words to look for, e.g. 'sensor box mounting holes'.",
          },
          design: designParam,
          name: { type: "string", description: "For new: the design's name." },
          description: {
            type: "string",
            description:
              "For new and describe: what the part is for, its main sizes and constraints, so it can be found later.",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const action = stringArg(args, "action");
      switch (action) {
        case "list": {
          const query = optionalString(args, "query")?.trim();
          return {
            summary: query ? `Find designs: ${query}` : "List designs",
            async run() {
              const all = await access.list(query);
              return {
                ok: true,
                output:
                  all.length === 0
                    ? query
                      ? "No design matches; try other words, or list without a query."
                      : "No designs yet."
                    : all.map(designLine).join("\n"),
              };
            },
          };
        }
        case "details":
          return {
            summary: "Read a design's details",
            async run() {
              const design = await target(args);
              return { ok: true, output: await access.details(design.id) };
            },
          };
        case "new": {
          const name = (optionalString(args, "name") ?? "").trim();
          if (!name) throw new ToolError("new needs a name.");
          const description = optionalString(args, "description")?.trim();
          return {
            summary: `New design "${name}"`,
            tier: "write",
            async run() {
              current = await access.create({ name, ...(description ? { description } : {}) });
              announce(current);
              return {
                ok: true,
                output: `Design ${current.id} "${current.name}" is open in the CAD pane, empty.`,
              };
            },
          };
        }
        case "open":
          return {
            summary: "Open a design",
            async run() {
              const id = optionalString(args, "design")?.trim();
              if (!id) return { ok: false, output: "open needs design (an id from list)." };
              current = await access.get(id);
              announce(current);
              return {
                ok: true,
                output: `Design ${current.id} "${current.name}" (revision ${current.revision}) is open in the CAD pane. Read it with cad_execute inspect_design before changing it.`,
              };
            },
          };
        case "describe": {
          const description = (optionalString(args, "description") ?? "").trim();
          if (!description) throw new ToolError("describe needs a description.");
          return {
            summary: "Describe the design",
            tier: "write",
            async run() {
              const design = await target(args);
              await access.describe(design.id, description);
              return { ok: true, output: `The description of "${design.name}" is saved.` };
            },
          };
        }
        default:
          throw new ToolError("action is list, details, new, open or describe.");
      }
    },
  };

  const findTool: HarnessTool = {
    definition: {
      name: "cad_find_commands",
      description:
        "Finds SolidCraft commands by words (e.g. 'fillet edge', 'hole thread', 'sheet flange'), with their parameters. cad_execute describe_command gives one command's full schema.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 25,
            description: "At most this many; 8 by default.",
          },
          design: designParam,
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const query = stringArg(args, "query");
      const limit = typeof args.limit === "number" ? Math.min(Math.max(Math.trunc(args.limit), 1), 25) : 8;
      return {
        summary: `Find CAD commands: ${query}`,
        async run() {
          if (!catalog) {
            const list = await inPane(await target(args), { op: "commands" });
            catalog = Array.isArray(list) ? (list as CommandEntry[]) : [];
          }
          const found = findCommands(catalog, query, limit);
          if (found.length === 0) return { ok: true, output: "No command matches; try other words." };
          return {
            ok: true,
            output: found
              .map(
                (c) =>
                  `${c.id}${c.label ? ` (${c.label})` : ""}${c.enabled === false ? " [disabled now]" : ""}\n  ${c.params ?? ""}`,
              )
              .join("\n"),
          };
        },
      };
    },
  };

  const executeTool: HarnessTool = {
    definition: {
      name: "cad_execute",
      description:
        "Runs one SolidCraft command in the CAD pane: an engine command (e.g. solid.box, sketch.create, solid.fillet) or one of measure, inspect_design, body_topology, set_parameter, describe_command, undo, redo. A change is saved as the design's next revision.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          params: { type: "object", description: "The command's parameters." },
          step: stepParam,
          design: designParam,
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      const command = stringArg(args, "command").trim();
      const params = args.params;
      const read = isRead(command);
      const step = stepOf(args, command);
      return {
        summary: read ? `CAD: ${command}` : `CAD: ${step} (${command})`,
        tier: (read ? "read" : "write") satisfies ToolTier,
        async run(): Promise<ToolOutcome> {
          const design = await target(args);
          if (command === "body_topology") {
            const body = record(params).body;
            const [edges, faces] = [
              await inPane(design, { op: "execute", command: "model.edges", params: { body } }),
              await inPane(design, { op: "execute", command: "model.faces", params: { body } }),
            ];
            return {
              ok: true,
              output: show({ body, edges: record(edges).edges, faces: record(faces).faces }),
            };
          }
          const mapped = mapStep(command, params);
          const result =
            mapped.command === "document.inspect" || mapped.command === "engine.describe"
              ? await inPane(design, { op: "request", method: mapped.command, params: mapped.params })
              : await inPane(design, {
                  op: "execute",
                  command: mapped.command,
                  params: mapped.params,
                  ...(read ? {} : { summary: step }),
                });
          if (read) return { ok: true, output: show(result) };
          return { ok: true, output: `${show(result)}\n${await save(design, step)}` };
        },
      };
    },
  };

  const batchTool: HarnessTool = {
    definition: {
      name: "cad_batch",
      description:
        "Runs several SolidCraft commands in one go, as SolidCraft's batch does: all or nothing by default (rollback), steps as in cad_execute. On a failure read failed.index and failed.error, fix that step and send the batch again. The result is saved as one revision.",
      parameters: {
        type: "object",
        properties: {
          commands: {
            type: "array",
            items: {
              type: "object",
              properties: { command: { type: "string" }, params: { type: "object" } },
              required: ["command"],
            },
          },
          rollback: { type: "boolean", description: "Undo the steps before a failed one (default true)." },
          step: stepParam,
          design: designParam,
        },
        required: ["commands", "step"],
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      if (!Array.isArray(args.commands) || args.commands.length === 0)
        throw new ToolError("commands is a list of {command, params}.");
      const steps = args.commands.map((entry, index) => {
        const item = record(entry);
        if (typeof item.command !== "string") throw new ToolError(`Step ${index} has no command.`);
        if (item.command === "body_topology" || item.command === "screenshot")
          throw new ToolError(`${item.command} is a tool, not a step: call it after the batch.`);
        return mapStep(item.command, item.params);
      });
      const step = stepOf(args, `${steps.length} steps`);
      return {
        summary: `CAD: ${step} (${steps.length} steps)`,
        async run(): Promise<ToolOutcome> {
          const design = await target(args);
          const result = record(
            await inPane(design, {
              op: "request",
              method: "engine.batch",
              params: { commands: steps, rollback: args.rollback !== false },
              summary: step,
            }),
          );
          const saved = await save(design, step);
          return { ok: result.failed === undefined, output: `${show(result)}\n${saved}` };
        },
      };
    },
  };

  const screenshotTool: HarnessTool = {
    definition: {
      name: "cad_screenshot",
      description:
        "A picture of the CAD pane as the user sees it, to check your work. view turns the camera first: iso, top, front, back, bottom, left, right, home or fit.",
      parameters: {
        type: "object",
        properties: {
          view: {
            type: "string",
            enum: ["iso", "top", "front", "back", "bottom", "left", "right", "home", "fit"],
          },
          design: designParam,
        },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const view = optionalString(args, "view");
      return {
        summary: `CAD picture${view ? ` (${view})` : ""}`,
        async run(): Promise<ToolOutcome> {
          const design = await target(args);
          if (view)
            await inPane(design, { op: "request", method: "ui.view", params: { view, animate: false } });
          const shot = record(await inPane(design, { op: "capture", maxWidth: 1280 }));
          const url = typeof shot.dataUrl === "string" ? shot.dataUrl : "";
          const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(url);
          if (!match?.[1] || !match[2]) return { ok: false, output: "The pane gave no picture." };
          return {
            ok: true,
            output: `The CAD pane${view ? ` from ${view}` : ""}, ${String(shot.width)}×${String(shot.height)} pixels.`,
            images: [{ mimeType: match[1], data: match[2] }],
          };
        },
      };
    },
  };

  const guideTool: HarnessTool = {
    definition: {
      name: "cad_guide",
      description:
        "SolidCraft's own modeling guides: modeling (parts, enclosures, brackets), editing (changing an existing design), mechanisms (assemblies, joints, motion), sheetmetal. part reference gives command shapes, plane axes and known traps.",
      parameters: {
        type: "object",
        properties: {
          guide: { type: "string", enum: [...GUIDES] },
          part: { type: "string", enum: ["guide", "reference"] },
        },
        required: ["guide"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const guide = stringArg(args, "guide");
      if (!(GUIDES as readonly string[]).includes(guide))
        throw new ToolError(`guide is one of ${GUIDES.join(", ")}.`);
      const reference = optionalString(args, "part") === "reference";
      return {
        summary: `CAD guide: ${guide}${reference ? " reference" : ""}`,
        async run() {
          const file = join(GUIDE_DIR, reference ? `${guide}-reference.md` : `${guide}.md`);
          try {
            return { ok: true, output: readFileSync(file, "utf8") };
          } catch {
            return {
              ok: false,
              output: `The ${guide} guide has no ${reference ? "reference" : "guide"} part.`,
            };
          }
        },
      };
    },
  };

  const commentsTool: HarnessTool = {
    definition: {
      name: "cad_comments",
      description:
        "The comments people pinned to points of a design: list (open ones with where each is pinned; all: true for resolved ones too), resolve one with a note saying what you did, or reply to one.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "resolve", "reply"] },
          comment: { type: "string", description: "For resolve and reply: the comment id." },
          text: { type: "string", description: "For resolve: what you did. For reply: your answer." },
          all: { type: "boolean" },
          design: designParam,
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const action = stringArg(args, "action");
      if (action === "list")
        return {
          summary: "Read the design's comments",
          async run() {
            const design = await target(args);
            const all = (await access.comments(design.id)).filter(
              (c) => args.all === true || c.status === "open",
            );
            if (all.length === 0) return { ok: true, output: "No comments to fix." };
            return { ok: true, output: all.map(commentLine).join("\n") };
          },
        };
      if (action !== "resolve" && action !== "reply")
        throw new ToolError("action is list, resolve or reply.");
      const comment = (optionalString(args, "comment") ?? "").trim();
      const text = (optionalString(args, "text") ?? "").trim();
      if (!comment || !text) throw new ToolError(`${action} needs comment and text.`);
      return {
        summary: action === "resolve" ? `Resolve comment: ${text}` : `Reply to comment: ${text}`,
        tier: "write",
        async run() {
          if (action === "resolve") await access.resolve(comment, text);
          else await access.reply(comment, text);
          return { ok: true, output: action === "resolve" ? "Resolved." : "Replied." };
        },
      };
    },
  };

  const exportTool: HarnessTool = {
    definition: {
      name: "cad_export",
      description:
        "Writes a design's latest revision as a file: step, iges, stl, 3mf, obj, glb, or json (SolidCraft's own). path is where (relative to your folder); by default the design's folder, else Designs in the home folder.",
      parameters: {
        type: "object",
        properties: {
          format: { type: "string", enum: [...CAD_EXPORT_FORMATS] },
          path: { type: "string", description: "The file to write; its extension should match the format." },
          design: designParam,
        },
        required: ["format"],
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args, ctx) {
      const format = stringArg(args, "format") as CadExportFormat;
      if (!CAD_EXPORT_FORMATS.includes(format))
        throw new ToolError(`format is one of ${CAD_EXPORT_FORMATS.join(", ")}.`);
      const given = optionalString(args, "path")?.trim();
      const path = given ? resolve(ctx.root, given) : undefined;
      return {
        summary: `Export the design as ${format.toUpperCase()}${path ? ` to ${path}` : ""}`,
        async run() {
          const design = await target(args);
          if (path) await ctx.beforeWrite(path);
          const written = await access.exportTo(design.id, format, path);
          return { ok: true, output: `Wrote ${written}.` };
        },
      };
    },
  };

  const importTool: HarnessTool = {
    definition: {
      name: "cad_import",
      description:
        "Brings a file in as a new design and opens it: STEP, IGES, STL, a KiCad board (.kicad_pcb) or a SolidCraft design (.sc, .json). path is relative to your folder.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          name: { type: "string", description: "The design's name; the file's name by default." },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args, ctx) {
      const path = resolve(ctx.root, stringArg(args, "path").trim());
      const name = optionalString(args, "name")?.trim();
      return {
        summary: `Bring ${path} in as a design`,
        async run() {
          current = await access.importFile(path, name);
          announce(current);
          return {
            ok: true,
            output: `Design ${current.id} "${current.name}" (revision ${current.revision}) was made from ${path} and is open.`,
          };
        },
      };
    },
  };

  return [
    designTool,
    findTool,
    executeTool,
    batchTool,
    screenshotTool,
    commentsTool,
    exportTool,
    importTool,
    guideTool,
  ];
}
