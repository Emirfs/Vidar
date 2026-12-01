/**
 * The board compiler (ADR 0027), run in a worker so a board that takes long to place and route never holds
 * up the service. It turns a board source into tscircuit's Circuit JSON and draws from it: the schematic as
 * SVG, the board in 3D as binary glTF. tscircuit is loaded here only, by name at run time, so neither the
 * service nor its type check carries it.
 */
import type {
  BoardElement,
  BoardIssue,
  BoardSource,
  SimulationResult,
  SimulationSetup,
} from "@cockpit/protocol";
import { categoryOf, ercIssues } from "./board-checks.ts";
import { type BoardFileFormat, boardFiles } from "./board-files.ts";
import { buildNetlist, plotSvg, readResult } from "./board-sim.ts";

export type PictureView = "schematic" | "pcb" | "3d";

export type CompileRequest =
  | { id: number; op: "compile"; source: BoardSource }
  | { id: number; op: "model"; source: BoardSource }
  | { id: number; op: "picture"; source: BoardSource; view: PictureView }
  | { id: number; op: "simulate"; source: BoardSource; setup: SimulationSetup; plot?: boolean }
  | { id: number; op: "files"; source: BoardSource; format: BoardFileFormat; name: string };

export type CompileReply =
  | {
      id: number;
      ok: true;
      circuit?: Record<string, unknown>[];
      schematicSvg?: string;
      issues?: BoardIssue[];
      model?: string;
      /** A picture, PNG in base64, and its size. */
      picture?: { data: string; width: number; height: number };
      simulation?: SimulationResult;
      /** A board's files by name: text, or bytes in base64 under `binary`. */
      files?: { name: string; text?: string; binary?: string }[];
      ms: number;
    }
  | { id: number; ok: false; error: string };

// biome-ignore lint/suspicious/noExplicitAny: tscircuit is loaded by name, untyped on purpose (see above).
type Loose = any;

const load = async (name: string): Promise<Loose> => import(name);
/**
 * tscircuit's design rule checks run on the built board, beside the problems tscircuit found while
 * building it; a problem both report is kept once.
 */
async function checked(circuit: readonly Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
  const checks = await load("@tscircuit/checks").catch(() => undefined);
  if (!checks?.runAllChecks) return [...circuit];
  const found = (await checks.runAllChecks(circuit).catch(() => [])) as Record<string, unknown>[];
  const seen = new Set(circuit.map((item) => `${String(item.type)}|${String(item.message ?? "")}`));
  return [
    ...circuit,
    ...found.filter((item) => !seen.has(`${String(item.type)}|${String(item.message ?? "")}`)),
  ];
}

let modules:
  | Promise<{ core: Loose; react: Loose; svg: Loose; gltf: Loose; simple3d: Loose; resvg: Loose }>
  | undefined;
const libraries = () => {
  modules ??= Promise.all([
    load("@tscircuit/core"),
    load("react"),
    load("circuit-to-svg"),
    load("circuit-json-to-gltf"),
    load("circuit-json-to-simple-3d"),
    load("@resvg/resvg-js"),
  ]).then(([core, react, svg, gltf, simple3d, resvg]) => ({ core, react, svg, gltf, simple3d, resvg }));
  return modules;
};

/** ngspice in WebAssembly, started once and kept; one simulation at a time, since it holds one circuit. */
let spice: Promise<Loose> | undefined;
let spiceQueue: Promise<unknown> = Promise.resolve();
async function simulate(
  circuit: readonly Record<string, unknown>[],
  source: BoardSource,
  setup: SimulationSetup,
) {
  const netlist = buildNetlist(circuit, source, setup);
  spice ??= load("eecircuit-engine").then(async ({ Simulation }) => {
    const sim = new Simulation();
    await sim.start();
    return sim;
  });
  const run = spiceQueue.then(async () => {
    const sim = await spice;
    const started = performance.now();
    sim.setNetList(netlist.text);
    const raw = await sim.runSim();
    if (!raw || (Array.isArray(raw.data) && raw.data.length === 0))
      throw new Error("ngspice could not simulate the circuit; check the board's problems and the netlist.");
    return readResult(netlist, setup, raw, performance.now() - started);
  });
  spiceQueue = run.catch(() => undefined);
  return run;
}

