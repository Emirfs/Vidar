/**
 * A board's files (ADR 0027, phase 6): what a board house, an assembler, KiCad and a mechanical CAD
 * program want, written from the board's Circuit JSON. The service writes them to a folder.
 * - Gerber and drill files in one zip (tscircuit's `circuit-json-to-gerber`), as JLCPCB and others take them.
 * - The bill of materials and the pick-and-place (CPL) list, as CSV in JLCPCB's columns.
 * - A KiCad project (`circuit-json-to-kicad`): `.kicad_pro`, `.kicad_sch` and `.kicad_pcb`.
 * - The assembled board as STEP (`circuit-json-to-step`) or binary glTF.
 *
 * KiCad's own files come back in as a board: footprints with their pads, placed where KiCad had them, and
 * their pins on KiCad's nets; tscircuit routes them again. When KiCad is installed, its command-line program
 * checks the exported board (DRC) and schematic (ERC) as a last word.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { BoardElement, BoardIssue, BoardSource } from "@vidar/protocol";
import { BOARD_SOURCE_VERSION } from "@vidar/protocol";
import { footprintOf } from "./part-sources.ts";
import { setting } from "./paths.ts";

type Item = Record<string, unknown>;
// biome-ignore lint/suspicious/noExplicitAny: tscircuit's converters are loaded by name, untyped (see board-worker.ts).
type Loose = any;
const load = async (name: string): Promise<Loose> => import(name);

export const BOARD_FILE_FORMATS = ["gerber", "bom", "pnp", "kicad", "step", "glb"] as const;
export type BoardFileFormat = (typeof BOARD_FILE_FORMATS)[number];

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const record = (v: unknown): Item =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Item) : {};

/** A file name from a board's name: letters, digits, dashes. */
export const fileStem = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "board";

const csvCell = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const csv = (rows: string[][]) => `${rows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`;

/** Each part as the assembler sees it: its value, footprint, and LCSC number when it has one. */
function partsOf(circuit: readonly Item[], source: BoardSource) {
  const props = new Map(source.elements.map((e) => [String(e.props.name), e.props]));
  return circuit
    .filter((i) => i.type === "source_component")
    .flatMap((c) => {
      const ref = str(c.name);
      if (!ref) return [];
      const own = props.get(ref) ?? {};
      const value =
        str(c.display_resistance) ??
        str(c.display_capacitance) ??
        str(c.display_inductance) ??
        str(c.manufacturer_part_number) ??
        str(c.color) ??
        str(c.ftype)?.replace(/^simple_/, "") ??
        "";
      const supplier = record(own.supplierPartNumbers);
      const jlc = Array.isArray(supplier.jlcpcb) ? str(supplier.jlcpcb[0]) : undefined;
      const footprint = typeof own.footprint === "string" ? own.footprint : (str(own.package) ?? "");
      const mpn =
        str(c.manufacturer_part_number) ??
        (typeof own.manufacturerPartNumber === "string" ? own.manufacturerPartNumber : "");
      return [{ ref, value, footprint, mpn: mpn ?? "", lcsc: jlc ?? "" }];
    });
}

/** The bill of materials in JLCPCB's columns: identical parts on one line with all their references. */
export function bomCsv(circuit: readonly Item[], source: BoardSource): string {
  const groups = new Map<
    string,
    { value: string; footprint: string; mpn: string; lcsc: string; refs: string[] }
  >();
  for (const part of partsOf(circuit, source)) {
    const key = [part.value, part.footprint, part.mpn, part.lcsc].join("|");
    const group = groups.get(key) ?? { ...part, refs: [] };
    group.refs.push(part.ref);
    groups.set(key, group);
  }
  return csv([
    ["Comment", "Designator", "Footprint", "Manufacturer Part", "LCSC Part #", "Quantity"],
    ...[...groups.values()].map((g) => [
      g.value,
      g.refs.join(","),
      g.footprint,
      g.mpn,
      g.lcsc,
      String(g.refs.length),
    ]),
  ]);
}

