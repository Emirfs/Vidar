import { afterAll, expect, test } from "bun:test";
import { type BoardSource, emptyBoard } from "@cockpit/protocol";
import { applyOps } from "./board-ops.ts";
import { buildNetlist, describeResult, siValue } from "./board-sim.ts";
import { WorkerCompiler } from "./boards.ts";

/** The demo board: a 5 V regulator from VIN, its capacitors, and a green LED with its resistor. */
const regulatorBoard = (): BoardSource =>
  applyOps(emptyBoard(), [
    { op: "add", element: { type: "pinheader", props: { name: "J1", pinCount: 2, footprint: "pinrow2" } } },
    {
      op: "add",
      element: {
        type: "chip",
        props: {
          name: "U1",
          manufacturerPartNumber: "AMS1117-5.0",
          footprint: "sot223",
          pinLabels: { pin1: "GND", pin2: "VOUT", pin3: "VIN", pin4: "TAB" },
        },
      },
    },
    {
      op: "add",
      element: { type: "capacitor", props: { name: "C1", capacitance: "10uF", footprint: "0805" } },
    },
    { op: "add", element: { type: "resistor", props: { name: "R1", resistance: "330", footprint: "0603" } } },
    { op: "add", element: { type: "led", props: { name: "D1", color: "green", footprint: "0603" } } },
    { op: "connect", from: ".J1 > .pin1", to: "net.VIN" },
    { op: "connect", from: ".J1 > .pin2", to: "net.GND" },
    { op: "connect", from: ".U1 > .VIN", to: "net.VIN" },
    { op: "connect", from: ".U1 > .GND", to: "net.GND" },
    { op: "connect", from: ".U1 > .VOUT", to: "net.V5" },
    { op: "connect", from: ".C1 > .pin1", to: "net.V5" },
    { op: "connect", from: ".C1 > .pin2", to: "net.GND" },
    { op: "connect", from: ".R1 > .pin1", to: "net.V5" },
    { op: "connect", from: ".R1 > .pin2", to: ".D1 > .anode" },
    { op: "connect", from: ".D1 > .cathode", to: "net.GND" },
  ]);

const compiler = new WorkerCompiler();
afterAll(() => compiler.stop());

test("values with SI prefixes read as people write them", () => {
  expect(siValue("3.7V")).toBe(3.7);
  expect(siValue("10k")).toBe(10_000);
  expect(siValue("4.7u")).toBeCloseTo(4.7e-6);
  expect(siValue("2M")).toBe(2e6);
  expect(siValue("abc")).toBeUndefined();
});

test("the netlist names nodes after nets, models the regulator and leaves the connector out", async () => {
  const board = regulatorBoard();
  const { circuit = [] } = await compiler.compile(board);
  const netlist = buildNetlist(circuit, board, { analysis: "op", supplies: [{ net: "VIN", voltage: 9 }] });
  expect(netlist.text).toContain("VSUP_VIN vin 0 DC 9");
  expect(netlist.text).toContain("RR1 v5 ");
  expect(netlist.text).toContain("XU1 vin v5 0 REG_5_1_1");
  expect(netlist.text).toMatch(/DD1 \w+ 0 LED_GREEN/);
  expect(netlist.notes).toContain("U1 (AMS1117-5.0) is modelled as a 5 V regulator with 1.1 V dropout.");
  expect(() => buildNetlist(circuit, board, { analysis: "op" })).toThrow("Nothing powers the board");
  expect(() =>
    buildNetlist(circuit, board, { analysis: "op", supplies: [{ net: "V12", voltage: 12 }] }),
  ).toThrow("There is no net V12");
}, 60_000);

test("the operating point: 5 V out of the regulator and the LED's current through its resistor", async () => {
  const { simulation } = await compiler.simulate(regulatorBoard(), {
    analysis: "op",
    supplies: [{ net: "VIN", voltage: 9 }],
  });
  expect(simulation.voltages.V5).toBeCloseTo(5, 1);
  expect(simulation.voltages.VIN).toBe(9);
  // About (5 V − the green LED's drop) / 330 Ω.
  expect(simulation.currents.R1).toBeGreaterThan(0.007);
  expect(simulation.currents.R1).toBeLessThan(0.011);
  expect(simulation.currents.D1).toBeCloseTo(simulation.currents.R1 ?? 0, 4);
  expect(simulation.power.R1).toBeGreaterThan(0);
  expect(simulation.supplied.VIN).toBeGreaterThan(simulation.currents.R1 ?? 0);
  expect(describeResult(simulation)).toContain("- V5: 4.99");
}, 60_000);

test("over time, frequency and a sweep: signals with their axis, and a chart", async () => {
  const board = regulatorBoard();
  const tran = await compiler.simulate(
    board,
    {
      analysis: "tran",
      signal: { net: "VIN", kind: "step", amplitude: 9 },
      stop: 2e-3,
    },
    true,
  );
  expect(tran.simulation.x?.unit).toBe("s");
  const v5 = tran.simulation.signals.find((s) => s.kind === "voltage" && s.ref === "V5");
  expect(v5?.values.at(-1)).toBeCloseTo(5, 1);
  expect(tran.picture && Buffer.from(tran.picture.data, "base64").subarray(1, 4).toString()).toBe("PNG");

  const sweep = await compiler.simulate(board, {
    analysis: "dc",
    supplies: [{ net: "VIN", voltage: 0 }],
    sweep: { net: "VIN", start: 0, end: 12, increment: 0.5 },
  });
  const out = sweep.simulation.signals.find((s) => s.ref === "V5")?.values ?? [];
  expect(out[0]).toBeCloseTo(0, 1);
  // Below the dropout it follows the input; above, it holds 5 V.
  expect(out.at(-1)).toBeCloseTo(5, 1);

  const ac = await compiler.simulate(board, {
    analysis: "ac",
    signal: { net: "VIN", kind: "sine", amplitude: 1, offset: 9 },
    from: 10,
    to: 1e5,
  });
  expect(ac.simulation.x?.unit).toBe("Hz");
  expect(ac.simulation.signals.find((s) => s.ref === "VIN")?.phase).toBeDefined();
}, 120_000);