/** A chart of a simulation's signals as a PNG. */
async function chart(result: SimulationResult) {
  const { resvg } = await libraries();
  const rendered = new resvg.Resvg(plotSvg(result), { background: "#ffffff" }).render();
  return {
    data: Buffer.from(rendered.asPng()).toString("base64"),
    width: rendered.width as number,
    height: rendered.height as number,
  };
}

/** How wide a picture for the model is, in pixels. */
const PICTURE_WIDTH = 1200;

/** The schematic, the layout or the board in 3D as a PNG, for the model to look at. */
async function picture(circuit: readonly Record<string, unknown>[], view: PictureView) {
  const { svg, simple3d, resvg } = await libraries();
  const drawing: string =
    view === "schematic"
      ? svg.convertCircuitJsonToSchematicSvg(circuit, { width: PICTURE_WIDTH, height: 800 })
      : view === "pcb"
        ? svg.convertCircuitJsonToPcbSvg(circuit, { width: PICTURE_WIDTH, height: 900 })
        : await simple3d.convertCircuitJsonToSimple3dSvg(circuit, {
            anglePreset: "angle1",
            width: PICTURE_WIDTH,
            height: 900,
            background: { color: "#1b2229", opacity: 1 },
          });
  const rendered = new resvg.Resvg(drawing, {
    fitTo: { mode: "width", value: PICTURE_WIDTH },
    background: view === "schematic" ? "#f5f1ed" : "#10161d",
  }).render();
  return {
    data: Buffer.from(rendered.asPng()).toString("base64"),
    width: rendered.width as number,
    height: rendered.height as number,
  };
}

/** The React element of a board element and its children, as tscircuit's JSX would make it. */
function elementOf(react: Loose, element: BoardElement): unknown {
  // Children go in as arguments, not a list, so React asks for no keys (tscircuit reads every prop).
  const children = (element.children ?? []).map((child) => elementOf(react, child));
  return react.createElement(element.type, { ...element.props }, ...children);
}

const names = (source: BoardSource) =>
  source.elements.map((e) => e.props.name).filter((n): n is string => typeof n === "string");

