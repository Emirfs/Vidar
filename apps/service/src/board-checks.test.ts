import { afterAll, expect, test } from "bun:test";
import { emptyBoard } from "@cockpit/protocol";
import { categoryOf } from "./board-checks.ts";
import { applyOps } from "./board-ops.ts";
import { WorkerCompiler } from "./boards.ts";

const compiler = new WorkerCompiler();
afterAll(() => compiler.stop());

test("problems are sorted into design rules, electrical rules and the schematic", () => {
  expect(categoryOf("pcb_trace_error")).toBe("drc");
  expect(categoryOf("source_missing_manufacturer_part_number_warning")).toBe("erc");
  expect(categoryOf("erc_led_without_resistor_warning")).toBe("erc");
  expect(categoryOf("schematic_missing_sheet_warning")).toBe("schematic");
});

test("an LED straight on the supply, and a polarized capacitor in backwards, are caught", async () => {
  const board = applyOps(emptyBoard(), [
    { op: "add", element: { type: "pinheader", props: { name: "J1", pinCount: 2, footprint: "pinrow2" } } },
    { op: "add", element: { type: "led", props: { name: "D1", color: "red", footprint: "0805" } } },
    {
      op: "add",
      element: {
        type: "capacitor",
        props: { name: "C1", capacitance: "10uF", footprint: "1206", polarized: true },
      },
    },
    { op: "connect", from: ".J1 > .pin1", to: "net.VCC" },
    { op: "connect", from: ".J1 > .pin2", to: "net.GND" },
    { op: "connect", from: ".D1 > .anode", to: "net.VCC" },
    { op: "connect", from: ".D1 > .cathode", to: "net.GND" },
    { op: "connect", from: ".C1 > .pin1", to: "net.GND" },
    { op: "connect", from: ".C1 > .pin2", to: "net.VCC" },
  ]);
  const { issues = [] } = await compiler.compile(board);
  const erc = issues.filter((i) => i.category === "erc" && i.type.startsWith("erc_"));
  expect(erc.map((i) => [i.type, i.refs])).toEqual([
    ["erc_led_without_resistor_warning", ["D1"]],
    ["erc_polarized_capacitor_reversed_error", ["C1"]],
  ]);
  // A resistor in series puts the LED right.
  const fixed = applyOps(board, [
    { op: "remove", target: "D1" },
    { op: "add", element: { type: "led", props: { name: "D1", color: "red", footprint: "0805" } } },
    { op: "add", element: { type: "resistor", props: { name: "R1", resistance: "1k", footprint: "0603" } } },
    { op: "connect", from: ".R1 > .pin1", to: "net.VCC" },
    { op: "connect", from: ".R1 > .pin2", to: ".D1 > .anode" },
    { op: "connect", from: ".D1 > .cathode", to: "net.GND" },
  ]);
  const again = await compiler.compile(fixed);
  expect(again.issues?.some((i) => i.type === "erc_led_without_resistor_warning")).toBe(false);
}, 60_000);
