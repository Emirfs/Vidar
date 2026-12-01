/**
 * Boards (ADR 0027): circuit boards kept as designs of kind `board`. Every change is a list of board
 * operations applied here, on the service, to the latest revision's source: the pane's hand edits and the
 * agent's steps alike. A change that does not compile is refused, so every revision opens. The compiled
 * view of a revision (tscircuit's Circuit JSON and the schematic) is kept in memory for the panes.
 */
import type {
  BoardFacts,
  BoardOp,
  BoardSource,
  BoardView,
  DesignDetail,
  SimulationResult,
  SimulationSetup,
} from "@cockpit/protocol";
import type { BoardFileFormat } from "./board-files.ts";
import { applyOps, BoardOpError, parseSource, sourceText } from "./board-ops.ts";
import { type CompileReply, type CompileRequest, netsOf, type PictureView } from "./board-worker.ts";
import type { Designs } from "./designs.ts";
import { RequestError } from "./runs.ts";
import type { Actor } from "./team.ts";

/** How long one compile may take: placing and routing a large board takes a while. */
export const COMPILE_TIMEOUT_MS = 120_000;
/** Compiled views kept in memory, the most recently used first. */
const VIEWS_KEPT = 48;

type Compiled = Extract<CompileReply, { ok: true }>;

/** What turns a board source into its view: the worker in the service, a stand-in in tests. */
export interface BoardCompiler {
  compile(source: BoardSource): Promise<Compiled>;
  model(source: BoardSource): Promise<string>;
  picture(source: BoardSource, view: PictureView): Promise<{ data: string; width: number; height: number }>;
  simulate(
    source: BoardSource,
    setup: SimulationSetup,
    plot?: boolean,
  ): Promise<{ simulation: SimulationResult; picture?: { data: string; width: number; height: number } }>;
  files(
    source: BoardSource,
    format: BoardFileFormat,
    name: string,
  ): Promise<Record<string, string | Uint8Array>>;
  stop(): void;
}

/** The compiler in a worker of its own; a compile that takes too long ends the worker and starts another. */
export class WorkerCompiler implements BoardCompiler {
  #worker: Worker | undefined;
  #next = 1;
  readonly #pending = new Map<
    number,
    {
      resolve: (reply: Compiled) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  #start(): Worker {
    if (this.#worker) return this.#worker;
    const worker = new Worker(new URL("./board-worker.ts", import.meta.url).href);
    worker.onmessage = (event: MessageEvent<CompileReply>) => {
      const pending = this.#pending.get(event.data.id);
      if (!pending) return;
      this.#pending.delete(event.data.id);
      clearTimeout(pending.timer);
      if (event.data.ok) pending.resolve(event.data);
      else pending.reject(new RequestError(`tscircuit could not compile the board: ${event.data.error}`));
    };
    worker.onerror = (event) => this.#fail(new RequestError(`The board compiler stopped: ${event.message}`));
    this.#worker = worker;
    return worker;
  }

  #fail(error: Error): void {
    this.#worker?.terminate();
    this.#worker = undefined;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }

  #ask(
    request: CompileRequest extends infer R ? (R extends CompileRequest ? Omit<R, "id"> : never) : never,
  ): Promise<Compiled> {
    const worker = this.#start();
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.#fail(
            new RequestError("Compiling the board took too long; make it smaller or place parts by hand."),
          ),
        COMPILE_TIMEOUT_MS,
      );
      this.#pending.set(id, { resolve, reject, timer });
      worker.postMessage({ ...request, id });
    });
  }

  compile(source: BoardSource): Promise<Compiled> {
    return this.#ask({ op: "compile", source });
  }

  async model(source: BoardSource): Promise<string> {
    return (await this.#ask({ op: "model", source })).model ?? "";
  }

  async files(source: BoardSource, format: BoardFileFormat, name: string) {
    const reply = await this.#ask({ op: "files", source, format, name });
    return Object.fromEntries(
      (reply.files ?? []).map((file) => [
        file.name,
        file.binary !== undefined ? new Uint8Array(Buffer.from(file.binary, "base64")) : (file.text ?? ""),
      ]),
    );
  }

  async simulate(source: BoardSource, setup: SimulationSetup, plot = false) {
    const reply = await this.#ask({ op: "simulate", source, setup, plot });
    if (!reply.simulation) throw new RequestError("The simulation gave no result.");
    return { simulation: reply.simulation, ...(reply.picture ? { picture: reply.picture } : {}) };
  }

  async picture(
    source: BoardSource,
    view: PictureView,
  ): Promise<{ data: string; width: number; height: number }> {
    const reply = await this.#ask({ op: "picture", source, view });
    if (!reply.picture) throw new RequestError("The board could not be pictured.");
    return reply.picture;
  }

  stop(): void {
    this.#fail(new RequestError("The service is stopping."));
  }
}