/** tscircuit's errors and warnings, with the parts they name. */
export function issuesOf(
  circuit: readonly Record<string, unknown>[],
  known: readonly string[],
): BoardIssue[] {
  const issues: BoardIssue[] = [];
  for (const item of circuit) {
    const type = String(item.type ?? "");
    const level = type.endsWith("_error") ? "error" : type.endsWith("_warning") ? "warning" : undefined;
    if (!level) continue;
    const message = typeof item.message === "string" ? item.message : type;
    const refs = known.filter((name) =>
      new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(name)}([^A-Za-z0-9_]|$)`).test(message),
    );
    const center = (item.center ?? item.pcb_center) as { x?: unknown; y?: unknown } | undefined;
    const at =
      center && typeof center.x === "number" && typeof center.y === "number"
        ? ([center.x, center.y] as [number, number])
        : undefined;
    issues.push({
      type,
      level,
      category: categoryOf(type),
      message,
      ...(refs.length > 0 ? { refs } : {}),
      ...(at ? { at } : {}),
    });
  }
  return issues;
}

/** Every net with two or more pins, by name (`GND`, or `Net1` for one without a name): `R1.pin1`. */
export function netsOf(circuit: readonly Record<string, unknown>[]): Record<string, string[]> {
  const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
  const names = new Map<string, string>();
  for (const item of circuit)
    if (item.type === "source_net") {
      const key = str(item.subcircuit_connectivity_map_key);
      const name = str(item.name);
      if (key && name && !names.has(key)) names.set(key, name);
    }
  const parts = new Map<string, string>();
  for (const item of circuit)
    if (item.type === "source_component") {
      const id = str(item.source_component_id);
      const name = str(item.name);
      if (id && name) parts.set(id, name);
    }
  const pins = new Map<string, string[]>();
  for (const item of circuit) {
    if (item.type !== "source_port") continue;
    const key = str(item.subcircuit_connectivity_map_key);
    const part = parts.get(str(item.source_component_id) ?? "");
    if (!key || !part) continue;
    pins.set(key, [...(pins.get(key) ?? []), `${part}.${str(item.name) ?? "?"}`]);
  }
  const nets: Record<string, string[]> = {};
  let unnamed = 0;
  for (const [key, list] of pins) {
    const name = names.get(key);
    if (!name && list.length < 2) continue;
    nets[name ?? `Net${++unnamed}`] = list;
  }
  return nets;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function compile(source: BoardSource): Promise<Record<string, unknown>[]> {
  const { core, react } = await libraries();
  const circuit = new core.RootCircuit();
  circuit.add(
    react.createElement(
      "board",
      source.board,
      ...source.elements.map((element) => elementOf(react, element)),
    ),
  );
  await circuit.renderUntilSettled();
  return circuit.getCircuitJson() as Record<string, unknown>[];
}

async function handle(request: CompileRequest): Promise<CompileReply> {
  const started = performance.now();
  const circuit = await compile(request.source);
  if (request.op === "simulate") {
    const simulation = await simulate(circuit, request.source, request.setup);
    const plotted = request.plot && simulation.analysis !== "op" ? await chart(simulation) : undefined;
    return {
      id: request.id,
      ok: true,
      simulation,
      ...(plotted ? { picture: plotted } : {}),
      ms: performance.now() - started,
    };
  }
  if (request.op === "files") {
    const written = await boardFiles(circuit, request.source, request.format, request.name, async () => {
      const { gltf } = await libraries();
      const scene = await gltf.convertCircuitJsonTo3D(circuit, { renderBoardTextures: true });
      return new Uint8Array((await gltf.convertSceneToGLTF(scene, { binary: true })) as ArrayBuffer);
    });
    return {
      id: request.id,
      ok: true,
      files: Object.entries(written).map(([name, body]) =>
        typeof body === "string"
          ? { name, text: body }
          : { name, binary: Buffer.from(body).toString("base64") },
      ),
      ms: performance.now() - started,
    };
  }
  if (request.op === "picture")
    return {
      id: request.id,
      ok: true,
      picture: await picture(circuit, request.view),
      ms: performance.now() - started,
    };
  if (request.op === "model") {
    const { gltf } = await libraries();
    const scene = await gltf.convertCircuitJsonTo3D(circuit, { renderBoardTextures: true });
    const glb = (await gltf.convertSceneToGLTF(scene, { binary: true })) as ArrayBuffer;
    return {
      id: request.id,
      ok: true,
      model: Buffer.from(glb).toString("base64"),
      ms: performance.now() - started,
    };
  }
  const { svg } = await libraries();
  const schematicSvg = String(
    svg.convertCircuitJsonToSchematicSvg(circuit, { width: 1200, height: 800, grid: false }),
  );
  return {
    id: request.id,
    ok: true,
    circuit,
    schematicSvg,
    issues: [...issuesOf(await checked(circuit), names(request.source)), ...ercIssues(circuit)],
    ms: performance.now() - started,
  };
}

declare const self: Worker;
// Only as a worker: tests import `issuesOf` on the main thread.
if (!Bun.isMainThread) {
  self.onmessage = (event: MessageEvent<CompileRequest>) => {
    const request = event.data;
    handle(request).then(
      (reply) => self.postMessage(reply),
      (error: unknown) =>
        self.postMessage({
          id: request.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        } satisfies CompileReply),
    );
  };
}
