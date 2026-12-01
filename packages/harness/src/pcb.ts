/**
 * Circuit board tools (ADR 0027): the agent draws schematics and boards in the board pane beside the
 * conversation. Every change is a list of board operations the service applies to the latest revision and
 * compiles with tscircuit; each call is one revision, named by its step, which the pane shows as it lands:
 * what changed lights up and the agent's cursor goes there. No window is needed: the service holds the
 * board, so the agent works the same with the app closed.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  BOARD_PARTS,
  BoardOp,
  type BoardSource,
  type DesignComment,
  type LibraryPart,
  type PartHit,
  type PartSearchSource,
  type RunEvent,
  SimulationSetup,
} from "@cockpit/protocol";
import { commentLine } from "./cad.ts";
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalString, stringArg, type ToolOutcome } from "./tools.ts";

/** A board as the agent sees it in a list (a design of kind `board`). */
export interface BoardInfo {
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

/** A problem tscircuit found, as the service reports it. */
export interface BoardProblem {
  level: "error" | "warning";
  /** Design rules (copper, placement), electrical rules, or the schematic's drawing. */
  category?: "drc" | "erc" | "schematic" | "other";
  message: string;
}

/** A revision as the agent reads it: its source, its nets and its problems. */
export interface BoardState {
  revision: number;
  source: BoardSource;
  /** Every net with two or more pins, by name: `R1.pin1`, `U1.VIN`. */
  nets: Record<string, string[]>;
  problems: BoardProblem[];
  ms: number;
}

export type BoardPictureView = "schematic" | "pcb" | "3d";
export type BoardExportFormat = "gerber" | "bom" | "pnp" | "kicad" | "step" | "glb";

/** What the service offers a session for boards. */
export interface BoardAccess {
  /** The boards the session may open; with `query`, those whose card matches it, best first. */
  list(query?: string): Promise<BoardInfo[]>;
  /** What a board is, holds and still has open, with its revisions: read without opening it. */
  details(designId: string): Promise<string>;
  create(input: { name: string; description?: string }): Promise<BoardInfo>;
  get(designId: string): Promise<BoardInfo>;
  describe(designId: string, description: string): Promise<void>;
  read(designId: string): Promise<BoardState>;
  /** Applies operations as the agent; refused whole when one does not apply or the board does not compile. */
  edit(designId: string, ops: BoardOp[], step: string): Promise<BoardState>;
  /** The comments pinned to the board, open and resolved. */
  comments(designId: string): Promise<DesignComment[]>;
  /** Answers a comment, as the session owner's agent. */
  reply(commentId: string, text: string): Promise<void>;
  /** Resolves a comment, saying what was done. */
  resolve(commentId: string, note: string): Promise<void>;
  /** Simulates the latest revision: the result as text, and a chart of its signals when it has any. */
  simulate(
    designId: string,
    setup: SimulationSetup,
  ): Promise<{ text: string; picture?: { data: string; width: number; height: number } }>;
  /** The parts library (phase 5): search a source, bring a part in, list, read one. */
  parts: {
    search(query: string, source: PartSearchSource): Promise<PartHit[]>;
    import(source: "jlc" | "mouser" | "digikey" | "kicad", sourceId: string): Promise<LibraryPart>;
    list(): Promise<LibraryPart[]>;
    get(partId: string): Promise<LibraryPart>;
    /** Starts a CAD design for the part's 3D model, bound to this conversation; its id. */
    makeModel(partId: string): Promise<{ designId: string; name: string }>;
    /** Exports a CAD design as GLB and keeps it as the part's 3D model. */
    linkModel(partId: string, designId: string): Promise<void>;
  };
  /** A board's files (phase 6): written to a folder, KiCad's checks, KiCad's boards brought in. */
  files: {
    export(designId: string, format: BoardExportFormat, folder?: string): Promise<string>;
    kicadCheck(designId: string): Promise<BoardProblem[]>;
    importKicad(path: string, name?: string): Promise<BoardInfo>;
  };
  /** A picture of the schematic, the layout or the board in 3D, PNG in base64. */
  picture(designId: string, view: BoardPictureView): Promise<{ data: string; width: number; height: number }>;
}

export const PCB_RULES = [
  "",
  "## Circuit boards",
  "You can draw circuits in the board pane beside the conversation: a schematic and a printed circuit board in one, kept as data and compiled with tscircuit (placement, routing, schematic, 3D). The user watches every step as it lands and may edit by hand at the same time; read the board (pcb_read) before you change something they may have touched.",
  "- Start with pcb_board: new for a new board, open for one that exists. Boards are designs: look for one that may exist with pcb_board list and a query, read one with details. Describe what you made with describe, so others find it.",
  "- Read pcb_guide once before your first board: element types, props, pin names, footprints and how connections are written.",
  "- Change a board only with pcb_edit: a list of operations (add, set, remove, connect, move, board) applied together as one revision with a short step in the user's language. Build it in steps a person can follow: the board, then parts in groups, then their connections. Every step is checked and compiled; one that does not apply or compile is refused whole with the reason.",
  "- People pin comments to parts, pins, nets and traces of a board. pcb_comments lists them with what each is pinned to; when you fixed one, resolve it with a note saying what you did; if you cannot, reply saying why and leave it open.",
  "- pcb_simulate runs SPICE on the board: op (voltages, currents, power of every part), dc (sweep a supply), ac (frequency response to a signal) and tran (over time). A board takes its power through connectors, which SPICE cannot see: give supplies (net and volts, e.g. VIN 9) or a signal. Parts without a model (connectors, unknown chips) are left out and named; common regulators are modelled. Check what you designed by simulating it: currents through LEDs, voltages at outputs, a regulator's behaviour as the input changes.",
  '- Real parts come from the parts library (pcb_part): search the library first, then JLCPCB/LCSC (no key), Mouser or DigiKey (when set up), and bring a part in; it arrives with its footprint, pin names, photo and 3D model where the supplier has them, and KiCad footprints come in by "Library:Name". Put a library part on a board with pcb_edit add {type:"chip", props:{name, part:<its id>}}: the board takes its footprint and model from the library. A part without a 3D model gets one from the CAD workspace: pcb_part make_model starts a design; draw it with the cad_* tools to the package\'s datasheet sizes (origin at the part\'s centre on the board\'s surface, z up), then pcb_part link_model.',
  "- To have a board made, pcb_files export writes its Gerber zip, bill of materials and pick-and-place list (JLCPCB's columns), a KiCad project, or STEP for a mechanical check; pcb_files kicad_check runs KiCad's own DRC and ERC when KiCad is installed; pcb_files import brings a KiCad board in.",
  "- Check your work with pcb_read (nets and problems) and pcb_view (schematic, pcb, 3d pictures). Fix every error before you say it is done; say which warnings remain and why.",
];

const GUIDE_DIR = join(import.meta.dir, "pcb-guides");
const OUTPUT_CHARS = 24_000;

const show = (text: string) =>
  text.length > OUTPUT_CHARS
    ? `${text.slice(0, OUTPUT_CHARS)}\n… (${text.length - OUTPUT_CHARS} more characters cut)`
    : text;

const boardLine = (b: BoardInfo) =>
  `${b.id} · ${b.name} · revision ${b.revision}${b.here ? " · this conversation" : ""}${b.sharing === "team" ? " · shared with the team" : ""} · by ${b.ownerName}${b.description ? ` · ${b.description}` : ""}`;

const value = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

/** A board's state as the agent reads it: parts with their props, connections, nets and problems. */
export function describeBoard(state: BoardState): string {
  const { source } = state;
  const parts = source.elements.filter((e) => e.type !== "trace" && e.type !== "net");
  const traces = source.elements.filter((e) => e.type === "trace");
  const lines = [
    `Revision ${state.revision}, compiled in ${state.ms} ms. Board: ${Object.entries(source.board)
      .map(([k, v]) => `${k}=${value(v)}`)
      .join(", ")}.`,
    parts.length === 0 ? "No parts yet." : `Parts (${parts.length}):`,
    ...parts.map((p) => {
      const { name, ...props } = p.props;
      const shown = Object.entries(props)
        .map(([k, v]) => `${k}=${value(v)}`)
        .join(", ");
      return `- ${String(name)} ${p.type}${shown ? `: ${shown}` : ""}${p.children?.length ? ` (+${p.children.length} footprint elements)` : ""}`;
    }),
    ...(traces.length > 0
      ? [
          `Connections (${traces.length}):`,
          ...traces.map((t) => `- ${String(t.props.name)}: ${String(t.props.from)} → ${String(t.props.to)}`),
        ]
      : []),
    ...(Object.keys(state.nets).length > 0
      ? ["Nets:", ...Object.entries(state.nets).map(([net, pins]) => `- ${net}: ${pins.join(", ")}`)]
      : []),
  ];
  const errors = state.problems.filter((p) => p.level === "error");
  const warnings = state.problems.filter((p) => p.level === "warning");
  lines.push(
    errors.length === 0 ? "No errors." : `Errors (${errors.length}):`,
    ...errors.map((p) => `- ${tag(p)}${p.message}`),
    ...(warnings.length > 0
      ? [`Warnings (${warnings.length}):`, ...warnings.slice(0, 30).map((p) => `- ${p.message}`)]
      : []),
  );
  return lines.join("\n");
}

const TAGS = { drc: "[DRC] ", erc: "[ERC] ", schematic: "[schematic] ", other: "" } as const;
const tag = (p: BoardProblem) => (p.category ? TAGS[p.category] : "");

/** What a step did, in a few lines: the revision, what it added, and its errors. */
function stepReport(before: BoardSource | undefined, after: BoardState): string {
  const had = new Set(before?.elements.map((e) => e.props.name));
  const added = after.source.elements.map((e) => String(e.props.name)).filter((n) => !had.has(n));
  const errors = after.problems.filter((p) => p.level === "error");
  return [
    `Saved as revision ${after.revision} (compiled in ${after.ms} ms).`,
    ...(added.length > 0 ? [`Added: ${added.join(", ")}.`] : []),
    errors.length === 0
      ? `No errors${after.problems.length > 0 ? `, ${after.problems.length} warnings (pcb_read lists them)` : ""}.`
      : `Errors (${errors.length}):\n${errors.map((p) => `- ${p.message}`).join("\n")}`,
  ].join("\n");
}

/** The parts the palette offers, as the guide lists them. */
export const partsList = (): string =>
  BOARD_PARTS.map((p) => `- ${p.label}: ${JSON.stringify(p.element)}`).join("\n");

export function pcbTools(access: BoardAccess, emit: (event: RunEvent) => void): HarnessTool[] {
  /** The board this session works on, set by pcb_board new or open. */
  let current: BoardInfo | undefined;
  const target = async (args: Record<string, unknown>): Promise<BoardInfo> => {
    const id = optionalString(args, "design")?.trim();
    if (id) return access.get(id);
    if (!current) throw new ToolError("No board is open: call pcb_board with new or open first.");
    return current;
  };
  /** Shows the board beside the conversation (the same `design` event the CAD pane uses). */
  const announce = (board: BoardInfo) => emit({ kind: "design", designId: board.id, name: board.name });
  const designParam = {
    type: "string",
    description: "A board's id; the one opened with pcb_board when left out.",
  } as const;

  const boardTool: HarnessTool = {
    definition: {
      name: "pcb_board",
      description:
        "Lists the circuit boards you may open (query: words to find them by what they are or hold), reads one's details without opening it, starts a new one or opens one in the board pane beside the conversation (the user watches it there), or writes what a board is for (describe).",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "details", "new", "open", "describe"] },
          query: { type: "string", description: "For list: words to look for, e.g. '5V regulator LED'." },
          design: designParam,
          name: { type: "string", description: "For new: the board's name." },
          description: {
            type: "string",
            description: "For new and describe: what the circuit does, its supply, its main parts.",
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
            summary: query ? `Find boards: ${query}` : "List boards",
            async run() {
              const all = await access.list(query);
              return {
                ok: true,
                output:
                  all.length === 0
                    ? query
                      ? "No board matches; try other words, or list without a query."
                      : "No boards yet."
                    : all.map(boardLine).join("\n"),
              };
            },
          };
        }
        case "details":
          return {
            summary: "Read a board's details",
            async run() {
              return { ok: true, output: await access.details((await target(args)).id) };
            },
          };
        case "new": {
          const name = (optionalString(args, "name") ?? "").trim();
          if (!name) throw new ToolError("new needs a name.");
          const description = optionalString(args, "description")?.trim();
          return {
            summary: `New board "${name}"`,
            tier: "write",
            async run() {
              current = await access.create({ name, ...(description ? { description } : {}) });
              announce(current);
              return {
                ok: true,
                output: `Board ${current.id} "${current.name}" is open in the board pane: 40 × 30 mm, empty.`,
              };
            },
          };
        }
        case "open":
          return {
            summary: "Open a board",
            async run() {
              const id = optionalString(args, "design")?.trim();
              if (!id) return { ok: false, output: "open needs design (an id from list)." };
              current = await access.get(id);
              announce(current);
              return {
                ok: true,
                output: `Board ${current.id} "${current.name}" (revision ${current.revision}) is open in the board pane. Read it with pcb_read before changing it.`,
              };
            },
          };
        case "describe": {
          const description = (optionalString(args, "description") ?? "").trim();
          if (!description) throw new ToolError("describe needs a description.");
          return {
            summary: "Describe the board",
            tier: "write",
            async run() {
              const board = await target(args);
              await access.describe(board.id, description);
              return { ok: true, output: `The description of "${board.name}" is saved.` };
            },
          };
        }
        default:
          throw new ToolError("action is list, details, new, open or describe.");
      }
    },
  };

  const readTool: HarnessTool = {
    definition: {
      name: "pcb_read",
      description:
        "Reads a board as it is now: its size, every part with its props, every connection, the nets with their pins, and tscircuit's errors and warnings.",
      parameters: {
        type: "object",
        properties: { design: designParam },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      return {
        summary: "Read the board",
        async run() {
          return { ok: true, output: show(describeBoard(await access.read((await target(args)).id))) };
        },
      };
    },
  };

  const editTool: HarnessTool = {
    definition: {
      name: "pcb_edit",
      description:
        'Changes a board with operations applied together as one revision: {op:"add", element:{type, props, children?}}, {op:"set", target, props} (null removes a prop), {op:"remove", target}, {op:"connect", from, to} (pins like ".R1 > .pin1", ".U1 > .VIN" or nets like "net.GND"), {op:"move", target, view:"pcb"|"schematic", x, y, rotation?, layer?}, {op:"board", props}. Refused whole, with the reason, when one does not apply or the board does not compile.',
      parameters: {
        type: "object",
        properties: {
          ops: { type: "array", items: { type: "object" }, minItems: 1 },
          step: {
            type: "string",
            description:
              "What this change does, in a few words in the user's language; the user reads it beside the board.",
          },
          design: designParam,
        },
        required: ["ops", "step"],
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args) {
      if (!Array.isArray(args.ops) || args.ops.length === 0)
        throw new ToolError("ops is a list of operations.");
      const ops = args.ops.map((op, index) => {
        const parsed = BoardOp.safeParse(op);
        if (!parsed.success)
          throw new ToolError(
            `Operation ${index + 1} is not a board operation: ${parsed.error.issues
              .slice(0, 3)
              .map((i) => `${i.path.join(".") || "op"}: ${i.message}`)
              .join("; ")}. Read pcb_guide for their shapes.`,
          );
        return parsed.data;
      });
      const step = (optionalString(args, "step")?.trim() || `${ops.length} changes`).slice(0, 200);
      return {
        summary: `Board: ${step} (${ops.length} ${ops.length === 1 ? "change" : "changes"})`,
        async run(): Promise<ToolOutcome> {
          const board = await target(args);
          const before = await access.read(board.id).catch(() => undefined);
          const after = await access.edit(board.id, ops, step);
          return { ok: true, output: stepReport(before?.source, after) };
        },
      };
    },
  };

  const viewTool: HarnessTool = {
    definition: {
      name: "pcb_view",
      description:
        "A picture of the board to check your work: schematic (the circuit), pcb (the layout from above: copper, pads, traces, silkscreen) or 3d (the assembled board).",
      parameters: {
        type: "object",
        properties: {
          view: { type: "string", enum: ["schematic", "pcb", "3d"] },
          design: designParam,
        },
        required: ["view"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const view = stringArg(args, "view") as BoardPictureView;
      if (!["schematic", "pcb", "3d"].includes(view)) throw new ToolError("view is schematic, pcb or 3d.");
      return {
        summary: `Board picture (${view})`,
        async run(): Promise<ToolOutcome> {
          const board = await target(args);
          const picture = await access.picture(board.id, view);
          return {
            ok: true,
            output: `The ${view === "pcb" ? "layout" : view} of "${board.name}", ${picture.width}×${picture.height} pixels.`,
            images: [{ mimeType: "image/png", data: picture.data }],
          };
        },
      };
    },
  };

  const guideTool: HarnessTool = {
    definition: {
      name: "pcb_guide",
      description:
        "How boards are written: element types and their props, pin names, footprint strings, connections, placement, and common parts ready to add.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    tier: "read",
    async prepare() {
      return {
        summary: "Board guide",
        async run() {
          const guide = readFileSync(join(GUIDE_DIR, "boards.md"), "utf8");
          return { ok: true, output: `${guide}\n\n## Parts ready to add\n\n${partsList()}` };
        },
      };
    },
  };

  const commentsTool: HarnessTool = {
    definition: {
      name: "pcb_comments",
      description:
        "The comments people pinned to a board's parts, pins, nets and traces: list (open ones with what each is pinned to; all: true for resolved ones too), resolve one with a note saying what you did, or reply to one.",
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
          summary: "Read the board's comments",
          async run() {
            const board = await target(args);
            const all = (await access.comments(board.id)).filter(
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

  const simulateTool: HarnessTool = {
    definition: {
      name: "pcb_simulate",
      description:
        "Simulates the board with SPICE (ngspice). analysis: op (each net's voltage, each part's current and power, what each supply gives), dc (sweep: one supply's net from start to end volts), ac (frequency response from `from` to `to` hertz, driven by signal), tran (over `stop` seconds, with a signal: sine, pulse or step). supplies put DC volts on nets (the board's connectors bring power SPICE cannot see). closed lists switches and buttons that are pressed. Over time, frequency or a sweep the answer comes with a chart.",
      parameters: {
        type: "object",
        properties: {
          analysis: { type: "string", enum: ["op", "dc", "ac", "tran"] },
          supplies: {
            type: "array",
            items: {
              type: "object",
              properties: { net: { type: "string" }, voltage: { type: "number" } },
              required: ["net", "voltage"],
            },
          },
          signal: {
            type: "object",
            properties: {
              net: { type: "string" },
              kind: { type: "string", enum: ["sine", "pulse", "step"] },
              amplitude: { type: "number" },
              offset: { type: "number" },
              frequency: { type: "number" },
              delay: { type: "number" },
            },
            required: ["net", "kind", "amplitude"],
          },
          stop: { type: "number", description: "tran: seconds to simulate." },
          step: { type: "number", description: "tran: the largest time step, seconds." },
          from: { type: "number", description: "ac: lowest frequency, Hz." },
          to: { type: "number", description: "ac: highest frequency, Hz." },
          points: { type: "integer", description: "ac: points per decade." },
          sweep: {
            type: "object",
            properties: {
              net: { type: "string" },
              start: { type: "number" },
              end: { type: "number" },
              increment: { type: "number" },
            },
            required: ["net", "start", "end", "increment"],
          },
          closed: { type: "array", items: { type: "string" } },
          design: designParam,
        },
        required: ["analysis"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const { design: _design, ...rest } = args;
      const parsed = SimulationSetup.safeParse(rest);
      if (!parsed.success)
        throw new ToolError(
          `Not a simulation: ${parsed.error.issues
            .slice(0, 3)
            .map((i) => `${i.path.join(".") || "setup"}: ${i.message}`)
            .join("; ")}.`,
        );
      const setup = parsed.data;
      return {
        summary: `Simulate the board (${setup.analysis})`,
        async run(): Promise<ToolOutcome> {
          const board = await target(args);
          const result = await access.simulate(board.id, setup);
          return {
            ok: true,
            output: show(result.text),
            ...(result.picture ? { images: [{ mimeType: "image/png", data: result.picture.data }] } : {}),
          };
        },
      };
    },
  };

  const partLine = (p: LibraryPart) =>
    `${p.id} · ${p.name}${p.manufacturer ? ` (${p.manufacturer})` : ""}${p.package ? ` · ${p.package}` : ""} · ${p.source}${p.sourceId ? ` ${p.sourceId}` : ""}${p.element.children?.length || p.element.props.footprint ? " · footprint" : " · no footprint"}${p.model ? " · 3D model" : " · no 3D model"}${p.image ? " · photo" : ""}`;
  const hitLine = (h: PartHit) =>
    `${h.source} ${h.sourceId} · ${h.name}${h.manufacturer ? ` (${h.manufacturer})` : ""}${h.package ? ` · ${h.package}` : ""}${h.description ? ` · ${h.description}` : ""}${h.stock !== undefined ? ` · stock ${h.stock}` : ""}${h.price !== undefined ? ` · ${h.price} ${h.currency ?? ""}` : ""}${h.partId ? ` · in the library as ${h.partId}` : ""}`;

  const partTool: HarnessTool = {
    definition: {
      name: "pcb_part",
      description:
        'The parts library real boards use. search (query, source: library, jlc, mouser or digikey), import (source and id: an LCSC number like C6186, a Mouser or DigiKey number, or a KiCad footprint "Library:Name"), list, details (part), make_model (part: starts a CAD design for its 3D model, to draw with the cad_* tools) and link_model (part, design: exports the design and keeps it as the part\'s model).',
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["search", "import", "list", "details", "make_model", "link_model"],
          },
          query: { type: "string" },
          source: { type: "string", enum: ["library", "jlc", "mouser", "digikey", "kicad"] },
          id: { type: "string", description: "For import: the supplier's number or the KiCad footprint." },
          part: { type: "string", description: "A library part's id." },
          design: { type: "string", description: "For link_model: the CAD design's id." },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const action = stringArg(args, "action");
      const part = optionalString(args, "part")?.trim() ?? "";
      switch (action) {
        case "search": {
          const query = (optionalString(args, "query") ?? "").trim();
          const source = (optionalString(args, "source") ?? "library") as PartSearchSource;
          if (!query) throw new ToolError("search needs a query.");
          if (!["library", "jlc", "mouser", "digikey"].includes(source))
            throw new ToolError("search's source is library, jlc, mouser or digikey.");
          return {
            summary: `Find parts in ${source}: ${query}`,
            async run() {
              const hits = await access.parts.search(query, source);
              return {
                ok: true,
                output:
                  hits.length === 0
                    ? "Nothing found; try other words or another source."
                    : hits.map(hitLine).join("\n"),
              };
            },
          };
        }
        case "import": {
          const source = optionalString(args, "source") as "jlc" | "mouser" | "digikey" | "kicad";
          const id = (optionalString(args, "id") ?? "").trim();
          if (!["jlc", "mouser", "digikey", "kicad"].includes(source) || !id)
            throw new ToolError("import needs source (jlc, mouser, digikey or kicad) and id.");
          return {
            summary: `Bring ${source} ${id} into the library`,
            tier: "write",
            async run() {
              const kept = await access.parts.import(source, id);
              return { ok: true, output: `In the library: ${partLine(kept)}.` };
            },
          };
        }
        case "list":
          return {
            summary: "List the parts library",
            async run() {
              const all = await access.parts.list();
              return {
                ok: true,
                output: all.length === 0 ? "The library is empty." : all.map(partLine).join("\n"),
              };
            },
          };
        case "details":
          if (!part) throw new ToolError("details needs part.");
          return {
            summary: "Read a library part",
            async run() {
              const p = await access.parts.get(part);
              return {
                ok: true,
                output: [
                  partLine(p),
                  p.description,
                  `Element: ${JSON.stringify(p.element.props)}${p.element.children?.length ? `, its own footprint with ${p.element.children[0]?.children?.length ?? 0} pads` : ""}.`,
                  ...(p.datasheet ? [`Datasheet: ${p.datasheet}`] : []),
                  ...(p.url ? [`Page: ${p.url}`] : []),
                ]
                  .filter(Boolean)
                  .join("\n"),
              };
            },
          };
        case "make_model":
          if (!part) throw new ToolError("make_model needs part.");
          return {
            summary: "Start the part's 3D model in the CAD workspace",
            tier: "write",
            async run() {
              const made = await access.parts.makeModel(part);
              emit({ kind: "design", designId: made.designId, name: made.name });
              return {
                ok: true,
                output: `CAD design ${made.designId} "${made.name}" is open beside the conversation. Draw the part's body with cad_design open ${made.designId} and the cad_* tools, then pcb_part link_model with part ${part} and design ${made.designId}.`,
              };
            },
          };
        case "link_model": {
          const design = (optionalString(args, "design") ?? "").trim();
          if (!part || !design) throw new ToolError("link_model needs part and design.");
          return {
            summary: "Keep a CAD design as the part's 3D model",
            tier: "write",
            async run() {
              await access.parts.linkModel(part, design);
              return {
                ok: true,
                output: "The design is the part's 3D model now; every board using the part shows it in 3D.",
              };
            },
          };
        }
        default:
          throw new ToolError("action is search, import, list, details, make_model or link_model.");
      }
    },
  };

  const filesTool: HarnessTool = {
    definition: {
      name: "pcb_files",
      description:
        "A board's files for making it: export (format gerber: Gerber and drill files in a zip; bom: bill of materials CSV; pnp: pick-and-place CSV; kicad: a KiCad project; step or glb: the board in 3D; folder: where, relative to your folder, else Boards/<name> in the home folder), kicad_check (KiCad's own DRC and ERC, when KiCad is installed), or import (path: a .kicad_pcb, brought in as a new board).",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["export", "kicad_check", "import"] },
          format: { type: "string", enum: ["gerber", "bom", "pnp", "kicad", "step", "glb"] },
          folder: { type: "string" },
          path: { type: "string" },
          name: { type: "string" },
          design: designParam,
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    tier: "write",
    async prepare(args, ctx) {
      const action = stringArg(args, "action");
      if (action === "export") {
        const format = optionalString(args, "format") as BoardExportFormat;
        if (!["gerber", "bom", "pnp", "kicad", "step", "glb"].includes(format))
          throw new ToolError("export needs format: gerber, bom, pnp, kicad, step or glb.");
        const given = optionalString(args, "folder")?.trim();
        const folder = given ? resolve(ctx.root, given) : undefined;
        return {
          summary: `Export the board's ${format} files${folder ? ` to ${folder}` : ""}`,
          async run() {
            const board = await target(args);
            if (folder) await ctx.beforeWrite(folder);
            const written = await access.files.export(board.id, format, folder);
            return { ok: true, output: `Wrote the ${format} files of "${board.name}" to ${written}.` };
          },
        };
      }
      if (action === "kicad_check")
        return {
          summary: "Check the board with KiCad",
          tier: "read",
          async run() {
            const board = await target(args);
            const issues = await access.files.kicadCheck(board.id);
            return {
              ok: true,
              output:
                issues.length === 0
                  ? "KiCad found nothing."
                  : issues.map((i) => `- ${i.level}: ${i.message}`).join("\n"),
            };
          },
        };
      if (action === "import") {
        const path = resolve(ctx.root, stringArg(args, "path").trim());
        const name = optionalString(args, "name")?.trim();
        return {
          summary: `Bring ${path} in as a board`,
          async run() {
            current = await access.files.importKicad(path, name);
            announce(current);
            return {
              ok: true,
              output: `Board ${current.id} "${current.name}" was made from ${path} and is open. Read it with pcb_read.`,
            };
          },
        };
      }
      throw new ToolError("action is export, kicad_check or import.");
    },
  };

  return [
    boardTool,
    readTool,
    editTool,
    viewTool,
    simulateTool,
    partTool,
    filesTool,
    commentsTool,
    guideTool,
  ];
}
