/**
 * Board operations (ADR 0027): the only way a board's source changes, for a person in the pane and for the
 * agent alike. Pure functions over the source; whether the result still compiles is the compiler's to say.
 */
import {
  BOARD_ELEMENTS_MAX,
  BOARD_SOURCE_VERSION,
  type BoardElement,
  type BoardElementType,
  type BoardOp,
  type BoardPropValue,
  BoardSource,
} from "@cockpit/protocol";

/** An operation that cannot apply: the message says why, in words the agent can act on. */
export class BoardOpError extends Error {}

/** The reference prefix of each kind of element that gets a name of its own. */
export const REF_PREFIX: Partial<Record<BoardElementType, string>> = {
  resistor: "R",
  capacitor: "C",
  inductor: "L",
  led: "D",
  diode: "D",
  transistor: "Q",
  mosfet: "Q",
  chip: "U",
  opamp: "U",
  pinheader: "J",
  connector: "J",
  pushbutton: "SW",
  switch: "SW",
  crystal: "Y",
  resonator: "Y",
  fuse: "F",
  potentiometer: "RV",
  battery: "BT",
  voltagesource: "V",
  currentsource: "I",
  testpoint: "TP",
  jumper: "JP",
  solderjumper: "JP",
  hole: "H",
  via: "VIA",
  fiducial: "FID",
  netlabel: "NL",
  trace: "T",
  copperpour: "CP",
  silkscreentext: "TXT",
};

/** Children of a part's footprint: they belong to the part, not the board. */
const CHILD_ONLY = new Set<BoardElementType>(["smtpad", "platedhole", "cadmodel"]);

export const nameOf = (element: BoardElement): string | undefined =>
  typeof element.props.name === "string" ? element.props.name : undefined;

/** The part a pin selector names: `.R1 > .pin1` → R1; nets and anything else → undefined. */
export function partOf(selector: string): string | undefined {
  const match = /^\s*\.([^\s>]+)\s*>/.exec(selector);
  return match?.[1];
}

/** Whether `selector` is a net (`net.GND`), and its name. */
export function netOf(selector: string): string | undefined {
  const match = /^\s*net\.([A-Za-z0-9_+\-.]+)\s*$/.exec(selector);
  return match?.[1];
}

