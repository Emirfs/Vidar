import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BoardSource, emptyBoard } from "@cockpit/protocol";
import { boardFromKicad, bomCsv, fileStem, findKicadCli, kicadIssues, pnpCsv } from "./board-files.ts";
import { applyOps } from "./board-ops.ts";
import { WorkerCompiler } from "./boards.ts";

const compiler = new WorkerCompiler();
afterAll(() => compiler.stop());

/** Two LEDs with their resistors from a header: identical parts share a line in the bill of materials. */
const board = (): BoardSource =>
  applyOps(emptyBoard(), [
    { op: "add", element: { type: "pinheader", props: { name: "J1", pinCount: 2, footprint: "pinrow2" } } },
    {
      op: "add",
      element: {
        type: "resistor",
        props: {
          name: "R1",
          resistance: "330",
          footprint: "0603",
          supplierPartNumbers: { jlcpcb: ["C23138"] },
        },
      },
    },
    {
      op: "add",
      element: {
        type: "resistor",
        props: {
          name: "R2",
          resistance: "330",
          footprint: "0603",
          supplierPartNumbers: { jlcpcb: ["C23138"] },
        },
      },
    },
    { op: "add", element: { type: "led", props: { name: "D1", color: "green", footprint: "0603" } } },
    { op: "add", element: { type: "led", props: { name: "D2", color: "green", footprint: "0603" } } },
    { op: "connect", from: ".J1 > .pin1", to: "net.V5" },
    { op: "connect", from: ".J1 > .pin2", to: "net.GND" },
    { op: "connect", from: ".R1 > .pin1", to: "net.V5" },
    { op: "connect", from: ".R2 > .pin1", to: "net.V5" },
    { op: "connect", from: ".R1 > .pin2", to: ".D1 > .anode" },
    { op: "connect", from: ".R2 > .pin2", to: ".D2 > .anode" },
    { op: "connect", from: ".D1 > .cathode", to: "net.GND" },
    { op: "connect", from: ".D2 > .cathode", to: "net.GND" },
  ]);

test("file names come from the board's name", () => {
  expect(fileStem("LED ve 5V regülatör!")).toBe("LED-ve-5V-regulator");
  expect(fileStem("***")).toBe("board");
});

test("the bill of materials groups identical parts; the CPL lists each part's centre, side and turn", async () => {
  const source = board();
  const { circuit = [] } = await compiler.compile(source);
  const bom = bomCsv(circuit, source).trim().split("\n");
  expect(bom[0]).toBe("Comment,Designator,Footprint,Manufacturer Part,LCSC Part #,Quantity");
  expect(bom).toContain('330Ω,"R1,R2",0603,,C23138,2');
  expect(bom).toContain('green,"D1,D2",0603,,,2');
  const cpl = pnpCsv(circuit).trim().split("\n");
  expect(cpl[0]).toBe("Designator,Mid X,Mid Y,Layer,Rotation");
  expect(
    cpl
      .slice(1)
      .map((row) => row.split(",")[0])
      .sort(),
  ).toEqual(["D1", "D2", "J1", "R1", "R2"]);
  expect(cpl[1]).toMatch(/^\w+,-?\d+\.\d{3}mm,-?\d+\.\d{3}mm,Top,\d+/);
}, 60_000);

test("Gerber and drill files come in one zip; KiCad gets a project; STEP and GLB the board in 3D", async () => {
  const source = board();
  const gerber = await compiler.files(source, "gerber", "Two LEDs");
  const zip = gerber["Two-LEDs-gerber.zip"];
  expect(zip instanceof Uint8Array && zip[0] === 0x50 && zip[1] === 0x4b).toBe(true);
  const { unzipSync } = await import("fflate");
  const inside = Object.keys(unzipSync(zip as Uint8Array));
  expect(inside.some((name) => /F_Cu/i.test(name))).toBe(true);
  expect(inside.some((name) => /drill|\.drl/i.test(name))).toBe(true);

  const kicad = await compiler.files(source, "kicad", "Two LEDs");
  expect(Object.keys(kicad).sort()).toEqual([
    "Two-LEDs.kicad_pcb",
    "Two-LEDs.kicad_pro",
    "Two-LEDs.kicad_sch",
  ]);
  expect(String(kicad["Two-LEDs.kicad_pcb"])).toStartWith("(kicad_pcb");
  expect(String(kicad["Two-LEDs.kicad_sch"])).toStartWith("(kicad_sch");

  const step = await compiler.files(source, "step", "Two LEDs");
  expect(String(step["Two-LEDs.step"])).toStartWith("ISO-10303-21;");

  // KiCad's board comes back in as a board: its parts, placed, and their pins on the same nets.
  const back = await boardFromKicad({ "Two-LEDs.kicad_pcb": String(kicad["Two-LEDs.kicad_pcb"]) });
  const parts = back.source.elements.filter((e) => e.type === "chip");
  expect(parts.map((p) => p.props.name).sort()).toEqual(["D1", "D2", "J1", "R1", "R2"]);
  expect(parts.every((p) => (p.children?.[0]?.children?.length ?? 0) > 0)).toBe(true);
  const recompiled = await compiler.compile(back.source);
  expect(recompiled.issues?.filter((i) => i.type === "pcb_missing_footprint_error")).toEqual([]);
}, 180_000);

test("KiCad's command-line program is found where KiCad puts it, and its reports read as problems", () => {
  const dir = mkdtempSync(join(tmpdir(), "kicad-cli-"));
  const fake = join(dir, "kicad-cli.exe");
  writeFileSync(fake, "");
  expect(findKicadCli({ COCKPIT_KICAD_CLI: fake })).toBe(fake);
  expect(
    kicadIssues(
      {
        violations: [
          {
            type: "clearance",
            severity: "error",
            description: "Clearance violation",
            items: [{ description: "Pad 1 of R1", pos: { x: 10, y: 5 } }],
          },
        ],
        unconnected_items: [
          { type: "unconnected_items", severity: "warning", description: "Missing connection", items: [] },
        ],
      },
      "drc",
    ),
  ).toEqual([
    {
      type: "kicad_drc_clearance",
      level: "error",
      category: "drc",
      message: "KiCad DRC: Clearance violation (Pad 1 of R1)",
      at: [10, -5],
    },
    {
      type: "kicad_drc_unconnected_items",
      level: "warning",
      category: "drc",
      message: "KiCad DRC: Missing connection",
    },
  ]);
});