export interface EditResult {
  design: DesignDetail;
  view: BoardView;
  conflict?: true;
}

export class Boards {
  readonly #designs: Designs;
  readonly #compiler: BoardCompiler;
  readonly #views = new Map<string, BoardView>();
  /** One change at a time per board, so operations always apply to the revision before them. */
  readonly #queues = new Map<string, Promise<unknown>>();

  /** Fills library parts in before a board is compiled (the parts library, phase 5). */
  readonly #expand: (source: BoardSource) => BoardSource;

  constructor(
    designs: Designs,
    compiler: BoardCompiler,
    expand: (source: BoardSource) => BoardSource = (s) => s,
  ) {
    this.#designs = designs;
    this.#compiler = compiler;
    this.#expand = expand;
  }

  #board(actor: Pick<Actor, "userId">, designId: string) {
    const design = this.#designs.record(actor, designId);
    if (design.kind !== "board") throw new RequestError("This design is a CAD part, not a circuit board.");
    return design;
  }

  #serial<T>(designId: string, job: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(designId) ?? Promise.resolve();
    const next = before.then(job, job);
    const settled = next.catch(() => undefined);
    this.#queues.set(designId, settled);
    void settled.then(() => {
      if (this.#queues.get(designId) === settled) this.#queues.delete(designId);
    });
    return next;
  }

  #keep(view: BoardView): BoardView {
    const key = `${view.designId}:${view.revision}`;
    this.#views.delete(key);
    this.#views.set(key, view);
    while (this.#views.size > VIEWS_KEPT) {
      const oldest = this.#views.keys().next().value;
      if (oldest === undefined) break;
      this.#views.delete(oldest);
    }
    return view;
  }

  async #compile(designId: string, revision: number, source: BoardSource): Promise<BoardView> {
    const compiled = await this.#compiler.compile(this.#expand(source));
    return {
      designId,
      revision,
      source,
      circuit: compiled.circuit ?? [],
      schematicSvg: compiled.schematicSvg ?? "",
      issues: compiled.issues ?? [],
      ms: Math.round(compiled.ms),
    };
  }

  /** The source of a revision of a board `actor` may read (the latest when absent). */
  source(
    actor: Pick<Actor, "userId">,
    designId: string,
    revision?: number,
  ): { source: BoardSource; revision: number } {
    this.#board(actor, designId);
    const detail = this.#designs.read(actor, designId, revision);
    return { source: parseSource(detail.text), revision: detail.textRevision };
  }

  /** A revision compiled (the latest when absent). */
  async view(actor: Pick<Actor, "userId">, designId: string, revision?: number): Promise<BoardView> {
    const { source, revision: at } = this.source(actor, designId, revision);
    const kept = this.#views.get(`${designId}:${at}`);
    if (kept) return this.#keep(kept);
    return this.#keep(await this.#compile(designId, at, source));
  }

  /** A picture of a revision for the model (the latest when absent). */
  async picture(
    actor: Pick<Actor, "userId">,
    designId: string,
    view: PictureView,
  ): Promise<{ data: string; width: number; height: number }> {
    return this.#compiler.picture(this.#expand(this.source(actor, designId).source), view);
  }

  /** Simulates a revision (the latest when absent); `plot` adds a chart of its signals as a PNG. */
  async simulate(
    actor: Pick<Actor, "userId">,
    designId: string,
    setup: SimulationSetup,
    options: { revision?: number; plot?: boolean } = {},
  ) {
    const { source } = this.source(actor, designId, options.revision);
    return this.#compiler.simulate(this.#expand(source), setup, options.plot);
  }

  /** The files of a revision (the latest when absent), by name. */
  async files(actor: Pick<Actor, "userId">, designId: string, format: BoardFileFormat) {
    const design = this.#board(actor, designId);
    const { source } = this.source(actor, designId);
    return this.#compiler.files(this.#expand(source), format, design.name);
  }

  /** A new board made from a source brought in (KiCad's files): compiled first, then kept as revision 1. */
  async create(
    actor: Pick<Actor, "userId" | "role">,
    input: { name: string; source: BoardSource; chatId?: string },
  ): Promise<string> {
    const view = await this.#compile("", 1, input.source);
    const designId = this.#designs.create(actor, {
      name: input.name,
      kind: "board",
      ...(input.chatId ? { chatId: input.chatId } : {}),
    });
    const saved = this.#designs.save(actor, {
      designId,
      baseRevision: 0,
      text: sourceText(input.source),
      source: "import",
      facts: { parameters: [], bodies: [], features: [], board: boardFacts(view) },
    });
    this.#keep({ ...view, designId, revision: saved.design.revision });
    return designId;
  }

  /** The board in 3D, binary glTF in base64. */
  async model(actor: Pick<Actor, "userId">, designId: string, revision?: number): Promise<string> {
    const { source } = this.source(actor, designId, revision);
    return this.#compiler.model(this.#expand(source));
  }

  /**
   * Applies `ops` to the latest revision and saves the result as the next one, by `source`. Refused when an
   * operation does not apply or the result does not compile; with `baseRevision` behind, nothing is written.
   */
  edit(
    actor: Pick<Actor, "userId" | "role">,
    input: { designId: string; ops: readonly BoardOp[]; baseRevision?: number; summary?: string },
    source: "user" | "agent",
  ): Promise<EditResult> {
    return this.#serial(input.designId, async () => {
      this.#board(actor, input.designId);
      const latest = this.#designs.read(actor, input.designId);
      if (input.baseRevision !== undefined && input.baseRevision !== latest.revision)
        return { design: latest, view: await this.view(actor, input.designId), conflict: true as const };
      let next: BoardSource;
      try {
        next = applyOps(parseSource(latest.text), input.ops);
      } catch (error) {
        if (error instanceof BoardOpError) throw new RequestError(error.message);
        throw error;
      }
      const view = await this.#compile(input.designId, latest.revision + 1, next);
      const saved = this.#designs.save(actor, {
        designId: input.designId,
        baseRevision: latest.revision,
        text: sourceText(next),
        source,
        ...(input.summary ? { summary: input.summary } : {}),
        // What the board holds is kept with the revision, so recall finds it by its parts and nets.
        facts: { parameters: [], bodies: [], features: [], board: boardFacts(view) },
      });
      return { design: saved.design, view: this.#keep({ ...view, revision: saved.design.revision }) };
    });
  }

  stop(): void {
    this.#compiler.stop();
  }
}

