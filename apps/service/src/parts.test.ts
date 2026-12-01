import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardSource } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import {
  digikeySearch,
  footprintOf,
  honestFetch,
  kicadFootprintUrl,
  mouserSearch,
  pinLabelsOf,
} from "./part-sources.ts";
import { DIGIKEY_SECRET, MOUSER_SECRET, Parts } from "./parts.ts";

let db: ServiceDatabase;
let dir: string;
let secrets: Map<string, string>;
let requests: { url: string; init?: RequestInit }[];

/** Mouser's answer for one part, and a small JPEG behind its photo. */
const MOUSER_PART = {
  MouserPartNumber: "511-LD1117S33TR",
  ManufacturerPartNumber: "LD1117S33TR",
  Manufacturer: "STMicroelectronics",
  Description: "LDO Voltage Regulators 3.3V 0.8A",
  ImagePath: "https://www.mouser.com/images/st/images/SOT-223_t.jpg",
  DataSheetUrl: "https://www.mouser.com/datasheet/ld1117.pdf",
  ProductDetailUrl: "https://www.mouser.com/ProductDetail/511-LD1117S33TR",
  AvailabilityInStock: "12 345",
  PriceBreaks: [{ Quantity: 1, Price: "0,58 €", Currency: "EUR" }],
};
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  requests.push({ url, ...(init ? { init } : {}) });
  if (url.startsWith("https://api.mouser.com/"))
    return Promise.resolve(Response.json({ Errors: [], SearchResults: { Parts: [MOUSER_PART] } }));
  if (url.endsWith(".jpg"))
    return Promise.resolve(new Response(JPEG, { headers: { "content-type": "image/jpeg" } }));
  return Promise.resolve(new Response("not here", { status: 404 }));
}

