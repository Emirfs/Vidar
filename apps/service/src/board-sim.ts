/**
 * Circuit simulation (ADR 0027, phase 4): a board's Circuit JSON as a SPICE netlist for ngspice, and
 * ngspice's answer as voltages, currents and signals. Nodes are named after the board's nets, so results
 * read as `V5` and `GND` rather than node numbers. Parts SPICE has no model for (a connector, an unknown
 * chip) are left out and said so; common regulators get a simple behavioural model.
 */
import type { BoardSource, SimulationResult, SimulationSetup, SimulationSignal } from "@cockpit/protocol";

type Item = Record<string, unknown>;

/** A netlist and what is needed to read ngspice's answer back. */
export interface Netlist {
  text: string;
  /** ngspice's (lower-case) node name → the net's name. */
  nets: Map<string, string>;
  /** Each part with a current to report: its reference, ngspice's current vector, its two nodes. */
  parts: { ref: string; vector: string; plus: string; minus: string }[];
  /** ngspice's supply source name → the net it feeds. */
  supplies: Map<string, string>;
  notes: string[];
}

/** An operation that cannot be simulated: the message says why. */
export class SimulationError extends Error {}

const GROUND = /^(gnd|agnd|dgnd|pgnd|vss|0|ground)$/i;

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A value with an SI prefix, as people write it: "3.7V", "10k", "4.7u" → 3.7, 10000, 4.7e-6. */
export function siValue(text: unknown): number | undefined {
  if (typeof text === "number") return Number.isFinite(text) ? text : undefined;
  if (typeof text !== "string") return undefined;
  const match = /^\s*([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*([pnuµmkMG]?)/i.exec(text);
  if (!match?.[1]) return undefined;
  const scale: Record<string, number> = {
    p: 1e-12,
    n: 1e-9,
    u: 1e-6,
    µ: 1e-6,
    m: 1e-3,
    k: 1e3,
    K: 1e3,
    M: 1e6,
    G: 1e9,
  };
  // "m" is milli and "M" mega, as in SPICE's own "meg" being the only way to say mega.
  return Number(match[1]) * (match[2] ? (scale[match[2]] ?? 1) : 1);
}

/** A SPICE-safe name: letters, digits and underscores. */
const safe = (name: string) => name.replace(/[^A-Za-z0-9_]/g, "_");

/** LED models by colour: forward drop about 1.9 V for red to about 3 V for blue and white. */
const LED_MODELS: Record<string, string> = {
  red: "IS=1e-19 N=1.9 RS=8",
  orange: "IS=1e-19 N=2.0 RS=8",
  yellow: "IS=1e-19 N=2.05 RS=8",
  green: "IS=1e-20 N=2.0 RS=8",
  blue: "IS=1e-26 N=2.2 RS=10",
  white: "IS=1e-26 N=2.2 RS=10",
};

/** Linear regulators by part number: output volts and dropout. */
function regulator(mpn: string): { volts: number; dropout: number } | undefined {
  const fixed = /(?:AMS1117|LM1117|LD1117|AZ1117|SPX1117|TLV1117)-?(\d+\.?\d*)/i.exec(mpn);
  if (fixed?.[1]) return { volts: Number(fixed[1]), dropout: 1.1 };
  const series78 = /(?:L|LM|MC|UA)?78(?:L|M)?(\d{2})/i.exec(mpn);
  if (series78?.[1]) return { volts: Number(series78[1]), dropout: 2 };
  const ldo = /(?:MCP1700|MCP1702|HT73\d\d|XC6206|AP2112|RT9013|ME6211)[-A-Z]*?(\d)(\d)/i.exec(mpn);
  if (ldo?.[1] && ldo[2]) return { volts: Number(`${ldo[1]}.${ldo[2]}`), dropout: 0.25 };
  return undefined;
}

/**
 * The netlist of a compiled board under `setup`: every part SPICE knows, the supplies and signal on their
 * nets, and the analysis.
 */
export function buildNetlist(circuit: readonly Item[], source: BoardSource, setup: SimulationSetup): Netlist {
  const notes: string[] = [];
  const components = new Map(
    circuit.filter((i) => i.type === "source_component").map((c) => [str(c.source_component_id), c]),
  );
  const netNames = new Map<string, string>();
  for (const net of circuit.filter((i) => i.type === "source_net")) {
    const key = str(net.subcircuit_connectivity_map_key);
    const name = str(net.name);
    if (key && name && !netNames.has(key)) netNames.set(key, name);
  }
  const nets = new Map<string, string>();
  let unnamed = 0;
  const keyNode = new Map<string, string>();
  const nodeOfKey = (key: string | undefined): string => {
    if (!key) return `nc${++unnamed}`;
    const known = keyNode.get(key);
    if (known) return known;
    const name = netNames.get(key) ?? `Net${keyNode.size + 1}`;
    const node = GROUND.test(name) ? "0" : safe(name).toLowerCase();
    keyNode.set(key, node);
    nets.set(node, GROUND.test(name) ? "GND" : name);
    return node;
  };
  // Each part's pins by name and by hint, so `.U1 > .VIN` and `pin3` both find the same node.
  const pins = new Map<string, Map<string, string>>();
  for (const port of circuit.filter((i) => i.type === "source_port")) {
    const part = str(components.get(str(port.source_component_id))?.name);
    if (!part) continue;
    const node = nodeOfKey(str(port.subcircuit_connectivity_map_key));
    const map = pins.get(part) ?? new Map<string, string>();
    for (const name of [str(port.name), ...(Array.isArray(port.port_hints) ? port.port_hints : [])])
      if (typeof name === "string" && !map.has(name.toLowerCase())) map.set(name.toLowerCase(), node);
    pins.set(part, map);
  }
  const nodeByName = new Map([...nets].map(([node, name]) => [name.toLowerCase(), node]));
  const netNode = (net: string): string => {
    if (GROUND.test(net)) return "0";
    const node = nodeByName.get(net.toLowerCase());
    if (!node)
      throw new SimulationError(
        `There is no net ${net} on the board. Nets: ${[...nets.values()].join(", ")}.`,
      );
    return node;
  };
  if (![...nets.keys()].includes("0"))
    throw new SimulationError("The board has no ground net: connect the 0 V side to a net named GND.");

  const sourceProps = new Map(source.elements.map((e) => [String(e.props.name), e.props]));
  const closed = new Set(setup.closed ?? []);
  const lines: string[] = [`* ${source.elements.length} elements, simulated by cockpit`];
  const models = new Set<string>();
  const parts: Netlist["parts"] = [];
  const pin = (part: string, ...names: string[]) => {
    const map = pins.get(part);
    for (const name of names) {
      const node = map?.get(name.toLowerCase());
      if (node) return node;
    }
    // A supplier's numbered pins (VOUT1, VOUT2) answer to their name without the number.
    for (const name of names)
      for (const [pinName, node] of map ?? [])
        if (new RegExp(`^${name.toLowerCase()}\\d+$`).test(pinName)) return node;
    return undefined;
  };
  const two = (ref: string, a = ["pin1", "anode", "pos"], b = ["pin2", "cathode", "neg"]) => {
    const plus = pin(ref, ...a);
    const minus = pin(ref, ...b);
    return plus && minus ? { plus, minus } : undefined;
  };
  const add = (
    letter: string,
    ref: string,
    nodes: { plus: string; minus: string },
    rest: string,
    vector: string,
  ) => {
    const name = `${letter}${safe(ref)}`;
    lines.push(`${name} ${nodes.plus} ${nodes.minus} ${rest}`);
    parts.push({ ref, vector: `@${name.toLowerCase()}[${vector}]`, ...nodes });
  };

  for (const component of components.values()) {
    const ref = str(component.name);
    if (!ref) continue;
    const ftype = str(component.ftype) ?? "";
    const props = sourceProps.get(ref) ?? {};
    switch (ftype) {
      case "simple_resistor":
      case "simple_capacitor":
      case "simple_inductor":
      case "simple_fuse": {
        const nodes = two(ref);
        const value =
          ftype === "simple_resistor"
            ? num(component.resistance)
            : ftype === "simple_capacitor"
              ? num(component.capacitance)
              : ftype === "simple_inductor"
                ? num(component.inductance)
                : 0.05;
        if (!nodes || value === undefined) {
          notes.push(`${ref} has no value and is left out.`);
          break;
        }
        const letter = ftype === "simple_capacitor" ? "C" : ftype === "simple_inductor" ? "L" : "R";
        add(letter, ref, nodes, String(value), "i");
        break;
      }
      case "simple_led":
      case "simple_diode": {
        const nodes = two(ref);
        if (!nodes) break;
        const color = (str(component.color) ?? "red").toLowerCase();
        const model = ftype === "simple_led" ? `LED_${safe(color).toUpperCase()}` : "DIODE";
        models.add(
          ftype === "simple_led"
            ? `.model ${model} D(${LED_MODELS[color] ?? LED_MODELS.red})`
            : `.model DIODE D(IS=2.5n N=1.75 RS=0.6 BV=100 IBV=100u CJO=4p)`,
        );
        add("D", ref, nodes, model, "id");
        break;
      }
      case "simple_transistor": {
        const c = pin(ref, "collector", "c");
        const b = pin(ref, "base", "b");
        const e = pin(ref, "emitter", "e");
        if (!c || !b || !e) break;
        const pnp = str(component.transistor_type) === "pnp";
        models.add(
          pnp
            ? ".model PNP_GENERIC PNP(IS=1e-14 BF=200 VAF=100 CJE=8p CJC=5p)"
            : ".model NPN_GENERIC NPN(IS=1e-14 BF=200 VAF=100 CJE=8p CJC=4p)",
        );
        const name = `Q${safe(ref)}`;
        lines.push(`${name} ${c} ${b} ${e} ${pnp ? "PNP_GENERIC" : "NPN_GENERIC"}`);
        parts.push({ ref, vector: `@${name.toLowerCase()}[ic]`, plus: c, minus: e });
        break;
      }
      case "simple_mosfet": {
        const d = pin(ref, "drain");
        const g = pin(ref, "gate");
        const s = pin(ref, "source");
        if (!d || !g || !s) break;
        const p = str(component.channel_type) === "p";
        models.add(
          p
            ? ".model PMOS_GENERIC PMOS(LEVEL=1 VTO=-2 KP=0.05)"
            : ".model NMOS_GENERIC NMOS(LEVEL=1 VTO=2 KP=0.1)",
        );
        const name = `M${safe(ref)}`;
        lines.push(`${name} ${d} ${g} ${s} ${s} ${p ? "PMOS_GENERIC" : "NMOS_GENERIC"} W=1m L=2u`);
        parts.push({ ref, vector: `@${name.toLowerCase()}[id]`, plus: d, minus: s });
        break;
      }
      case "simple_voltage_source":
      case "simple_power_source": {
        const nodes = two(
          ref,
          ["pin1", "terminal1", "pos", "anode"],
          ["pin2", "terminal2", "neg", "cathode"],
        );
        const volts = num(component.voltage) ?? siValue(props.voltage);
        if (!nodes || volts === undefined) {
          notes.push(`${ref} has no voltage and is left out.`);
          break;
        }
        const name = `V${safe(ref)}`;
        lines.push(`${name} ${nodes.plus} ${nodes.minus} DC ${volts}`);
        parts.push({ ref, vector: `i(${name.toLowerCase()})`, ...nodes });
        break;
      }
      case "simple_switch":
      case "simple_push_button": {
        const on = closed.has(ref) || props.closed === true;
        const a = pin(ref, "pin1");
        const b = ftype === "simple_push_button" ? pin(ref, "pin3") : pin(ref, "pin2");
        if (!a || !b) break;
        add("R", ref, { plus: a, minus: b }, on ? "0.05" : "1e9", "i");
        if (ftype === "simple_push_button") {
          // A tactile switch's pins 1–2 and 3–4 are joined inside.
          const second = pin(ref, "pin2");
          const four = pin(ref, "pin4");
          if (second) lines.push(`R${safe(ref)}_12 ${a} ${second} 0.01`);
          if (four) lines.push(`R${safe(ref)}_34 ${b} ${four} 0.01`);
        }
        if (!on) notes.push(`${ref} is open; name it in closed to press it.`);
        break;
      }
      case "simple_chip": {
        const mpn = str(component.manufacturer_part_number) ?? "";
        const model = regulator(mpn);
        const vin = pin(ref, "vin", "in", "vi", "input");
        const vout = pin(ref, "vout", "out", "vo", "output");
        const gnd = pin(ref, "gnd", "adj", "gnd/adj");
        if (model && vin && vout && gnd) {
          const sub = `REG_${safe(String(model.volts))}_${safe(String(model.dropout))}`;
          models.add(
            [
              `.subckt ${sub} vin vout gnd`,
              `B1 vint gnd V = min(max(V(vin,gnd)-${model.dropout}, 0), ${model.volts})`,
              // What the output gives is drawn from the input, as a linear regulator does.
              "Vsense vint vmid 0",
              "R1 vmid vout 0.2",
              "F1 vin gnd Vsense 1",
              "Rq vin gnd 2k",
              ".ends",
            ].join("\n"),
          );
          lines.push(`X${safe(ref)} ${vin} ${vout} ${gnd} ${sub}`);
          notes.push(
            `${ref} (${mpn}) is modelled as a ${model.volts} V regulator with ${model.dropout} V dropout.`,
          );
        } else notes.push(`${ref}${mpn ? ` (${mpn})` : ""} has no simulation model and is left out.`);
        break;
      }
      default:
        // Connectors, test points, holes: wires and pads, nothing to simulate.
        break;
    }
  }

  const supplies = new Map<string, string>();
  for (const supply of setup.supplies ?? []) {
    const node = netNode(supply.net);
    if (node === "0") throw new SimulationError("A supply goes on a net other than GND.");
    const name = `VSUP_${safe(supply.net).toUpperCase()}`;
    const ac =
      setup.analysis === "ac" && setup.signal === undefined && supply === setup.supplies?.[0] ? " AC 1" : "";
    lines.push(`${name} ${node} 0 DC ${supply.voltage}${ac}`);
    supplies.set(name.toLowerCase(), supply.net);
  }
  if (setup.signal) {
    const s = setup.signal;
    const node = netNode(s.net);
    const offset = s.offset ?? 0;
    const delay = s.delay ?? 0;
    const name = `VSIG_${safe(s.net).toUpperCase()}`;
    const period = s.frequency ? 1 / s.frequency : (setup.stop ?? 1e-3) * 2;
    const shape =
      setup.analysis === "ac"
        ? `DC ${offset} AC ${s.amplitude}`
        : s.kind === "sine"
          ? `SIN(${offset} ${s.amplitude} ${s.frequency ?? 1000} ${delay})`
          : s.kind === "pulse"
            ? `PULSE(${offset} ${offset + s.amplitude} ${delay} ${period / 1000} ${period / 1000} ${period / 2} ${period})`
            : `PULSE(${offset} ${offset + s.amplitude} ${delay} 1u 1u 1e6 2e6)`;
    lines.push(`${name} ${node} 0 ${shape}`);
    supplies.set(name.toLowerCase(), s.net);
  }
  if (supplies.size === 0 && !lines.some((l) => /^V/.test(l)))
    throw new SimulationError(
      "Nothing powers the board: give supplies (a net and its voltage, e.g. VIN 9 V) or add a voltage source.",
    );

  const analysis = (() => {
    switch (setup.analysis) {
      case "op":
        return ".op";
      case "tran": {
        const stop = setup.stop ?? 1e-3;
        return `.tran ${setup.step ?? stop / 500} ${stop}`;
      }
      case "ac": {
        if (!setup.signal && !(setup.supplies ?? []).length)
          throw new SimulationError("AC analysis needs a signal (or a supply) to drive the circuit.");
        return `.ac dec ${setup.points ?? 20} ${setup.from ?? 10} ${setup.to ?? 1e6}`;
      }
      case "dc": {
        const sweep = setup.sweep;
        if (!sweep)
          throw new SimulationError("A DC sweep needs sweep: a supply net, start, end and increment.");
        const swept = [...supplies].find(([, net]) => net.toLowerCase() === sweep.net.toLowerCase())?.[0];
        if (!swept) throw new SimulationError(`Sweep a net that has a supply: ${sweep.net} has none.`);
        const count = Math.abs(sweep.end - sweep.start) / sweep.increment;
        if (count > 2_000)
          throw new SimulationError("A sweep of more than 2000 steps is too long; use a larger increment.");
        return `.dc ${swept.toUpperCase()} ${sweep.start} ${sweep.end} ${sweep.increment}`;
      }
    }
  })();
  // AC has no device currents to save for capacitors; the others save every part's current.
  const save =
    setup.analysis === "ac"
      ? ".save all"
      : `.save all ${parts
          .map((p) => p.vector)
          .filter((v) => v.startsWith("@"))
          .join(" ")}`;
  const text = [
    ...lines.slice(0, 1),
    ...models,
    ...lines.slice(1),
    ".options rshunt=1e12",
    save,
    analysis,
    ".end",
  ].join("\n");
  return { text, nets, parts, supplies, notes };
}

interface RawResult {
  dataType?: string;
  data?: { name: string; values: (number | { real: number; img: number })[] }[];
}

/** Every `limit`-th point, so a long run reaches the pane in a size it can draw. */
function thin<T>(values: readonly T[], limit = 600): T[] {
  if (values.length <= limit) return [...values];
  const step = values.length / limit;
  return Array.from({ length: limit }, (_, i) => values[Math.floor(i * step)] as T).concat(
    values.at(-1) as T,
  );
}

const round = (n: number) => (Math.abs(n) < 1e-15 ? 0 : Number(n.toPrecision(6)));

/** ngspice's raw answer as the protocol's result. */
export function readResult(
  netlist: Netlist,
  setup: SimulationSetup,
  raw: RawResult,
  ms: number,
): SimulationResult {
  const data = raw.data ?? [];
  const complex = raw.dataType === "complex";
  const real = (v: number | { real: number; img: number }) =>
    typeof v === "number" ? v : Math.hypot(v.real, v.img);
  const phase = (v: number | { real: number; img: number }) =>
    typeof v === "number" ? 0 : (Math.atan2(v.img, v.real) * 180) / Math.PI;
  const byName = new Map(data.map((d) => [d.name.toLowerCase(), d.values]));
  const voltages: Record<string, number> = {};
  const currents: Record<string, number> = {};
  const power: Record<string, number> = {};
  const supplied: Record<string, number> = {};
  const signals: SimulationSignal[] = [];
  const nodeVoltage = (node: string) => (node === "0" ? [0] : byName.get(`v(${node})`));

  const voltageOf = (node: string, values: (number | { real: number; img: number })[] | undefined) => {
    const net = netlist.nets.get(node);
    if (!net || !values) return;
    if (setup.analysis === "op") voltages[net] = round(real(values[0] ?? 0));
    else
      signals.push({
        kind: "voltage",
        ref: net,
        values: thin(values).map((v) => round(real(v))),
        ...(complex ? { phase: thin(values).map((v) => round(phase(v))) } : {}),
      });
  };
  for (const node of netlist.nets.keys()) if (node !== "0") voltageOf(node, byName.get(`v(${node})`));
  if (setup.analysis === "op") voltages.GND = 0;

  for (const part of netlist.parts) {
    const values = byName.get(part.vector.startsWith("@") ? `i(${part.vector})` : part.vector);
    if (!values) continue;
    if (setup.analysis === "op") {
      const current = round(real(values[0] ?? 0));
      currents[part.ref] = current;
      const across = (nodeVoltage(part.plus)?.[0] ?? 0) as number;
      const back = (nodeVoltage(part.minus)?.[0] ?? 0) as number;
      power[part.ref] = round((Number(across) - Number(back)) * current);
    } else
      signals.push({
        kind: "current",
        ref: part.ref,
        values: thin(values).map((v) => round(real(v))),
        ...(complex ? { phase: thin(values).map((v) => round(phase(v))) } : {}),
      });
  }
  for (const [name, net] of netlist.supplies) {
    const values = byName.get(`i(${name})`);
    if (!values) continue;
    // ngspice counts a source's current into its + terminal; a supply giving current reads negative.
    if (setup.analysis === "op") supplied[net] = round(-real(values[0] ?? 0));
    else
      signals.push({
        kind: "current",
        ref: `supply ${net}`,
        values: thin(values).map((v) => round(-real(v))),
      });
  }
  const axis = setup.analysis === "tran" ? "time" : setup.analysis === "ac" ? "frequency" : undefined;
  const xValues = axis ? byName.get(axis) : setup.analysis === "dc" ? data[0]?.values : undefined;
  return {
    analysis: setup.analysis,
    voltages,
    currents,
    power,
    supplied,
    ...(xValues
      ? {
          x: {
            unit:
              setup.analysis === "tran"
                ? ("s" as const)
                : setup.analysis === "ac"
                  ? ("Hz" as const)
                  : ("V" as const),
            values: thin(xValues).map((v) => round(real(v))),
          },
        }
      : {}),
    signals,
    notes: netlist.notes,
    netlist: netlist.text,
    ms: Math.round(ms),
  };
}

const si = (value: number, unit: string): string => {
  const a = Math.abs(value);
  const [scale, prefix] =
    a === 0
      ? [1, ""]
      : a >= 1e6
        ? [1e-6, "M"]
        : a >= 1e3
          ? [1e-3, "k"]
          : a >= 1
            ? [1, ""]
            : a >= 1e-3
              ? [1e3, "m"]
              : a >= 1e-6
                ? [1e6, "µ"]
                : [1e9, "n"];
  return `${Number((value * scale).toPrecision(4))} ${prefix}${unit}`;
};

/** A result as the agent reads it: the operating point as tables, signals by their range and end. */
export function describeResult(result: SimulationResult): string {
  const lines: string[] = [];
  if (result.analysis === "op") {
    lines.push(
      "Net voltages:",
      ...Object.entries(result.voltages).map(([net, v]) => `- ${net}: ${si(v, "V")}`),
    );
    if (Object.keys(result.currents).length > 0)
      lines.push(
        "Part currents (into the first pin) and power:",
        ...Object.entries(result.currents).map(
          ([ref, i]) => `- ${ref}: ${si(i, "A")}, ${si(result.power[ref] ?? 0, "W")}`,
        ),
      );
    if (Object.keys(result.supplied).length > 0)
      lines.push(
        "Supplies give:",
        ...Object.entries(result.supplied).map(([net, i]) => `- ${net}: ${si(i, "A")}`),
      );
  } else {
    const unit = result.x?.unit ?? "";
    const xs = result.x?.values ?? [];
    lines.push(
      `${result.analysis === "tran" ? "Over time" : result.analysis === "ac" ? "Over frequency" : "Over the sweep"}: ${si(xs[0] ?? 0, unit)} to ${si(xs.at(-1) ?? 0, unit)}, ${xs.length} points.`,
    );
    for (const s of result.signals) {
      const u = s.kind === "voltage" ? "V" : "A";
      const min = Math.min(...s.values);
      const max = Math.max(...s.values);
      lines.push(
        `- ${s.kind === "voltage" ? `V(${s.ref})` : `I(${s.ref})`}: ${si(min, u)} … ${si(max, u)}, ends at ${si(s.values.at(-1) ?? 0, u)}`,
      );
    }
  }
  if (result.notes.length > 0) lines.push("Notes:", ...result.notes.map((n) => `- ${n}`));
  return lines.join("\n");
}

const COLORS = ["#2b6de0", "#e0542b", "#1f9d55", "#a24bd6", "#d69a00", "#0aa3a3", "#c2185b", "#5d6d7e"];

/**
 * A chart of a result's signals as SVG, for the model to look at: voltages on the left axis, currents on
 * the right, frequency on a log axis. Pure text, so the worker turns it into a PNG.
 */
export function plotSvg(full: SimulationResult, width = 1100, height = 560): string {
  // Six lines are as many as a picture keeps apart.
  const result = { ...full, signals: full.signals.slice(0, 6) };
  const xs = result.x?.values ?? [];
  const log = result.x?.unit === "Hz";
  const pad = { left: 70, right: 70, top: 30, bottom: 50 };
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  const fx = (x: number) => (log ? Math.log10(Math.max(x, 1e-12)) : x);
  const x0 = fx(xs[0] ?? 0);
  const x1 = fx(xs.at(-1) ?? 1);
  const sx = (x: number) => pad.left + ((fx(x) - x0) / (x1 - x0 || 1)) * w;
  const range = (kind: "voltage" | "current") => {
    const all = result.signals.filter((s) => s.kind === kind).flatMap((s) => s.values);
    if (all.length === 0) return undefined;
    let lo = Math.min(...all);
    let hi = Math.max(...all);
    if (hi - lo < 1e-12) {
      lo -= 1;
      hi += 1;
    }
    const margin = (hi - lo) * 0.08;
    return { lo: lo - margin, hi: hi + margin };
  };
  const ranges = { voltage: range("voltage"), current: range("current") };
  const sy = (kind: "voltage" | "current", v: number) => {
    const r = ranges[kind] ?? { lo: 0, hi: 1 };
    return pad.top + h - ((v - r.lo) / (r.hi - r.lo)) * h;
  };
  const xml = (t: string) => t.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="sans-serif" font-size="13">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<rect x="${pad.left}" y="${pad.top}" width="${w}" height="${h}" fill="none" stroke="#999"/>`,
  ];
  for (let i = 0; i <= 4; i++) {
    const y = pad.top + (h * i) / 4;
    parts.push(`<line x1="${pad.left}" x2="${pad.left + w}" y1="${y}" y2="${y}" stroke="#eee"/>`);
    for (const kind of ["voltage", "current"] as const) {
      const r = ranges[kind];
      if (!r) continue;
      const v = r.hi - ((r.hi - r.lo) * i) / 4;
      const x = kind === "voltage" ? pad.left - 6 : pad.left + w + 6;
      parts.push(
        `<text x="${x}" y="${y + 4}" text-anchor="${kind === "voltage" ? "end" : "start"}" fill="#555">${xml(si(v, kind === "voltage" ? "V" : "A"))}</text>`,
      );
    }
  }
  for (let i = 0; i <= 4; i++) {
    const x = pad.left + (w * i) / 4;
    const value = log
      ? 10 ** (x0 + ((x1 - x0) * i) / 4)
      : (xs[0] ?? 0) + (((xs.at(-1) ?? 0) - (xs[0] ?? 0)) * i) / 4;
    parts.push(
      `<text x="${x}" y="${pad.top + h + 20}" text-anchor="middle" fill="#555">${xml(si(value, result.x?.unit ?? ""))}</text>`,
    );
  }
  result.signals.forEach((signal, index) => {
    const color = COLORS[index % COLORS.length] as string;
    const points = signal.values
      .map((v, i) => `${sx(xs[i] ?? 0).toFixed(1)},${sy(signal.kind, v).toFixed(1)}`)
      .join(" ");
    parts.push(
      `<polyline points="${points}" fill="none" stroke="${color}" stroke-width="2"${signal.kind === "current" ? ' stroke-dasharray="6 3"' : ""}/>`,
      `<text x="${pad.left + (index % 6) * 160}" y="18" fill="${color}">${xml(signal.kind === "voltage" ? `V(${signal.ref})` : `I(${signal.ref})`)}</text>`,
    );
  });
  parts.push("</svg>");
  return parts.join("");
}
