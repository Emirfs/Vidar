/**
 * Board checks (ADR 0027, phase 4). tscircuit reports its own problems while it builds the board, and its
 * checks package adds design rule checks (clearances, overlaps, traces off the board, unrouted pins). On
 * top of those, a few electrical rule checks of cockpit's own catch what a circuit gets wrong more often
 * than its copper does: an LED with nothing to limit its current, a polarized capacitor put in backwards,
 * two named nets shorted together.
 */
import type { BoardIssue } from "@cockpit/protocol";

type Item = Record<string, unknown>;

/** Which kind of check a problem comes from, by tscircuit's type: copper and placement, circuit, drawing. */
export function categoryOf(type: string): NonNullable<BoardIssue["category"]> {
  if (type.startsWith("pcb_")) return "drc";
  if (type.startsWith("source_") || type.startsWith("erc_")) return "erc";
  if (type.startsWith("schematic_")) return "schematic";
  return "other";
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const SUPPLY = /^(v(cc|dd|in|bat|bus|sys)|\+?\d+v\d*|v\d+(v\d*)?|\d+v\d*|vbus|pwr)$/i;
const GROUND = /^(gnd|agnd|dgnd|pgnd|vss|0|ground)$/i;

/** cockpit's own electrical rule checks on a board's Circuit JSON. */
export function ercIssues(circuit: readonly Item[]): BoardIssue[] {
  const issues: BoardIssue[] = [];
  const components = new Map(
    circuit.filter((i) => i.type === "source_component").map((c) => [str(c.source_component_id), c]),
  );
  const netNames = new Map<string, string>();
  for (const net of circuit.filter((i) => i.type === "source_net")) {
    const key = str(net.subcircuit_connectivity_map_key);
    const name = str(net.name);
    if (key && name)
      netNames.set(
        key,
        netNames.has(key) && netNames.get(key) !== name ? `${netNames.get(key)}|${name}` : name,
      );
  }
  /** Each part's pins: pin name → connectivity key; and each key's parts. */
  const pinKeys = new Map<string, Map<string, string>>();
  const keyParts = new Map<string, Set<string>>();
  for (const port of circuit.filter((i) => i.type === "source_port")) {
    const part = str(components.get(str(port.source_component_id))?.name);
    const key = str(port.subcircuit_connectivity_map_key);
    if (!part || !key) continue;
    const pins = pinKeys.get(part) ?? new Map<string, string>();
    for (const name of [str(port.name), ...(Array.isArray(port.port_hints) ? port.port_hints : [])])
      if (typeof name === "string") pins.set(name.toLowerCase(), key);
    pinKeys.set(part, pins);
    keyParts.set(key, (keyParts.get(key) ?? new Set()).add(part));
  }
  const typeOf = (part: string) =>
    str([...components.values()].find((c) => str(c.name) === part)?.ftype) ?? "";

  for (const component of components.values()) {
    const ref = str(component.name);
    if (!ref) continue;
    const pins = pinKeys.get(ref);
    if (!pins) continue;
    const ftype = str(component.ftype);
    if (ftype === "simple_led") {
      // An LED needs something in series to set its current: a resistor (or a transistor driving it).
      const keys = [pins.get("anode") ?? pins.get("pin1"), pins.get("cathode") ?? pins.get("pin2")];
      const limited = keys.some((key) =>
        [...(key ? (keyParts.get(key) ?? []) : [])].some((other) =>
          ["simple_resistor", "simple_transistor", "simple_mosfet", "simple_chip"].includes(typeOf(other)),
        ),
      );
      const connected = keys.every((key) => key && (keyParts.get(key)?.size ?? 0) > 1);
      if (connected && !limited)
        issues.push({
          type: "erc_led_without_resistor_warning",
          level: "warning",
          category: "erc",
          message: `${ref} has nothing in series to limit its current; add a resistor.`,
          refs: [ref],
        });
    }
    if (ftype === "simple_capacitor" && component.are_pins_interchangeable === false) {
      // A polarized capacitor's + pin on ground and − pin on a supply is in backwards.
      const plus = netNames.get(pins.get("pin1") ?? "");
      const minus = netNames.get(pins.get("pin2") ?? "");
      if (plus && minus && GROUND.test(plus) && SUPPLY.test(minus))
        issues.push({
          type: "erc_polarized_capacitor_reversed_error",
          level: "error",
          category: "erc",
          message: `${ref} is polarized and in backwards: its + pin is on ${plus} and its − pin on ${minus}.`,
          refs: [ref],
        });
    }
  }
  // Two names on one net: probably two nets shorted, e.g. a supply joined to ground.
  for (const [key, names] of netNames) {
    if (!names.includes("|")) continue;
    const list = names.split("|");
    const shorted = list.some((n) => GROUND.test(n)) && list.some((n) => SUPPLY.test(n));
    issues.push({
      type: shorted ? "erc_supply_shorted_to_ground_error" : "erc_nets_joined_warning",
      level: shorted ? "error" : "warning",
      category: "erc",
      message: shorted
        ? `${list.join(" and ")} are joined: the supply is shorted to ground.`
        : `${list.join(" and ")} are joined into one net.`,
      refs: [...(keyParts.get(key) ?? [])],
    });
  }
  return issues;
}
