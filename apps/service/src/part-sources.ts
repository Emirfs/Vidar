/**
 * Where parts come from (ADR 0027, phase 5): JLCPCB/LCSC through EasyEDA's component library (no key;
 * not an official API, so it may change), Mouser and DigiKey through their own APIs with the owner's keys,
 * and KiCad's footprint library on GitLab. Every request says plainly who is asking: no browser is
 * pretended and no cookie sent. What comes back is turned into the library's terms: a board element with
 * its footprint's pads and pin names, a photo, a 3D model, a datasheet.
 */
import type { BoardElement, BoardPropValue, PartHit } from "@cockpit/protocol";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** cockpit's own name on every request to a supplier. */
const USER_AGENT = "cockpit-parts/1 (personal workspace)";

/** A fetch that sends only what is needed: who asks, what it accepts, and the body's type. */
export function honestFetch(fetcher: Fetch = fetch): Fetch {
  return (url, init) => {
    const given = new Headers(init?.headers);
    const headers: Record<string, string> = {
      "user-agent": USER_AGENT,
      accept: given.get("accept") ?? "application/json",
    };
    for (const name of [
      "content-type",
      "authorization",
      "x-digikey-client-id",
      "x-digikey-locale-currency",
    ]) {
      const value = given.get(name);
      if (value) headers[name] = value;
    }
    return fetcher(url, { ...init, headers, signal: init?.signal ?? AbortSignal.timeout(30_000) });
  };
}