/** The next free reference for a kind: R1, R2 … */
export function nextRef(elements: readonly BoardElement[], type: BoardElementType): string {
  const prefix = REF_PREFIX[type] ?? type.toUpperCase();
  const taken = new Set(elements.map(nameOf));
  for (let n = 1; ; n++) if (!taken.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

const traceEnds = (element: BoardElement): string[] =>
  element.type === "trace"
    ? [element.props.from, element.props.to].filter((end): end is string => typeof end === "string")
    : [];

/** Elements that connect to part `name`: its traces, and net labels or probes pointing at it. */
const touches = (element: BoardElement, name: string): boolean =>
  traceEnds(element).some((end) => partOf(end) === name) ||
  (typeof element.props.connectsTo === "string" && partOf(element.props.connectsTo) === name);

/** A selector with part `from` renamed to `to`. */
const rename = (selector: BoardPropValue, from: string, to: string): BoardPropValue =>
  typeof selector === "string" && partOf(selector) === from
    ? selector.replace(`.${from}`, `.${to}`)
    : selector;

function merge(
  props: Record<string, BoardPropValue>,
  change: Record<string, BoardPropValue>,
): Record<string, BoardPropValue> {
  const next = { ...props };
  for (const [key, value] of Object.entries(change)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}

/** The pin end of a connection exists: a part on the board, or a net. */
function checkEnd(elements: readonly BoardElement[], end: string): void {
  if (netOf(end)) return;
  const part = partOf(end);
  if (!part)
    throw new BoardOpError(`"${end}" is neither a pin (.R1 > .pin1, .U1 > .VCC) nor a net (net.GND).`);
  if (!elements.some((e) => nameOf(e) === part))
    throw new BoardOpError(`There is no part ${part} on the board.`);
}

function find(elements: readonly BoardElement[], target: string): number {
  const index = elements.findIndex((e) => nameOf(e) === target);
  if (index < 0) {
    const names = elements.map(nameOf).filter(Boolean).slice(0, 40).join(", ");
    throw new BoardOpError(`There is no element named ${target}.${names ? ` The board has: ${names}.` : ""}`);
  }
  return index;
}

/** Applies one operation; throws `BoardOpError` when it cannot. */
export function applyOp(source: BoardSource, op: BoardOp): BoardSource {
  const elements = [...source.elements];
  switch (op.op) {
    case "add": {
      if (CHILD_ONLY.has(op.element.type))
        throw new BoardOpError(`A ${op.element.type} belongs inside a part's footprint, not on the board.`);
      if (elements.length >= BOARD_ELEMENTS_MAX)
        throw new BoardOpError(`A board holds at most ${BOARD_ELEMENTS_MAX} elements.`);
      const props = { ...op.element.props };
      if (op.element.type === "net") {
        if (typeof props.name !== "string" || !props.name) throw new BoardOpError("A net needs a name.");
      } else if (typeof props.name !== "string" || !props.name.trim()) {
        props.name = nextRef(elements, op.element.type);
      }
      const name = String(props.name).trim();
      props.name = name;
      if (elements.some((e) => nameOf(e) === name))
        throw new BoardOpError(`${name} is already on the board; give the new element another name.`);
      if (op.element.type === "trace") {
        if (typeof props.from !== "string" || typeof props.to !== "string")
          throw new BoardOpError("A trace needs from and to (pins or nets).");
        checkEnd(elements, props.from);
        checkEnd(elements, props.to);
      }
      elements.push({ ...op.element, props });
      return { ...source, elements };
    }
    case "set": {
      const index = find(elements, op.target);
      const element = elements[index] as BoardElement;
      const props = merge(element.props, op.props);
      const renamed = typeof op.props.name === "string" ? op.props.name.trim() : undefined;
      if (op.props.name === null) throw new BoardOpError("An element keeps its name; rename it instead.");
      if (renamed && renamed !== op.target) {
        if (elements.some((e) => nameOf(e) === renamed))
          throw new BoardOpError(`${renamed} is already taken.`);
        props.name = renamed;
        // Connections follow the part to its new name.
        for (const [i, other] of elements.entries()) {
          if (i === index || !touches(other, op.target)) continue;
          const next = { ...other.props };
          for (const key of ["from", "to", "connectsTo"])
            if (key in next) next[key] = rename(next[key] as BoardPropValue, op.target, renamed);
          elements[i] = { ...other, props: next };
        }
      }
      if (element.type === "trace")
        for (const key of ["from", "to"] as const) {
          const end = props[key];
          if (typeof end === "string") checkEnd(elements, end);
        }
      elements[index] = { ...element, props };
      return { ...source, elements };
    }
    case "remove": {
      const index = find(elements, op.target);
      const removed = elements[index] as BoardElement;
      // A part takes its traces with it; nothing is left pointing at a part that is gone.
      return {
        ...source,
        elements: elements.filter(
          (e, i) => i !== index && !(removed.type !== "trace" && touches(e, op.target)),
        ),
      };
    }
    case "connect": {
      checkEnd(elements, op.from);
      checkEnd(elements, op.to);
      if (op.from === op.to) throw new BoardOpError("A connection needs two different ends.");
      const exists = elements.some(
        (e) =>
          e.type === "trace" &&
          ((e.props.from === op.from && e.props.to === op.to) ||
            (e.props.from === op.to && e.props.to === op.from)),
      );
      if (exists) throw new BoardOpError(`${op.from} and ${op.to} are already connected.`);
      const name = op.name ?? nextRef(elements, "trace");
      if (elements.some((e) => nameOf(e) === name)) throw new BoardOpError(`${name} is already taken.`);
      elements.push({ type: "trace", props: { name, from: op.from, to: op.to } });
      return { ...source, elements };
    }
    case "move": {
      const index = find(elements, op.target);
      const element = elements[index] as BoardElement;
      const round = (n: number) => Math.round(n * 1000) / 1000;
      const change: Record<string, BoardPropValue> =
        op.view === "pcb"
          ? {
              pcbX: round(op.x),
              pcbY: round(op.y),
              ...(op.rotation !== undefined ? { pcbRotation: round(op.rotation) } : {}),
              ...(op.layer ? { layer: op.layer } : {}),
            }
          : {
              schX: round(op.x),
              schY: round(op.y),
              ...(op.rotation !== undefined ? { schRotation: round(op.rotation) } : {}),
            };
      elements[index] = { ...element, props: merge(element.props, change) };
      return { ...source, elements };
    }
    case "board":
      return { ...source, board: merge(source.board, op.props) };
  }
}

/** Applies operations in order; the first that cannot apply refuses them all, saying which. */
export function applyOps(source: BoardSource, ops: readonly BoardOp[]): BoardSource {
  let next = source;
  for (const [index, op] of ops.entries()) {
    try {
      next = applyOp(next, op);
    } catch (error) {
      if (error instanceof BoardOpError && ops.length > 1)
        throw new BoardOpError(`Operation ${index + 1} (${op.op}): ${error.message}`);
      throw error;
    }
  }
  return next;
}

/** A revision's text as a board source; an empty board for a board nothing was saved in yet. */
export function parseSource(text: string | undefined): BoardSource {
  if (!text) return { version: BOARD_SOURCE_VERSION, board: { width: "40mm", height: "30mm" }, elements: [] };
  return BoardSource.parse(JSON.parse(text));
}

/** The text a board source is kept as: stable, so the same board saves the same text. */
export const sourceText = (source: BoardSource): string => JSON.stringify(source);