beforeEach(() => {
  db = openDatabase(":memory:");
  dir = mkdtempSync(join(tmpdir(), "parts-test-"));
  secrets = new Map();
  requests = [];
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const library = () =>
  new Parts({
    store: db.parts,
    dir,
    secrets: {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => {
        secrets.set(key, value);
      },
      delete: async (key) => {
        secrets.delete(key);
      },
    },
    fetch: fakeFetch,
    now: () => new Date("2026-12-01T10:00:00Z"),
  });

test("requests to suppliers say who asks and send nothing else", async () => {
  const seen: Headers[] = [];
  const fetcher = honestFetch(async (_url, init) => {
    seen.push(new Headers(init?.headers));
    return new Response("{}");
  });
  await fetcher("https://example.test", {
    headers: {
      "user-agent": "Mozilla/5.0 Chrome",
      cookie: "secret",
      origin: "https://easyeda.com",
      "content-type": "text/plain",
    },
  });
  const headers = seen[0];
  expect(headers?.get("user-agent")).toContain("cockpit-parts");
  expect(headers?.get("cookie")).toBeNull();
  expect(headers?.get("origin")).toBeNull();
  expect(headers?.get("content-type")).toBe("text/plain");
});

test("a footprint's pads are kept relative to the part, named after their pins", () => {
  const circuit = [
    { type: "pcb_component", pcb_component_id: "c", center: { x: 10, y: 5 } },
    { type: "source_port", source_port_id: "s1", name: "pin1", port_hints: ["GND"] },
    { type: "source_port", source_port_id: "s2", name: "pin2", port_hints: ["VOUT1", "2"] },
    { type: "pcb_port", pcb_port_id: "p1", source_port_id: "s1" },
    { type: "pcb_port", pcb_port_id: "p2", source_port_id: "s2" },
    { type: "pcb_smtpad", shape: "rect", x: 7.7, y: 5, width: 1.2, height: 2, pcb_port_id: "p1" },
    {
      type: "pcb_plated_hole",
      shape: "circle",
      x: 12.3,
      y: 5,
      outer_diameter: 1.6,
      hole_diameter: 1,
      pcb_port_id: "p2",
    },
  ];
  expect(footprintOf(circuit)).toEqual({
    type: "footprint",
    props: {},
    children: [
      {
        type: "smtpad",
        props: { shape: "rect", width: 1.2, height: 2, pcbX: -2.3, pcbY: 0, portHints: ["pin1"] },
      },
      {
        type: "platedhole",
        props: {
          shape: "circle",
          outerDiameter: 1.6,
          holeDiameter: 1,
          pcbX: 2.3,
          pcbY: 0,
          portHints: ["pin2"],
        },
      },
    ],
  });
  expect(pinLabelsOf(circuit)).toEqual({ pin1: "GND", pin2: "VOUT1" });
  expect(kicadFootprintUrl("Package_TO_SOT_SMD:SOT-223-3_TabPin2")).toBe(
    "https://gitlab.com/kicad/libraries/kicad-footprints/-/raw/master/Package_TO_SOT_SMD.pretty/SOT-223-3_TabPin2.kicad_mod",
  );
  expect(() => kicadFootprintUrl("../../etc")).toThrow("Library:Name");
});

test("Mouser and DigiKey searches read their answers; DigiKey asks for a token first", async () => {
  const hits = await mouserSearch("LD1117", "KEY", fakeFetch);
  expect(hits).toEqual([
    {
      source: "mouser",
      sourceId: "511-LD1117S33TR",
      name: "LD1117S33TR",
      description: "LDO Voltage Regulators 3.3V 0.8A",
      mpn: "LD1117S33TR",
      manufacturer: "STMicroelectronics",
      imageUrl: MOUSER_PART.ImagePath,
      datasheet: MOUSER_PART.DataSheetUrl,
      url: MOUSER_PART.ProductDetailUrl,
      price: 0.58,
      currency: "EUR",
      stock: 12345,
    },
  ]);
  const calls: string[] = [];
  const digikey = async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url}`);
    if (url.includes("oauth2")) return Response.json({ access_token: "T" });
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer T");
    return Response.json({
      Products: [
        {
          ManufacturerProductNumber: "AMS1117-3.3",
          Manufacturer: { Name: "AMS" },
          Description: { ProductDescription: "IC REG LINEAR 3.3V 1A SOT223" },
          PhotoUrl: "https://mm.digikey.com/ams1117.jpg",
          QuantityAvailable: 900,
          UnitPrice: 0.4,
          ProductVariations: [{ DigiKeyProductNumber: "1450-AMS1117-3.3CT-ND" }],
        },
      ],
    });
  };
  const found = await digikeySearch("AMS1117", "ID", "SECRET", digikey);
  expect(calls).toEqual([
    "POST https://api.digikey.com/v1/oauth2/token",
    "POST https://api.digikey.com/products/v4/search/keyword",
  ]);
  expect(found[0]).toMatchObject({
    sourceId: "1450-AMS1117-3.3CT-ND",
    mpn: "AMS1117-3.3",
    stock: 900,
    price: 0.4,
  });
});

test("a part comes into the library with its photo, once, and a board uses it by its id", async () => {
  const parts = library();
  expect(await parts.sources()).toEqual({ jlc: true, mouser: false, digikey: false });
  await expect(parts.search("LD1117", "mouser")).rejects.toThrow("Mouser's key is not set up");
  await parts.setKeys("mouser", "KEY");
  await expect(parts.setKeys("digikey", "ID")).rejects.toThrow("both");
  await parts.setKeys("digikey", "ID", "SECRET");
  expect(secrets.get(MOUSER_SECRET)).toBe("KEY");
  expect(JSON.parse(secrets.get(DIGIKEY_SECRET) ?? "{}")).toEqual({ id: "ID", secret: "SECRET" });

  const id = await parts.import("mouser", "511-LD1117S33TR");
  expect(await parts.import("mouser", "511-LD1117S33TR")).toBe(id);
  const part = parts.get(id);
  expect(part).toMatchObject({
    name: "LD1117S33TR",
    source: "mouser",
    image: true,
    datasheet: MOUSER_PART.DataSheetUrl,
    element: { type: "chip", props: { manufacturerPartNumber: "LD1117S33TR" } },
  });
  expect(readdirSync(join(dir, id))).toEqual(["photo.jpg"]);
  expect(parts.image(id)).toBe(`data:image/jpeg;base64,${Buffer.from(JPEG).toString("base64")}`);
  expect((await parts.search("ld1117 stm", "library")).map((h) => h.partId)).toEqual([id]);
  expect((await parts.search("LD1117", "mouser"))[0]?.partId).toBe(id);

  // The part is given a footprint by hand, then a model made in the CAD workspace.
  parts.save({
    partId: id,
    name: "LD1117S33TR",
    element: { type: "chip", props: { manufacturerPartNumber: "LD1117S33TR", footprint: "sot223" } },
  });
  parts.setModel(id, new Uint8Array([1, 2, 3]), "glb", "design-1");
  const board: BoardSource = {
    version: 1,
    board: {},
    elements: [{ type: "chip", props: { name: "U1", part: id, pcbX: 3 } }],
  };
  const expanded = parts.expand(board).elements[0];
  expect(expanded?.props).toMatchObject({
    name: "U1",
    pcbX: 3,
    footprint: "sot223",
    manufacturerPartNumber: "LD1117S33TR",
  });
  expect(String((expanded?.props.cadModel as { glbUrl?: string } | undefined)?.glbUrl)).toMatch(
    /^file:\/\/.*model\.glb$/,
  );
  expect(parts.get(id).model).toEqual({ format: "glb", designId: "design-1" });

  parts.delete(id);
  expect(parts.list()).toEqual([]);
  expect(() => parts.image(id)).toThrow("no longer in the library");
});