/** A part as a supplier gives it: what the library keeps, and where its photo and model are. */
export interface ImportedPart {
  name: string;
  description: string;
  mpn?: string;
  manufacturer?: string;
  package?: string;
  sourceId: string;
  element: BoardElement;
  imageUrl?: string;
  /** An OBJ model and how it sits on the board. */
  model?: {
    url: string;
    format: "obj" | "glb" | "stl";
    rotation?: { x: number; y: number; z: number };
    offset?: { x: number; y: number; z: number };
  };
  datasheet?: string;
  url?: string;
  price?: number;
  currency?: string;
  stock?: number;
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" && v.trim() !== "null" ? v.trim() : undefined;
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const round = (n: number) => Math.round(n * 1000) / 1000;
const https = (url: string | undefined) => (url?.startsWith("//") ? `https:${url}` : url);

/**
 * A footprint's pads, from tscircuit's Circuit JSON of one part, as the part's own `footprint` element:
 * each pad at its place relative to the part's centre, named after its pin.
 */
export function footprintOf(circuit: readonly Record<string, unknown>[]): BoardElement | undefined {
  const component = circuit.find((i) => i.type === "pcb_component");
  const cx = num(record(component?.center).x) ?? 0;
  const cy = num(record(component?.center).y) ?? 0;
  const portName = new Map<string, string>();
  for (const port of circuit.filter((i) => i.type === "pcb_port")) {
    const source = circuit.find((i) => i.type === "source_port" && i.source_port_id === port.source_port_id);
    const id = str(port.pcb_port_id);
    const name = str(source?.name);
    if (id && name) portName.set(id, name);
  }
  const hint = (pad: Record<string, unknown>): string[] => {
    const named = portName.get(str(pad.pcb_port_id) ?? "");
    const hints = Array.isArray(pad.port_hints)
      ? pad.port_hints.filter((h): h is string => typeof h === "string")
      : [];
    return named ? [named] : hints.slice(0, 1);
  };
  const children: BoardElement[] = [];
  for (const pad of circuit.filter((i) => i.type === "pcb_smtpad")) {
    const x = round((num(pad.x) ?? 0) - cx);
    const y = round((num(pad.y) ?? 0) - cy);
    if (pad.shape === "circle")
      children.push({
        type: "smtpad",
        props: {
          shape: "circle",
          radius: round(num(pad.radius) ?? 0.5),
          pcbX: x,
          pcbY: y,
          portHints: hint(pad),
        },
      });
    else
      children.push({
        type: "smtpad",
        props: {
          shape: "rect",
          width: round(num(pad.width) ?? 1),
          height: round(num(pad.height) ?? 1),
          pcbX: x,
          pcbY: y,
          portHints: hint(pad),
        },
      });
  }
  for (const hole of circuit.filter((i) => i.type === "pcb_plated_hole")) {
    const x = round((num(hole.x) ?? 0) - cx);
    const y = round((num(hole.y) ?? 0) - cy);
    const outer = num(hole.outer_diameter) ?? num(hole.rect_pad_width) ?? num(hole.outer_width) ?? 1.6;
    children.push({
      type: "platedhole",
      props: {
        shape: "circle",
        outerDiameter: round(outer),
        holeDiameter: round(num(hole.hole_diameter) ?? outer * 0.6),
        pcbX: x,
        pcbY: y,
        portHints: hint(hole),
      },
    });
  }
  return children.length > 0 ? { type: "footprint", props: {}, children } : undefined;
}

/** Pin names from the part's ports: pin1 → GND. Repeated names keep their number (VOUT1, VOUT2). */
export function pinLabelsOf(
  circuit: readonly Record<string, unknown>[],
): Record<string, BoardPropValue> | undefined {
  const labels: Record<string, BoardPropValue> = {};
  for (const port of circuit.filter((i) => i.type === "source_port")) {
    const pin = str(port.name);
    const hints = Array.isArray(port.port_hints)
      ? port.port_hints.filter((h): h is string => typeof h === "string")
      : [];
    const name = hints.find((h) => !/^(pin)?\d+$/i.test(h));
    if (pin && name) labels[pin] = name.replace(/[^A-Za-z0-9_+-]/g, "_");
  }
  return Object.keys(labels).length > 0 ? labels : undefined;
}

// --- JLCPCB / LCSC through EasyEDA ------------------------------------------------------------------

const EASYEDA_SEARCH = "https://easyeda.com/api/components/search";

/**
 * Parts in LCSC's library matching `query` (a part number, a name, a value). EasyEDA matches LCSC numbers
 * by their start, so an exact one (C6186) is put first, and looked up on its own when the search missed it.
 */
export async function jlcSearch(query: string, fetcher: Fetch): Promise<PartHit[]> {
  const hits = await jlcKeyword(query, fetcher);
  const lcsc = /^c\d+$/i.test(query.trim()) ? query.trim().toUpperCase() : undefined;
  if (!lcsc) return hits;
  const exact = hits.find((h) => h.sourceId === lcsc);
  if (exact) return [exact, ...hits.filter((h) => h !== exact)];
  const found = await jlcImport(lcsc, fetcher).catch(() => undefined);
  if (!found) return hits;
  return [
    {
      source: "jlc",
      sourceId: lcsc,
      name: found.name,
      description: found.description,
      ...(found.mpn ? { mpn: found.mpn } : {}),
      ...(found.manufacturer ? { manufacturer: found.manufacturer } : {}),
      ...(found.package ? { package: found.package } : {}),
      ...(found.url ? { url: found.url } : {}),
      ...(found.price !== undefined ? { price: found.price, currency: found.currency ?? "USD" } : {}),
      ...(found.stock !== undefined ? { stock: found.stock } : {}),
    },
    ...hits,
  ];
}

async function jlcKeyword(query: string, fetcher: Fetch): Promise<PartHit[]> {
  const response = await fetcher(EASYEDA_SEARCH, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: `type=3&doctype%5B%5D=2&returnListStyle=classifyarr&wd=${encodeURIComponent(query)}&version=6.4.7`,
  });
  if (!response.ok) throw new Error(`EasyEDA answered ${response.status}.`);
  const body = record(await response.json());
  const lists = record(record(body.result).lists);
  const items = Array.isArray(lists.lcsc) ? lists.lcsc : [];
  return items.slice(0, 30).flatMap((item): PartHit[] => {
    const it = record(item);
    const para = record(record(record(it.dataStr).head).c_para);
    const lcsc = str(para["Supplier Part"]);
    if (!lcsc) return [];
    const tags = Array.isArray(it.tags) ? it.tags.filter((t): t is string => typeof t === "string") : [];
    const mpn = str(para["Manufacturer Part"]);
    const manufacturer = str(para.Manufacturer);
    const pkg = str(para.package);
    return [
      {
        source: "jlc",
        sourceId: lcsc,
        name: str(it.title) ?? mpn ?? lcsc,
        description: [tags.join(", "), str(para["JLCPCB Part Class"])].filter(Boolean).join(" · "),
        ...(mpn ? { mpn } : {}),
        ...(manufacturer ? { manufacturer } : {}),
        ...(pkg ? { package: pkg } : {}),
        imageUrl: `https://image.lceda.cn/szlcsc/${lcsc}.jpg`,
        url: `https://jlcpcb.com/partdetail/${lcsc}`,
      },
    ];
  });
}

