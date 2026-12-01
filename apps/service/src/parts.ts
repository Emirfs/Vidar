/**
 * The parts library (ADR 0027, phase 5): parts kept on this computer with their footprint, pin names,
 * photo, 3D model and datasheet, brought in from a supplier or made by hand. A board uses one by its id
 * (`props.part`); `expand` fills its element in when the board is compiled, so a footprint or model added
 * later reaches every board that uses the part. Photos and models are files under `<data>/pcb/parts/<id>`.
 */
import type { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  BoardElement,
  BoardPropValue,
  BoardSource,
  LibraryPart,
  PartHit,
  PartSearchSource,
  PartSources,
} from "@cockpit/protocol";
import {
  digikeyImport,
  digikeySearch,
  type Fetch,
  honestFetch,
  type ImportedPart,
  jlcImport,
  jlcSearch,
  kicadImport,
  mouserImport,
  mouserSearch,
} from "./part-sources.ts";
import { RequestError } from "./runs.ts";

export const PARTS_MIGRATION = `CREATE TABLE parts (
  id TEXT PRIMARY KEY,
  part TEXT NOT NULL,
  source TEXT NOT NULL,
  source_id TEXT,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX parts_by_source ON parts(source, source_id);`;

/** The credential store entries of the suppliers' keys. */
export const MOUSER_SECRET = "parts:mouser";
export const DIGIKEY_SECRET = "parts:digikey";

/** A photo or a model larger than this is not kept. */
const FILE_LIMIT = 25 * 1024 * 1024;

export interface PartStore {
  all(): LibraryPart[];
  get(id: string): LibraryPart | undefined;
  bySource(source: string, sourceId: string): LibraryPart | undefined;
  put(part: LibraryPart): void;
  remove(id: string): void;
}

export function partStore(db: Database): PartStore {
  const all = db.query<{ part: string }, []>("SELECT part FROM parts ORDER BY updated_at DESC, id");
  const get = db.query<{ part: string }, [string]>("SELECT part FROM parts WHERE id = ?");
  const bySource = db.query<{ part: string }, [string, string]>(
    "SELECT part FROM parts WHERE source = ? AND source_id = ?",
  );
  const put = db.query(
    `INSERT INTO parts (id, part, source, source_id, updated_at) VALUES ($id, $part, $source, $sourceId, $at)
     ON CONFLICT(id) DO UPDATE SET part = excluded.part, source = excluded.source, source_id = excluded.source_id, updated_at = excluded.updated_at`,
  );
  const remove = db.query("DELETE FROM parts WHERE id = ?");
  const parse = (row: { part: string } | null) => (row ? (JSON.parse(row.part) as LibraryPart) : undefined);
  return {
    all: () => all.all().map((row) => JSON.parse(row.part) as LibraryPart),
    get: (id) => parse(get.get(id)),
    bySource: (source, sourceId) => parse(bySource.get(source, sourceId)),
    put: (p) =>
      put.run({
        $id: p.id,
        $part: JSON.stringify(p),
        $source: p.source,
        $sourceId: p.sourceId ?? null,
        $at: p.updatedAt,
      }),
    remove: (id) => remove.run(id),
  };
}

interface Secrets {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

export class Parts {
  readonly #store: PartStore;
  readonly #dir: string;
  readonly #secrets: Secrets;
  readonly #fetch: Fetch;
  readonly #now: () => Date;

  constructor(options: { store: PartStore; dir: string; secrets: Secrets; fetch?: Fetch; now?: () => Date }) {
    this.#store = options.store;
    this.#dir = options.dir;
    this.#secrets = options.secrets;
    this.#fetch = honestFetch(options.fetch);
    this.#now = options.now ?? (() => new Date());
  }

  list(): LibraryPart[] {
    return this.#store.all();
  }

  get(id: string): LibraryPart {
    const part = this.#store.get(id);
    if (!part) throw new RequestError("This part is no longer in the library.");
    return part;
  }

  #folder(id: string): string {
    if (!/^[A-Za-z0-9-]+$/.test(id)) throw new RequestError("Not a part id.");
    return join(this.#dir, id);
  }