/** The pick-and-place list (CPL) in JLCPCB's columns: where each part's centre is, its side and turn. */
export function pnpCsv(circuit: readonly Item[]): string {
  const names = new Map(
    circuit
      .filter((i) => i.type === "source_component")
      .map((c) => [str(c.source_component_id), str(c.name)]),
  );
  const rows = circuit
    .filter((i) => i.type === "pcb_component")
    .flatMap((c) => {
      const ref = names.get(str(c.source_component_id));
      if (!ref) return [];
      const center = record(c.center);
      const mm = (n: unknown) => `${(num(n) ?? 0).toFixed(3)}mm`;
      return [
        [
          ref,
          mm(center.x),
          mm(center.y),
          c.layer === "bottom" ? "Bottom" : "Top",
          String(num(c.rotation) ?? 0),
        ],
      ];
    });
  return csv([["Designator", "Mid X", "Mid Y", "Layer", "Rotation"], ...rows]);
}

/** The files of one format, by name. Binary files are bytes. */
export async function boardFiles(
  circuit: readonly Item[],
  source: BoardSource,
  format: BoardFileFormat,
  name: string,
  model?: () => Promise<Uint8Array>,
): Promise<Record<string, string | Uint8Array>> {
  const stem = fileStem(name);
  switch (format) {
    case "gerber": {
      const gerber = await load("circuit-json-to-gerber");
      const files = gerber.convertCircuitJsonToGerberFiles(circuit) as Record<string, string>;
      const { zipSync, strToU8 } = await load("fflate");
      const zip = zipSync(
        Object.fromEntries(Object.entries(files).map(([file, text]) => [file, strToU8(text)])),
      );
      return { [`${stem}-gerber.zip`]: zip as Uint8Array };
    }
    case "bom":
      return { [`${stem}-bom.csv`]: bomCsv(circuit, source) };
    case "pnp":
      return { [`${stem}-cpl.csv`]: pnpCsv(circuit) };
    case "kicad": {
      const kicad = await load("circuit-json-to-kicad");
      const pcb = new kicad.CircuitJsonToKicadPcbConverter(circuit);
      pcb.runUntilFinished();
      const sch = new kicad.CircuitJsonToKicadSchConverter(circuit);
      sch.runUntilFinished();
      const pro = new kicad.CircuitJsonToKicadProConverter(circuit, {
        projectName: stem,
        schematicFilename: `${stem}.kicad_sch`,
        pcbFilename: `${stem}.kicad_pcb`,
      });
      pro.runUntilFinished();
      return {
        [`${stem}.kicad_pcb`]: pcb.getOutputString(),
        [`${stem}.kicad_sch`]: sch.getOutputString(),
        [`${stem}.kicad_pro`]: pro.getOutputString(),
      };
    }
    case "step": {
      const step = await load("circuit-json-to-step");
      return {
        [`${stem}.step`]: String(
          await step.circuitJsonToStep(circuit, { exportMode: "assembly", productName: stem }),
        ),
      };
    }
    case "glb": {
      if (!model) throw new Error("No 3D model.");
      return { [`${stem}.glb`]: await model() };
    }
  }
}

// --- KiCad's files in -------------------------------------------------------------------------------

/**
 * A KiCad board (and its schematic, when given) as a board source: each footprint a part with its own pads,
 * placed where KiCad had it, its pins put on KiCad's nets. tscircuit routes the connections again.
 */