// biome-ignore lint/suspicious/noExplicitAny: easyeda is loaded by name, untyped like tscircuit (see board-worker.ts).
type Loose = any;
const load = async (name: string): Promise<Loose> => import(name);

/** One LCSC part with its footprint, pin names, photo and 3D model, from EasyEDA. */
export async function jlcImport(lcsc: string, fetcher: Fetch): Promise<ImportedPart> {
  const easyeda = await load("easyeda");
  const raw = record(
    await easyeda.fetchEasyEDAComponent(lcsc, { fetch: fetcher, includeModelMetadata: true }),
  );
  const circuit = easyeda.convertEasyEdaJsonToCircuitJson(easyeda.EasyEdaJsonSchema.parse(raw)) as Record<
    string,
    unknown
  >[];
  const para = record(record(record(raw.dataStr).head).c_para);
  const lcscInfo = record(raw.lcsc);
  const szlcsc = record(raw.szlcsc);
  const mpn = str(para["Manufacturer Part"]) ?? str(raw.title);
  const manufacturer = str(para.Manufacturer);
  const pkg = str(para.package);
  const footprint = footprintOf(circuit);
  const pinLabels = pinLabelsOf(circuit);
  const cad = circuit.find((i) => i.type === "cad_component");
  const objUrl = str(cad?.model_obj_url);
  const rotation = record(cad?.rotation);
  const offset = record(cad?.model_origin_position);
  const vec = (v: Record<string, unknown>) => ({ x: num(v.x) ?? 0, y: num(v.y) ?? 0, z: num(v.z) ?? 0 });
  const tags = Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string") : [];
  const price = num(lcscInfo.price);
  const stock = num(lcscInfo.stock);
  return {
    name: mpn ?? lcsc,
    description: [tags.join(", "), pkg].filter(Boolean).join(" · "),
    ...(mpn ? { mpn } : {}),
    ...(manufacturer ? { manufacturer } : {}),
    ...(pkg ? { package: pkg } : {}),
    sourceId: lcsc,
    element: {
      type: "chip",
      props: {
        ...(mpn ? { manufacturerPartNumber: mpn } : {}),
        ...(pinLabels ? { pinLabels } : {}),
        supplierPartNumbers: { jlcpcb: [lcsc] },
      },
      ...(footprint ? { children: [footprint] } : {}),
    },
    ...(str(szlcsc.image) ? { imageUrl: https(str(szlcsc.image)) } : {}),
    ...(objUrl
      ? { model: { url: objUrl, format: "obj" as const, rotation: vec(rotation), offset: vec(offset) } }
      : {}),
    ...(str(lcscInfo.url) ? { url: str(lcscInfo.url) } : {}),
    ...(price !== undefined ? { price, currency: "USD" } : {}),
    ...(stock !== undefined ? { stock: Math.round(stock) } : {}),
  };
}

// --- Mouser -------------------------------------------------------------------------------------------

const MOUSER_SEARCH = "https://api.mouser.com/api/v1/search/keyword";