  async sources(): Promise<PartSources> {
    return {
      jlc: true,
      mouser: (await this.#secrets.get(MOUSER_SECRET)) !== null,
      digikey: (await this.#secrets.get(DIGIKEY_SECRET)) !== null,
    };
  }

  async setKeys(source: "mouser" | "digikey", key?: string, secret?: string): Promise<void> {
    if (source === "mouser") {
      if (key) await this.#secrets.set(MOUSER_SECRET, key);
      else await this.#secrets.delete(MOUSER_SECRET);
      return;
    }
    if (key && secret) await this.#secrets.set(DIGIKEY_SECRET, JSON.stringify({ id: key, secret }));
    else if (!key && !secret) await this.#secrets.delete(DIGIKEY_SECRET);
    else throw new RequestError("DigiKey needs both its client id and its client secret.");
  }

  async #digikey(): Promise<{ id: string; secret: string }> {
    const stored = await this.#secrets.get(DIGIKEY_SECRET);
    if (!stored)
      throw new RequestError("DigiKey's key is not set up: add its client id and secret on the Parts page.");
    return JSON.parse(stored) as { id: string; secret: string };
  }

  async #mouser(): Promise<string> {
    const key = await this.#secrets.get(MOUSER_SECRET);
    if (!key) throw new RequestError("Mouser's key is not set up: add it on the Parts page.");
    return key;
  }

  /** Parts matching `query` in `source`; supplier hits already in the library say so. */
  async search(query: string, source: PartSearchSource): Promise<PartHit[]> {
    if (source === "library") {
      const words = query.toLocaleLowerCase("tr").split(/\s+/).filter(Boolean);
      return this.#store
        .all()
        .filter((p) => {
          const text = [p.name, p.description, p.mpn, p.manufacturer, p.package, p.sourceId]
            .join(" ")
            .toLocaleLowerCase("tr");
          return words.every((w) => text.includes(w));
        })
        .map((p) => ({
          source: "library" as const,
          sourceId: p.id,
          name: p.name,
          description: p.description,
          ...(p.mpn ? { mpn: p.mpn } : {}),
          ...(p.manufacturer ? { manufacturer: p.manufacturer } : {}),
          ...(p.package ? { package: p.package } : {}),
          partId: p.id,
        }));
    }
    const hits = await this.#wrap(async () => {
      if (source === "jlc") return jlcSearch(query, this.#fetch);
      if (source === "mouser") return mouserSearch(query, await this.#mouser(), this.#fetch);
      const { id, secret } = await this.#digikey();
      return digikeySearch(query, id, secret, this.#fetch);
    });
    return hits.map((hit) => {
      const kept = this.#store.bySource(hit.source, hit.sourceId);
      return kept ? { ...hit, partId: kept.id } : hit;
    });
  }

  async #wrap<T>(job: () => Promise<T>): Promise<T> {
    try {
      return await job();
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
  }

  /** Brings a supplier's part in, with its photo and model; the one already here when it came before. */
  async import(source: "jlc" | "mouser" | "digikey" | "kicad", sourceId: string): Promise<string> {
    const kept = this.#store.bySource(source, sourceId);
    if (kept) return kept.id;
    const found: ImportedPart = await this.#wrap(async () => {
      if (source === "jlc") return jlcImport(sourceId, this.#fetch);
      if (source === "kicad") return kicadImport(sourceId, this.#fetch);
      if (source === "mouser") return mouserImport(sourceId, await this.#mouser(), this.#fetch);
      const { id, secret } = await this.#digikey();
      return digikeyImport(sourceId, id, secret, this.#fetch);
    });
    const id = crypto.randomUUID();
    const folder = this.#folder(id);
    mkdirSync(folder, { recursive: true });
    const image = found.imageUrl
      ? await this.#download(found.imageUrl, folder, "photo").catch(() => undefined)
      : undefined;
    let model: LibraryPart["model"];
    let element = found.element;
    if (found.model) {
      const file = await this.#download(found.model.url, folder, "model", found.model.format).catch(
        () => undefined,
      );
      if (file) {
        model = { format: found.model.format };
        element = {
          ...element,
          props: {
            ...element.props,
            // Where the supplier's model sits on the part; its file is filled in when the board compiles.
            cadModelPlacement: {
              ...(found.model.rotation ? { rotationOffset: found.model.rotation } : {}),
              ...(found.model.offset ? { positionOffset: found.model.offset } : {}),
            },
          },
        };
      }
    }
    const at = this.#now().toISOString();
    this.#store.put({
      id,
      name: found.name.slice(0, 200),
      description: found.description.slice(0, 4_000),
      ...(found.mpn ? { mpn: found.mpn } : {}),
      ...(found.manufacturer ? { manufacturer: found.manufacturer } : {}),
      ...(found.package ? { package: found.package } : {}),
      source,
      sourceId,
      element,
      image: image !== undefined,
      ...(model ? { model } : {}),
      ...(found.datasheet ? { datasheet: found.datasheet } : {}),
      ...(found.url ? { url: found.url } : {}),
      ...(found.price !== undefined ? { price: found.price } : {}),
      ...(found.currency ? { currency: found.currency } : {}),
      ...(found.stock !== undefined ? { stock: found.stock } : {}),
      createdAt: at,
      updatedAt: at,
    });
    return id;
  }