export async function boardFromKicad(
  files: Record<string, string>,
): Promise<{ source: BoardSource; warnings: string[] }> {
  const kicad = await load("kicad-to-circuit-json");
  const converter = new kicad.KicadToCircuitJsonConverter();
  for (const [file, text] of Object.entries(files)) converter.addFile(file, text);
  converter.runUntilFinished();
  const circuit = converter.getOutput() as Item[];
  const warnings = (converter.getWarnings?.() ?? []) as string[];
  const board = circuit.find((i) => i.type === "pcb_board");
  const sourceComponents = new Map(
    circuit.filter((i) => i.type === "source_component").map((c) => [str(c.source_component_id), c]),
  );
  const netNames = new Map<string, string>();
  for (const net of circuit.filter((i) => i.type === "source_net")) {
    const id = str(net.source_net_id);
    const name = str(net.name);
    if (id && name) netNames.set(id, name);
  }
  // Which net each source port is on, from the source traces that join ports to nets.
  const portNet = new Map<string, string>();
  for (const trace of circuit.filter((i) => i.type === "source_trace")) {
    const nets = (Array.isArray(trace.connected_source_net_ids) ? trace.connected_source_net_ids : []).map(
      String,
    );
    const net = nets.map((id) => netNames.get(id)).find(Boolean);
    if (!net) continue;
    for (const port of Array.isArray(trace.connected_source_port_ids) ? trace.connected_source_port_ids : [])
      portNet.set(String(port), net);
  }
  const elements: BoardElement[] = [];
  const taken = new Set<string>();
  for (const component of circuit.filter((i) => i.type === "pcb_component")) {
    const sourceComponent = sourceComponents.get(str(component.source_component_id));
    let ref = str(sourceComponent?.name) ?? `U${elements.length + 1}`;
    while (taken.has(ref)) ref = `${ref}_`;
    taken.add(ref);
    const id = str(component.pcb_component_id);
    const own = circuit.filter((i) => i.pcb_component_id === id);
    const ports = circuit.filter(
      (i) => i.type === "source_port" && i.source_component_id === component.source_component_id,
    );
    const footprint = footprintOf([
      component,
      ...own,
      ...ports,
      ...circuit.filter((i) => i.type === "pcb_port" && i.pcb_component_id === id),
    ]);
    const center = record(component.center);
    elements.push({
      type: "chip",
      props: {
        name: ref,
        pcbX: num(center.x) ?? 0,
        pcbY: num(center.y) ?? 0,
        ...(num(component.rotation) ? { pcbRotation: num(component.rotation) as number } : {}),
        ...(component.layer === "bottom" ? { layer: "bottom" } : {}),
        ...(str(sourceComponent?.manufacturer_part_number)
          ? { manufacturerPartNumber: str(sourceComponent?.manufacturer_part_number) as string }
          : {}),
      },
      ...(footprint ? { children: [footprint] } : {}),
    });
    let trace = 0;
    for (const port of ports) {
      const net = portNet.get(String(port.source_port_id));
      const pin = str(port.name);
      if (!net || !pin) continue;
      elements.push({
        type: "trace",
        props: {
          name: `${ref}_T${++trace}`,
          from: `.${ref} > .${pin}`,
          to: `net.${net.replace(/[^A-Za-z0-9_+\-.]/g, "_")}`,
        },
      });
    }
  }
  return {
    source: {
      version: BOARD_SOURCE_VERSION,
      board: {
        width: `${num(board?.width) ?? 50}mm`,
        height: `${num(board?.height) ?? 40}mm`,
      },
      elements,
    },
    warnings,
  };
}

// --- kicad-cli ------------------------------------------------------------------------------------------

/** KiCad's command-line program, when KiCad is installed: `VIDAR_KICAD_CLI`, PATH, then Program Files. */
export function findKicadCli(env: Record<string, string | undefined> = process.env): string | undefined {
  const configured = setting("KICAD_CLI", env);
  if (configured && existsSync(configured)) return configured;
  const onPath = Bun.which("kicad-cli");
  if (onPath) return onPath;
  for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], "C:\\Program Files"].filter(
    Boolean,
  ) as string[]) {
    const root = join(base, "KiCad");
    if (!existsSync(root)) continue;
    const versions = readdirSync(root).sort().reverse();
    for (const version of versions) {
      const cli = join(root, version, "bin", "kicad-cli.exe");
      if (existsSync(cli)) return cli;
    }
  }
  return undefined;
}

/** KiCad's DRC or ERC report (JSON) as board problems. */
export function kicadIssues(report: unknown, check: "drc" | "erc"): BoardIssue[] {
  const body = record(report);
  const groups = [
    ...(Array.isArray(body.violations) ? body.violations : []),
    ...(Array.isArray(body.unconnected_items) ? body.unconnected_items : []),
    ...(Array.isArray(body.schematic_parity) ? body.schematic_parity : []),
    ...(Array.isArray(body.sheets)
      ? body.sheets.flatMap((s) =>
          Array.isArray(record(s).violations) ? (record(s).violations as unknown[]) : [],
        )
      : []),
  ];
  return groups.map((entry) => {
    const v = record(entry);
    const items = Array.isArray(v.items) ? v.items.map(record) : [];
    const where = items
      .map((i) => str(i.description))
      .filter(Boolean)
      .join("; ");
    const pos = record(items[0]?.pos);
    const x = num(pos.x);
    const y = num(pos.y);
    return {
      type: `kicad_${check}_${str(v.type) ?? "violation"}`,
      level: v.severity === "warning" ? "warning" : "error",
      category: check,
      message: `KiCad ${check.toUpperCase()}: ${str(v.description) ?? str(v.type) ?? "problem"}${where ? ` (${where})` : ""}`,
      ...(x !== undefined && y !== undefined ? { at: [x, -y] as [number, number] } : {}),
    } satisfies BoardIssue;
  });
}