/** The props that say a part's value, in the order they are looked for. */
const VALUE_PROPS = [
  "resistance",
  "capacitance",
  "inductance",
  "voltage",
  "current",
  "frequency",
  "color",
  "type",
];

/** What a compiled board holds: its size, each part with its value and footprint, its nets and problems. */
export function boardFacts(view: Pick<BoardView, "source" | "circuit" | "issues">): BoardFacts {
  const text = (v: unknown) =>
    typeof v === "string" || typeof v === "number" ? String(v).slice(0, 200) : undefined;
  const pcbBoard = view.circuit.find((item) => item.type === "pcb_board");
  const number = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : undefined;
  const width = number(pcbBoard?.width);
  const height = number(pcbBoard?.height);
  const layers = number(pcbBoard?.num_layers);
  const parts = view.source.elements
    .filter((e) => !["trace", "net", "netlabel"].includes(e.type) && typeof e.props.name === "string")
    .slice(0, 2_000)
    .map((e) => {
      const valueProp = VALUE_PROPS.find((key) => text(e.props[key]) !== undefined);
      const value = valueProp ? text(e.props[valueProp]) : undefined;
      const footprint = text(e.props.footprint);
      const mpn = text(e.props.manufacturerPartNumber ?? e.props.mpn);
      return {
        ref: String(e.props.name).slice(0, 100),
        type: e.type,
        ...(value ? { value } : {}),
        ...(footprint ? { footprint } : {}),
        ...(mpn ? { mpn } : {}),
      };
    });
  const nets = Object.entries(netsOf(view.circuit))
    .slice(0, 2_000)
    .map(([name, pins]) => ({ name: name.slice(0, 100), pins: pins.length }));
  return {
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(layers !== undefined ? { layers: Math.round(layers) } : {}),
    parts,
    nets,
    errors: view.issues.filter((i) => i.level === "error").length,
    warnings: view.issues.filter((i) => i.level === "warning").length,
  };
}