  /** Downloads a photo or model into the part's folder: `photo.jpg`, `model.obj`. */
  async #download(url: string, folder: string, name: "photo" | "model", format?: string): Promise<string> {
    if (!/^https:\/\//.test(url)) throw new Error("Only https downloads are kept.");
    const response = await this.#fetch(url, { headers: { accept: name === "photo" ? "image/*" : "*/*" } });
    if (!response.ok) throw new Error(`${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > FILE_LIMIT) throw new Error("Empty or too large.");
    const type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
    const extension = name === "photo" ? (IMAGE_TYPES[type] ?? "jpg") : (format ?? "obj");
    const file = join(folder, `${name}.${extension}`);
    writeFileSync(file, bytes);
    return file;
  }

  /** Adds a part by hand, or changes one. */
  save(input: {
    partId?: string;
    name: string;
    description?: string;
    mpn?: string;
    manufacturer?: string;
    datasheet?: string;
    element: BoardElement;
  }): string {
    const at = this.#now().toISOString();
    const before = input.partId ? this.get(input.partId) : undefined;
    const id = before?.id ?? crypto.randomUUID();
    this.#store.put({
      ...(before ?? { id, source: "manual" as const, image: false, createdAt: at }),
      id,
      name: input.name.trim(),
      description: input.description?.trim() ?? before?.description ?? "",
      ...(input.mpn ? { mpn: input.mpn } : before?.mpn ? { mpn: before.mpn } : {}),
      ...(input.manufacturer
        ? { manufacturer: input.manufacturer }
        : before?.manufacturer
          ? { manufacturer: before.manufacturer }
          : {}),
      ...(input.datasheet
        ? { datasheet: input.datasheet }
        : before?.datasheet
          ? { datasheet: before.datasheet }
          : {}),
      element: input.element,
      updatedAt: at,
    });
    return id;
  }

  delete(id: string): void {
    this.get(id);
    this.#store.remove(id);
    rmSync(this.#folder(id), { recursive: true, force: true });
  }

  /** The part's photo as a data URL. */
  image(id: string): string {
    const part = this.get(id);
    if (!part.image) throw new RequestError("This part has no photo.");
    for (const [type, extension] of Object.entries(IMAGE_TYPES)) {
      try {
        const bytes = readFileSync(join(this.#folder(id), `photo.${extension}`));
        return `data:${type};base64,${bytes.toString("base64")}`;
      } catch {
        // Not this type; the next one.
      }
    }
    throw new RequestError("The part's photo is missing on this computer.");
  }

  /** Keeps a model file (from the CAD workspace) as the part's 3D model. */
  setModel(id: string, bytes: Uint8Array, format: "glb" | "obj" | "stl", designId?: string): void {
    const part = this.get(id);
    const folder = this.#folder(id);
    mkdirSync(folder, { recursive: true });
    for (const old of ["glb", "obj", "stl"]) rmSync(join(folder, `model.${old}`), { force: true });
    writeFileSync(join(folder, `model.${format}`), bytes);
    this.#store.put({
      ...part,
      model: { format, ...(designId ? { designId } : {}) },
      updatedAt: this.#now().toISOString(),
    });
  }

  /**
   * A board source with its library parts filled in: each element with `props.part` gets the part's kind,
   * props (its own win), footprint and 3D model file. An unknown part is left as it is.
   */
  expand(source: BoardSource): BoardSource {
    if (!source.elements.some((e) => typeof e.props.part === "string")) return source;
    return {
      ...source,
      elements: source.elements.map((element): BoardElement => {
        const id = element.props.part;
        if (typeof id !== "string") return element;
        const part = this.#store.get(id);
        if (!part) return element;
        const { part: _ref, ...own } = element.props;
        const { cadModelPlacement, ...library } = part.element.props;
        const placement = (
          typeof cadModelPlacement === "object" && cadModelPlacement !== null ? cadModelPlacement : {}
        ) as Record<string, unknown>;
        const model: Record<string, BoardPropValue> = part.model
          ? {
              cadModel: {
                [`${part.model.format}Url`]: pathToFileURL(
                  join(this.#folder(id), `model.${part.model.format}`),
                ).href,
                ...(placement as Record<string, BoardPropValue>),
              },
            }
          : {};
        const children = element.children ?? part.element.children;
        return {
          type:
            part.element.type === element.type || element.type === "chip" ? part.element.type : element.type,
          props: { ...library, ...model, ...own },
          ...(children ? { children } : {}),
        };
      }),
    };
  }
}