const mouserPart = (part: Record<string, unknown>): PartHit | undefined => {
  const sourceId = str(part.MouserPartNumber);
  if (!sourceId || sourceId === "N/A") return undefined;
  const mpn = str(part.ManufacturerPartNumber);
  const manufacturer = str(part.Manufacturer);
  const breaks = Array.isArray(part.PriceBreaks) ? part.PriceBreaks.map(record) : [];
  const first = breaks[0];
  const price = first
    ? Number(
        String(first.Price ?? "")
          .replace(/[^0-9.,]/g, "")
          .replace(",", "."),
      )
    : Number.NaN;
  const stock = Number(String(part.AvailabilityInStock ?? part.Availability ?? "").replace(/[^0-9]/g, ""));
  return {
    source: "mouser",
    sourceId,
    name: mpn ?? sourceId,
    description: str(part.Description) ?? "",
    ...(mpn ? { mpn } : {}),
    ...(manufacturer ? { manufacturer } : {}),
    ...(str(part.ImagePath) ? { imageUrl: str(part.ImagePath) } : {}),
    ...(str(part.DataSheetUrl) ? { datasheet: str(part.DataSheetUrl) } : {}),
    ...(str(part.ProductDetailUrl) ? { url: str(part.ProductDetailUrl) } : {}),
    ...(Number.isFinite(price) && price > 0 ? { price, currency: str(first?.Currency) ?? "USD" } : {}),
    ...(Number.isFinite(stock) && String(part.AvailabilityInStock ?? part.Availability ?? "") !== ""
      ? { stock }
      : {}),
  };
};

export async function mouserSearch(query: string, key: string, fetcher: Fetch): Promise<PartHit[]> {
  const response = await fetcher(`${MOUSER_SEARCH}?apiKey=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ SearchByKeywordRequest: { keyword: query, records: 25, startingRecord: 0 } }),
  });
  if (!response.ok) throw new Error(`Mouser answered ${response.status}; check the key.`);
  const body = record(await response.json());
  const errors = Array.isArray(body.Errors) ? body.Errors.map(record) : [];
  if (errors.length > 0) throw new Error(`Mouser: ${str(errors[0]?.Message) ?? "the search failed"}.`);
  const parts = Array.isArray(record(body.SearchResults).Parts)
    ? (record(body.SearchResults).Parts as unknown[])
    : [];
  return parts.map(record).flatMap((p) => mouserPart(p) ?? []);
}

/** A Mouser part: what it is, its photo and datasheet. Mouser has no footprint; it gets one later. */
export async function mouserImport(partNumber: string, key: string, fetcher: Fetch): Promise<ImportedPart> {
  const hit = (await mouserSearch(partNumber, key, fetcher)).find((h) => h.sourceId === partNumber);
  if (!hit) throw new Error(`Mouser has no part ${partNumber}.`);
  return fromHit(hit);
}

// --- DigiKey ------------------------------------------------------------------------------------------

const DIGIKEY_TOKEN = "https://api.digikey.com/v1/oauth2/token";
const DIGIKEY_SEARCH = "https://api.digikey.com/products/v4/search/keyword";

async function digikeyToken(id: string, secret: string, fetcher: Fetch): Promise<string> {
  const response = await fetcher(DIGIKEY_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `client_id=${encodeURIComponent(id)}&client_secret=${encodeURIComponent(secret)}&grant_type=client_credentials`,
  });
  if (!response.ok) throw new Error(`DigiKey refused the key (${response.status}).`);
  const token = str(record(await response.json()).access_token);
  if (!token) throw new Error("DigiKey gave no token.");
  return token;
}

export async function digikeySearch(
  query: string,
  id: string,
  secret: string,
  fetcher: Fetch,
): Promise<PartHit[]> {
  const token = await digikeyToken(id, secret, fetcher);
  const response = await fetcher(DIGIKEY_SEARCH, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "x-digikey-client-id": id,
      "x-digikey-locale-currency": "USD",
    },
    body: JSON.stringify({ Keywords: query, Limit: 25, Offset: 0 }),
  });
  if (!response.ok) throw new Error(`DigiKey answered ${response.status}.`);
  const products = record(await response.json()).Products;
  return (Array.isArray(products) ? products.map(record) : []).flatMap((p): PartHit[] => {
    const variations = Array.isArray(p.ProductVariations) ? p.ProductVariations.map(record) : [];
    const sourceId = str(variations[0]?.DigiKeyProductNumber) ?? str(p.ManufacturerProductNumber);
    if (!sourceId) return [];
    const mpn = str(p.ManufacturerProductNumber);
    const manufacturer = str(record(p.Manufacturer).Name);
    const price = num(p.UnitPrice);
    const stock = num(p.QuantityAvailable);
    return [
      {
        source: "digikey",
        sourceId,
        name: mpn ?? sourceId,
        description: str(record(p.Description).ProductDescription) ?? "",
        ...(mpn ? { mpn } : {}),
        ...(manufacturer ? { manufacturer } : {}),
        ...(str(p.PhotoUrl) ? { imageUrl: str(p.PhotoUrl) } : {}),
        ...(str(p.DatasheetUrl) ? { datasheet: str(p.DatasheetUrl) } : {}),
        ...(str(p.ProductUrl) ? { url: str(p.ProductUrl) } : {}),
        ...(price !== undefined ? { price, currency: "USD" } : {}),
        ...(stock !== undefined ? { stock } : {}),
      },
    ];
  });
}

export async function digikeyImport(
  partNumber: string,
  id: string,
  secret: string,
  fetcher: Fetch,
): Promise<ImportedPart> {
  const hits = await digikeySearch(partNumber, id, secret, fetcher);
  const hit = hits.find((h) => h.sourceId === partNumber || h.mpn === partNumber) ?? hits[0];
  if (!hit) throw new Error(`DigiKey has no part ${partNumber}.`);
  return fromHit(hit);
}

/** A search hit as a library part with no footprint yet (Mouser and DigiKey give none). */
function fromHit(hit: PartHit): ImportedPart {
  return {
    name: hit.name,
    description: hit.description,
    ...(hit.mpn ? { mpn: hit.mpn } : {}),
    ...(hit.manufacturer ? { manufacturer: hit.manufacturer } : {}),
    sourceId: hit.sourceId,
    element: { type: "chip", props: { ...(hit.mpn ? { manufacturerPartNumber: hit.mpn } : {}) } },
    ...(hit.imageUrl ? { imageUrl: hit.imageUrl } : {}),
    ...(hit.datasheet ? { datasheet: hit.datasheet } : {}),
    ...(hit.url ? { url: hit.url } : {}),
    ...(hit.price !== undefined ? { price: hit.price } : {}),
    ...(hit.currency ? { currency: hit.currency } : {}),
    ...(hit.stock !== undefined ? { stock: hit.stock } : {}),
  };
}

// --- KiCad's footprint library ----------------------------------------------------------------------

/** `Package_TO_SOT_SMD:SOT-223-3_TabPin2` → the file in KiCad's footprint library on GitLab. */
export function kicadFootprintUrl(ref: string): string {
  const match = /^([A-Za-z0-9_.+-]+):([A-Za-z0-9_.+,()-]+)$/.exec(ref.trim());
  if (!match?.[1] || !match[2])
    throw new Error(
      'A KiCad footprint is written "Library:Name", e.g. "Package_TO_SOT_SMD:SOT-223-3_TabPin2".',
    );
  return `https://gitlab.com/kicad/libraries/kicad-footprints/-/raw/master/${encodeURIComponent(match[1])}.pretty/${encodeURIComponent(match[2])}.kicad_mod`;
}

/** A footprint from KiCad's library as a part: its pads, named after their pin numbers. */
export async function kicadImport(ref: string, fetcher: Fetch): Promise<ImportedPart> {
  const response = await fetcher(kicadFootprintUrl(ref), { headers: { accept: "text/plain" } });
  if (!response.ok) throw new Error(`KiCad's library has no footprint ${ref} (${response.status}).`);
  const converter = await load("kicad-component-converter");
  const circuit = (await converter.parseKicadModToCircuitJson(await response.text())) as Record<
    string,
    unknown
  >[];
  const footprint = footprintOf(circuit);
  if (!footprint) throw new Error(`The footprint ${ref} has no pads.`);
  const name = ref.split(":")[1] ?? ref;
  return {
    name,
    description: `KiCad footprint ${ref}`,
    package: name,
    sourceId: ref,
    element: { type: "chip", props: {}, children: [footprint] },
    url: `https://gitlab.com/kicad/libraries/kicad-footprints/-/blob/master/${ref.replace(":", ".pretty/")}.kicad_mod`,
  };
}
