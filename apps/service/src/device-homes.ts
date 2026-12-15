/**
 * Device homes (ADR 0035): every ESP device has a folder of its own under a root (`Documents/Vidar/Devices`
 * by default) that holds what Vidar and the device's bot know and did on it. The service writes who the board
 * is (`README.md`), every board event (`events/<day>.jsonl`), every key labeling run once
 * (`labels/labels.jsonl`), a journal of every wake and tool call (`journal/<day>.md`) and a report and sheet per protocol card (`protocols/`); the bot keeps its working
 * memory (`MEMORY.md`) and notebook (`NOTES.md`) and writes reports. The files are the memory: a bot whose
 * chat was summarised or cleared still finds where it stopped. Each home carries `.vidar/device.json` with
 * the device's id, so a home is found by id whatever its folder is called; nothing about homes is in SQLite.
 */
import {
  appendFileSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  ChatMessage,
  DeviceEvent,
  DeviceInfo,
  DeviceWorklog,
  FindingEvidence,
  HomeDoc,
  HomeEvent,
  HomeFile,
  HomeFileContent,
  HomeReport,
  JournalEntry,
  JournalStep,
  ProtocolCard,
  ProtocolCommand,
  ProtocolView,
  ProtocolViewEvidence,
} from "@vidar/protocol";
import { RequestError } from "./runs.ts";
import { type Cell, type Sheet, writeXlsx } from "./xlsx.ts";

/** The longest `MEMORY.md` that goes into the prompt whole. */
export const MEMORY_CHARS = 12_000;
/** What `read` returns of a text file: its end past this. */
const READ_CHARS = 200_000;
/** The largest picture `read` sends. */
const IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
const TEXT_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".log",
  ".json",
  ".jsonl",
  ".csv",
  ".c",
  ".h",
  ".cpp",
  ".py",
  ".ts",
  ".js",
  ".yaml",
  ".yml",
  ".ini",
  ".toml",
  "",
]);
/** Folders every home has. */
export const HOME_FOLDERS = [
  "journal",
  "events",
  "labels",
  "protocols",
  "reports",
  "camera",
  "serial",
  "firmware",
];
/** What one journal line keeps of a tool call's input, and of an answer. */
const INPUT_CHARS = 200;
const ANSWER_CHARS = 4000;
/** How much of the journal a briefing brings, and how many events. */
const JOURNAL_TAIL_CHARS = 6000;
const EVENTS_SHOWN = 15;
/** What the work done view reads at most (ADR 0035): a day's journal, a note, a report, an events file's end. */
export const WORKLOG_CAPS = {
  journal: 1024 * 1024,
  note: 256 * 1024,
  report: 256 * 1024,
  events: 1024 * 1024,
  eventDays: 3,
  eventCount: 200,
  /** A protocol card file larger than this is not one. */
  card: 4 * 1024 * 1024,
};
/** The notes the work done view shows, in this order, when they exist. */
export const NOTE_FILES = ["NOTES.md", "MEMORY.md", "README.md", "COMMISSIONING.md"] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface HomeDevice {
  id: string;
  label: string;
  aliases: string[];
  info?: DeviceInfo | undefined;
}

/** What each board kind is, in the words the home and the bot's briefing use. */
export const BOARD_NAMES: Record<string, string> = {
  lg: "Wired bus adapter",
  mhi: "VRF bus adapter A",
  toshiba: "VRF bus adapter B",
  rf: "RF board",
  arm: "arm and camera",
};

/** A folder name from a label: `Office box (RF)` → `office-box-rf`, `Işık` → `isik`. */
export function slugOf(text: string): string {
  return text
    .replace(/[ıİ]/g, "i")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

const pad = (n: number) => String(n).padStart(2, "0");
/** One labeling run, the same however often the box sends it: its number, boot and time since boot. */
const labelKey = (run: Record<string, unknown>) =>
  `${String(run.n)}/${String(run.boot)}/${String(run.up_ms)}`;
const dayOf = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
const timeOf = (at: Date) => `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
const oneLine = (text: string, chars: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > chars ? `${line.slice(0, chars - 1)}…` : line;
};

/** Hex frames (`AA 55 2C`, `aa552c`, `0xAA,0x55`) split into bytes; undefined when the text is not one. */
export function bytesOf(frame: string): string[] | undefined {
  const text = frame.trim().replace(/0x/gi, "");
  if (!/^[0-9a-f\s,:-]+$/i.test(text)) return undefined;
  const parts = text.split(/[\s,:-]+/).filter(Boolean);
  const bytes =
    parts.length === 1 && parts[0] && parts[0].length % 2 === 0
      ? (parts[0].match(/../g) ?? [])
      : parts.every((part) => part.length <= 2)
        ? parts.map((part) => part.padStart(2, "0"))
        : undefined;
  return bytes && bytes.length > 0 ? bytes.map((b) => b.toUpperCase()) : undefined;
}

export class DeviceHomes {
  readonly root: string;
  readonly #now: () => Date;
  /** Device id → its home, found by `.vidar/device.json`; filled from the root on first use. */
  #homes: Map<string, string> | undefined;
  /** The last README written per device, so an unchanged one is not written again. */
  readonly #readmes = new Map<string, string>();
  /** The last wake's text per device, so the prompt the wake sends is not journaled twice. */
  readonly #lastWake = new Map<string, string>();
  /** The labeling runs already in each home's `labels/labels.jsonl`, read once. */
  readonly #labels = new Map<string, Set<string>>();

  constructor(options: { root: string; now?: () => Date }) {
    this.root = options.root;
    this.#now = options.now ?? (() => new Date());
  }

  #index(): Map<string, string> {
    if (this.#homes) return this.#homes;
    const homes = new Map<string, string>();
    if (existsSync(this.root))
      for (const entry of readdirSync(this.root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const folder = join(this.root, entry.name);
        try {
          const { id } = JSON.parse(readFileSync(join(folder, ".vidar", "device.json"), "utf8")) as {
            id?: unknown;
          };
          if (typeof id === "string" && !homes.has(id)) homes.set(id, folder);
        } catch {
          // Not a device home.
        }
      }
    this.#homes = homes;
    return homes;
  }

  /** The device's home when it has one already. */
  pathOf(deviceId: string): string | undefined {
    const folder = this.#index().get(deviceId);
    return folder && existsSync(folder) ? folder : undefined;
  }

  #require(deviceId: string): string {
    const folder = this.pathOf(deviceId);
    if (!folder) throw new RequestError("This device has no home folder yet.");
    return folder;
  }

  /** The device's home, made now (named after its label) when it has none; its README is brought up to date. */
  ensure(device: HomeDevice): string {
    let folder = this.pathOf(device.id);
    if (!folder) {
      const base = slugOf(device.label) || slugOf(device.id) || "device";
      const tail = slugOf(device.id).slice(-8);
      const taken = (name: string) => existsSync(join(this.root, name));
      let name = taken(base) ? `${base}-${tail}` : base;
      for (let n = 2; taken(name); n++) name = `${base}-${tail}-${n}`;
      folder = join(this.root, name);
      mkdirSync(join(folder, ".vidar"), { recursive: true });
      writeFileSync(
        join(folder, ".vidar", "device.json"),
        `${JSON.stringify({ id: device.id, createdAt: this.#now().toISOString() }, null, 2)}\n`,
      );
      this.#index().set(device.id, folder);
    }
    for (const sub of HOME_FOLDERS) mkdirSync(join(folder, sub), { recursive: true });
    const memory = join(folder, "MEMORY.md");
    if (!existsSync(memory)) writeFileSync(memory, memoryTemplate(device.label));
    this.describe(device);
    return folder;
  }

  /** Rewrites `README.md` when what it says about the board changed. */
  describe(device: HomeDevice): void {
    const folder = this.pathOf(device.id);
    if (!folder) return;
    const text = readmeOf(device);
    if (this.#readmes.get(device.id) === text) return;
    this.#readmes.set(device.id, text);
    const file = join(folder, "README.md");
    try {
      if (existsSync(file) && readFileSync(file, "utf8") === text) return;
    } catch {
      // Written below.
    }
    writeFileSync(file, text);
  }

  /** Copies an old folder's contents into the home, keeping what the home already has (a bot from before). */
  adopt(deviceId: string, oldFolder: string): void {
    const folder = this.pathOf(deviceId);
    if (!folder || !existsSync(oldFolder) || resolve(oldFolder) === resolve(folder)) return;
    cpSync(oldFolder, folder, { recursive: true, force: false, errorOnExist: false });
  }

  // What the service writes.

  /** Appends a board event to today's `events/<day>.jsonl`. */
  event(deviceId: string, event: DeviceEvent): void {
    const folder = this.pathOf(deviceId);
    if (!folder) return;
    const line = JSON.stringify({ at: event.at, name: event.name, ...event.data });
    appendFileSync(join(folder, "events", `${dayOf(new Date(event.at))}.jsonl`), `${line}\n`);
  }

  /**
   * Appends a finished key labeling run (a `label` event, ESP 0.8.0) to `labels/labels.jsonl`, once: a box
   * sends its offline backlog later, and may send a run again when the cloud drops before its ack.
   */
  label(deviceId: string, event: DeviceEvent): void {
    const folder = this.pathOf(deviceId);
    if (!folder || event.name !== "label") return;
    const file = join(folder, "labels", "labels.jsonl");
    let seen = this.#labels.get(deviceId);
    if (!seen) {
      seen = new Set();
      try {
        for (const line of readFileSync(file, "utf8").split("\n")) {
          if (!line.trim()) continue;
          try {
            seen.add(labelKey(JSON.parse(line) as Record<string, unknown>));
          } catch {
            // A torn line: skipped.
          }
        }
      } catch {
        // No labels yet.
      }
      this.#labels.set(deviceId, seen);
    }
    const { fw: _fw, uptime_ms: _uptime, backlog: _backlog, ...run } = event.data;
    const key = labelKey(run);
    if (seen.has(key)) return;
    seen.add(key);
    mkdirSync(join(folder, "labels"), { recursive: true });
    appendFileSync(file, `${JSON.stringify({ at: event.at, ...run })}\n`);
  }

  /** Appends one message of the device's chat to today's journal: wakes, the owner's words, tool calls, answers. */
  journal(deviceId: string, message: ChatMessage): void {
    const folder = this.pathOf(deviceId);
    if (!folder) return;
    const text = journalText(message, this.#lastWake.get(deviceId));
    if (message.event?.kind === "wake") this.#lastWake.set(deviceId, message.event.text.trim());
    if (!text) return;
    const at = new Date(message.at);
    const file = join(folder, "journal", `${dayOf(at)}.md`);
    const head = existsSync(file) ? "" : `# Journal, ${dayOf(at)}\n`;
    appendFileSync(file, head + text.replaceAll("{time}", timeOf(at)));
  }

  /** A day's journal (`YYYY-MM-DD`) and when it was last written; undefined without a home or an entry. */
  journalOf(deviceId: string, day: string): { text: string; at: Date } | undefined {
    const folder = this.pathOf(deviceId);
    if (!folder) return undefined;
    const file = join(folder, "journal", `${day}.md`);
    if (!existsSync(file)) return undefined;
    const text = readFileSync(file, "utf8").trim();
    return text ? { text, at: statSync(file).mtime } : undefined;
  }

  // What the bot keeps.

  memory(deviceId: string): string | undefined {
    const folder = this.pathOf(deviceId);
    if (!folder) return undefined;
    try {
      return readFileSync(join(folder, "MEMORY.md"), "utf8");
    } catch {
      return undefined;
    }
  }

  notes(deviceId: string): string | undefined {
    const folder = this.pathOf(deviceId);
    if (!folder) return undefined;
    try {
      return readFileSync(join(folder, "NOTES.md"), "utf8");
    } catch {
      return undefined;
    }
  }

  writeNotes(deviceId: string, text: string): void {
    writeFileSync(join(this.#require(deviceId), "NOTES.md"), text);
  }

  /** Writes a report and a sheet for each card and the index sheet of them all; drops a card's old files. */
  writeProtocols(deviceId: string, label: string, cards: ProtocolCard[]): void {
    const folder = join(this.#require(deviceId), "protocols");
    mkdirSync(folder, { recursive: true });
    const keep = new Set<string>();
    for (const card of cards) {
      const stem = `${slugOf(card.title) || "protocol"}-${card.id}`;
      keep.add(`${stem}.md`);
      keep.add(`${stem}.xlsx`);
      keep.add(`${stem}.json`);
      writeFileSync(join(folder, `${stem}.md`), cardReport(card, label));
      writeFileSync(join(folder, `${stem}.xlsx`), writeXlsx(cardSheets(card)));
      writeFileSync(join(folder, `${stem}.json`), jsonText(cardJson(card, label)));
    }
    // A retitled card leaves its old files behind: they end with its id.
    const ids = new Set(cards.map((card) => card.id));
    for (const name of readdirSync(folder)) {
      const id = /-([^-]+)\.(md|xlsx|json)$/.exec(name)?.[1];
      if (id && ids.has(id) && !keep.has(name)) rmSync(join(folder, name), { force: true });
    }
    writeFileSync(join(folder, "protocols.xlsx"), writeXlsx([indexSheet(cards)]));
    const index = { format: PROTOCOL_JSON_FORMAT, protocols: cards.map((card) => cardJson(card, label)) };
    writeFileSync(join(folder, "protocols.json"), jsonText(index));
  }

  /** Writes an `.xlsx` the bot made, inside its home (`reports/` unless the path says where). */
  writeSheet(deviceId: string, path: string, sheets: Sheet[]): string {
    const folder = this.#require(deviceId);
    const named = path.toLowerCase().endsWith(".xlsx") ? path : `${path}.xlsx`;
    const target = isAbsolute(named)
      ? resolve(named)
      : resolve(folder, named.includes("/") || named.includes("\\") ? named : join("reports", named));
    const inside = relative(folder, target);
    if (inside.startsWith("..") || isAbsolute(inside))
      throw new RequestError("A sheet goes inside the device's home folder.");
    mkdirSync(resolve(target, ".."), { recursive: true });
    writeFileSync(target, writeXlsx(sheets));
    return target;
  }

  // What the home keeps about the board beyond its files: `.vidar/device.json` (ADR 0035 phases 3 and 5).

  #meta(deviceId: string): Record<string, unknown> {
    const folder = this.pathOf(deviceId);
    if (!folder) return {};
    try {
      return JSON.parse(readFileSync(join(folder, ".vidar", "device.json"), "utf8")) as Record<
        string,
        unknown
      >;
    } catch {
      return { id: deviceId };
    }
  }

  #setMeta(deviceId: string, change: Record<string, unknown>): void {
    const folder = this.#require(deviceId);
    const next: Record<string, unknown> = { ...this.#meta(deviceId), ...change, id: deviceId };
    for (const [key, value] of Object.entries(next))
      if (value === undefined || value === null) delete next[key];
    mkdirSync(join(folder, ".vidar"), { recursive: true });
    writeFileSync(join(folder, ".vidar", "device.json"), `${JSON.stringify(next, null, 2)}\n`);
  }

  /** The serial port the board is on (`COM8`), as the owner or identify linked it. */
  usbPort(deviceId: string): string | undefined {
    const port = this.#meta(deviceId).usbPort;
    return typeof port === "string" && port ? port : undefined;
  }

  setUsbPort(deviceId: string, port: string | undefined): void {
    this.#setMeta(deviceId, { usbPort: port ?? null });
  }

  /** The board's camera feeds: a name, a stream or snapshot address and which of the two (phase 5). */
  cameras(deviceId: string): { name: string; url: string; kind?: string }[] {
    const cameras = this.#meta(deviceId).cameras;
    if (!Array.isArray(cameras)) return [];
    return cameras.flatMap((camera) => {
      const { name, url, kind } = (camera ?? {}) as { name?: unknown; url?: unknown; kind?: unknown };
      return typeof name === "string" && typeof url === "string"
        ? [{ name, url, ...(typeof kind === "string" ? { kind } : {}) }]
        : [];
    });
  }

  setCameras(deviceId: string, cameras: { name: string; url: string; kind?: string }[]): void {
    this.#setMeta(deviceId, { cameras: cameras.length > 0 ? cameras : null });
  }

  /** Appends lines the board printed (`<`), sent to it (`>`) or Vidar noted (`#`) to today's `serial/<day>.log`. */
  serial(deviceId: string, lines: { at: string; text: string; kind: "rx" | "tx" | "note" }[]): void {
    const folder = this.pathOf(deviceId);
    if (!folder || lines.length === 0) return;
    const mark = { rx: "<", tx: ">", note: "#" } as const;
    const byDay = new Map<string, string[]>();
    for (const line of lines) {
      const at = new Date(line.at);
      const ms = String(at.getMilliseconds()).padStart(3, "0");
      const day = dayOf(at);
      byDay.set(day, [...(byDay.get(day) ?? []), `${timeOf(at)}.${ms} ${mark[line.kind]} ${line.text}`]);
    }
    for (const [day, texts] of byDay)
      appendFileSync(join(folder, "serial", `${day}.log`), `${texts.join("\n")}\n`);
  }

  /** A path inside the home, refused when it would leave it. */
  #inside(deviceId: string, path: string): { folder: string; target: string; relative: string } {
    const folder = this.#require(deviceId);
    const target = resolve(folder, path.replace(/^[/\\]+/, ""));
    const inside = relative(folder, target);
    if (inside.startsWith("..") || isAbsolute(inside))
      throw new RequestError("That path is outside the device's home.");
    return { folder, target, relative: inside.split(sep).join("/") };
  }

  /** One folder of the home (the home itself by default), newest first; `.vidar` is left out. */
  list(deviceId: string, folder = ""): HomeFile[] {
    const { target, relative: base } = this.#inside(deviceId, folder);
    if (!existsSync(target)) return [];
    return readdirSync(target, { withFileTypes: true })
      .filter((entry) => !(base === "" && entry.name === ".vidar"))
      .flatMap((entry): HomeFile[] => {
        try {
          const stat = statSync(join(target, entry.name));
          return [
            {
              path: base ? `${base}/${entry.name}` : entry.name,
              folder: entry.isDirectory(),
              size: entry.isDirectory() ? 0 : stat.size,
              modifiedAt: stat.mtime.toISOString(),
            },
          ];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  }

  /** One file: its text (the end of it past `READ_CHARS`) or, for a picture, a data URL. */
  read(deviceId: string, path: string): HomeFileContent {
    const { target, relative: inside } = this.#inside(deviceId, path);
    if (!existsSync(target) || !statSync(target).isFile())
      throw new RequestError(`No file ${path} in the home.`);
    const stat = statSync(target);
    const base = { path: inside, folder: false, size: stat.size, modifiedAt: stat.mtime.toISOString() };
    const extension = extname(target).toLowerCase();
    const image = IMAGE_TYPES[extension];
    if (image) {
      if (stat.size > IMAGE_BYTES) throw new RequestError("That picture is too large to show here.");
      return { ...base, dataUrl: `data:${image};base64,${readFileSync(target).toString("base64")}` };
    }
    if (!TEXT_EXTENSIONS.has(extension)) throw new RequestError("Only text files and pictures open here.");
    const text = readFileSync(target, "utf8");
    return text.length > READ_CHARS
      ? { ...base, text: text.slice(-READ_CHARS), truncated: true }
      : { ...base, text };
  }

  /**
   * The work done on the board, read from its home and never written (`device_worklog`): a day's journal
   * parsed into entries, the notes, the reports folder, one report, or the newest events. Every read stays
   * inside the home and has a size cap (`WORKLOG_CAPS`), so a long log cannot stall the service.
   */
  worklog(
    deviceId: string,
    query: { view: DeviceWorklog["view"]; day?: string; name?: string },
  ): DeviceWorklog {
    const folder = this.#require(deviceId);
    switch (query.view) {
      case "journal": {
        const days = filesIn(join(folder, "journal"))
          .filter((name) => name.endsWith(".md") && DAY.test(name.slice(0, -3)))
          .map((name) => name.slice(0, -3))
          .sort()
          .reverse();
        const day = query.day && days.includes(query.day) ? query.day : days[0];
        if (!day) return { view: "journal", days, entries: [], truncated: false };
        const read = readCapped(join(folder, "journal", `${day}.md`), WORKLOG_CAPS.journal);
        return { view: "journal", days, day, entries: parseJournal(read.text), truncated: read.truncated };
      }
      case "notes": {
        const docs: HomeDoc[] = [];
        for (const name of NOTE_FILES) {
          const file = join(folder, name);
          if (!existsSync(file) || !statSync(file).isFile()) continue;
          const read = readCapped(file, WORKLOG_CAPS.note);
          docs.push({
            name,
            text: read.text,
            size: read.size,
            modifiedAt: statSync(file).mtime.toISOString(),
            truncated: read.truncated,
          });
        }
        return { view: "notes", docs };
      }
      case "reports": {
        const dir = join(folder, "reports");
        const files = filesIn(dir)
          .flatMap((name): HomeReport[] => {
            try {
              const stat = statSync(join(dir, name));
              return [
                {
                  name,
                  size: stat.size,
                  modifiedAt: stat.mtime.toISOString(),
                  text: isText(join(dir, name)),
                },
              ];
            } catch {
              return [];
            }
          })
          .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
        return { view: "reports", files };
      }
      case "report": {
        const name = query.name ?? "";
        const { target } = this.#inside(deviceId, `reports/${name}`);
        if (dirname(target) !== resolve(folder, "reports"))
          throw new RequestError("That path is outside the device's reports folder.");
        if (!existsSync(target) || !statSync(target).isFile())
          throw new RequestError(`No report ${name} in the home.`);
        if (!isText(target))
          throw new RequestError("That report is not a text file; open it from the folder.");
        // Logs grow at their end: the newest lines are the ones worth seeing.
        const read = readCapped(target, WORKLOG_CAPS.report, /\.(log|jsonl)$/i.test(name));
        return { view: "report", name, text: read.text, size: read.size, truncated: read.truncated };
      }
      case "events": {
        const dir = join(folder, "events");
        const days = filesIn(dir)
          .filter((name) => name.endsWith(".jsonl") && DAY.test(name.slice(0, -6)))
          .sort()
          .reverse()
          .slice(0, WORKLOG_CAPS.eventDays);
        const events: HomeEvent[] = [];
        for (const name of days) {
          const lines = readCapped(join(dir, name), WORKLOG_CAPS.events, true).text.split("\n").reverse();
          for (const line of lines) {
            if (events.length >= WORKLOG_CAPS.eventCount) break;
            if (!line.trim()) continue;
            try {
              const event = JSON.parse(line) as Record<string, unknown>;
              if (
                typeof event.at !== "string" ||
                typeof event.name !== "string" ||
                event.name === "heartbeat"
              )
                continue;
              events.push({ at: event.at, name: event.name, data: smallFields(event) });
            } catch {
              // A torn line: skipped.
            }
          }
        }
        return { view: "events", events };
      }
    }
  }

  /**
   * The device's protocol cards as the pane shows them: Vidar's (`cards`, from the database) and those found
   * as JSON in the home's `protocols/` folder, Vidar's `vidar.protocol/1` files or Zuro's cards, merged by id.
   */
  protocolViews(deviceId: string, cards: readonly ProtocolCard[]): ProtocolView[] {
    const folder = this.pathOf(deviceId);
    return mergeProtocols(cards, folder ? homeProtocols(join(folder, "protocols")) : []);
  }

  /** Where the board's camera photos go. */
  cameraFolder(deviceId: string): string | undefined {
    const folder = this.pathOf(deviceId);
    return folder ? join(folder, "camera") : undefined;
  }

  /**
   * The part of the device bot's system prompt about its home. It never changes while the bot lives, so the
   * prompt cache holds; what changes (memory, journal, events) comes with each wake (`briefing`).
   */
  context(deviceId: string): string {
    const folder = this.pathOf(deviceId);
    if (!folder) return "";
    return [
      `Your home folder is ${folder}. It is your memory: your conversation is cleared before most wakes to save tokens, the folder stays.`,
      "- MEMORY.md is your working memory. Each wake brings it, with the end of today's journal and the recent board events. When a message comes without it, read MEMORY.md first.",
      `- Rewrite MEMORY.md before your turn ends (your file tools): what you are doing, where you stopped, what comes next, open questions. Keep it under ${MEMORY_CHARS} characters: the next wake starts from it and nothing else.`,
      "- NOTES.md is your notebook (device_notes reads and writes it): what you learned about this board. Read it before deep work.",
      "- journal/<day>.md: Vidar logs every wake, tool call and answer there. Read past days to see what you did.",
      "- events/<day>.jsonl: every board event as it arrived.",
      "- protocols/: a report and an Excel sheet per protocol card (protocol_card writes them); protocols.xlsx lists them all.",
      "- reports/: your write-ups in Markdown; device_sheet writes Excel tables. camera/, firmware/ and serial/ hold photos, images and what the board printed.",
    ].join("\n");
  }

  /**
   * What a wake that starts from a cleared conversation brings (ADR 0035 phase 2): `MEMORY.md`, the end of
   * today's journal (yesterday's when today has none) and the last board events but heartbeats.
   */
  briefing(deviceId: string): string | undefined {
    const folder = this.pathOf(deviceId);
    if (!folder) return undefined;
    const memory = (this.memory(deviceId) ?? "").trim();
    const shownMemory =
      memory.length > MEMORY_CHARS
        ? `${memory.slice(0, MEMORY_CHARS)}\n…(cut at ${MEMORY_CHARS} characters: tighten MEMORY.md now)`
        : memory || "(empty: start it this turn)";
    const today = this.#now();
    const yesterday = new Date(today.getTime() - 86_400_000);
    const read = (file: string) => {
      try {
        return readFileSync(file, "utf8");
      } catch {
        return "";
      }
    };
    const journalOf = (at: Date) => ({
      day: dayOf(at),
      text: read(join(folder, "journal", `${dayOf(at)}.md`)),
    });
    const journal = [journalOf(today), journalOf(yesterday)].find((j) => j.text.trim()) ?? undefined;
    const tail = journal
      ? journal.text.length > JOURNAL_TAIL_CHARS
        ? `…${journal.text.slice(-JOURNAL_TAIL_CHARS)}`
        : journal.text
      : "";
    const events = [yesterday, today]
      .flatMap((at) => read(join(folder, "events", `${dayOf(at)}.jsonl`)).split("\n"))
      .flatMap((line) => {
        try {
          const { at, name, ...data } = JSON.parse(line) as { at: string; name: string };
          return name === "heartbeat" ? [] : [{ at, name, data }];
        } catch {
          return [];
        }
      })
      .slice(-EVENTS_SHOWN)
      .map(({ at, name, data }) => `- ${timeOf(new Date(at))} ${name} ${oneLine(JSON.stringify(data), 160)}`);
    return [
      "--- From your home folder (your conversation was cleared; this is where you are) ---",
      "MEMORY.md:",
      shownMemory,
      "",
      journal ? `The end of journal/${journal.day}.md:` : "The journal is empty so far.",
      ...(journal ? [tail.trim()] : []),
      "",
      events.length > 0 ? "Recent board events (heartbeats left out):" : "No board events since yesterday.",
      ...events,
    ].join("\n");
  }
}

function memoryTemplate(label: string): string {
  return `# Memory of ${label}

The device's bot rewrites this file before every turn ends: what it is doing, where it stopped and what
comes next. Keep it short; lasting knowledge goes to NOTES.md.

## Now

Nothing started yet.

## Where I stopped

## Next

## Open questions
`;
}

function readmeOf(device: HomeDevice): string {
  const info = device.info;
  const board = info?.board ? (BOARD_NAMES[info.board] ?? info.board) : undefined;
  const rows: [string, string | undefined][] = [
    ["Id", `\`${device.id}\``],
    ["Also called", device.aliases.length > 0 ? device.aliases.join(", ") : undefined],
    ["Board", board],
    ["Firmware", info?.firmware],
    ["Wi-Fi", info?.ssid ? `${info.ssid}${info.ip ? `, IP ${info.ip}` : ""}` : undefined],
  ];
  return `# ${device.label}

Vidar's home folder for this ESP device (ADR 0035). Vidar rewrites this file; the device's bot keeps
MEMORY.md and NOTES.md, and anyone may add files.

| | |
| --- | --- |
${rows
  .filter((row): row is [string, string] => Boolean(row[1]))
  .map(([name, value]) => `| ${name} | ${value} |`)
  .join("\n")}

## What is here

| Path | What |
| --- | --- |
| MEMORY.md | The bot's working memory: what it is doing, where it stopped, what comes next |
| NOTES.md | The bot's notebook: what it learned about this board |
| journal/ | One file a day: every wake, tool call and answer |
| events/ | One file a day: every board event as it arrived (JSON lines) |
| protocols/ | A report and an Excel sheet per decoded protocol; protocols.xlsx lists them |
| reports/ | Write-ups and sheets the bot made |
| camera/ | Photos from the board's cameras |
| serial/ | What the board printed on USB |
| firmware/ | Images the bot built or flashed |
`;
}

/** A journal entry for one chat message; `{time}` is filled in by the caller. Empty for what is not kept. */
function journalText(message: ChatMessage, lastWake: string | undefined): string {
  const event = message.event;
  if (message.role === "event" && event) {
    switch (event.kind) {
      case "wake":
        return `\n## {time} · ${event.trigger}\n\n${event.text.trim().slice(0, ANSWER_CHARS)}\n\n`;
      case "tool_call": {
        const input = event.input === undefined ? "" : oneLine(JSON.stringify(event.input), INPUT_CHARS);
        return `- {time} \`${event.name}\` ${input}\n`;
      }
      case "tool_result":
        return event.ok ? "" : `  - failed: ${oneLine(event.output, INPUT_CHARS)}\n`;
      case "agent_message":
        return `- {time} ${event.direction === "in" ? "from" : "to"} ${event.peer.title}: ${oneLine(event.text, INPUT_CHARS)}\n`;
      default:
        return "";
    }
  }
  const text = message.text.trim();
  if (!text) return "";
  if (message.role === "user")
    return lastWake && text.startsWith(lastWake)
      ? ""
      : `\n## {time} · message\n\n${text.slice(0, ANSWER_CHARS)}\n\n`;
  if (message.role === "assistant") {
    const kept = text.length > ANSWER_CHARS ? `${text.slice(0, ANSWER_CHARS)}…` : text;
    return `\n${kept
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n")}\n\n`;
  }
  if (message.role === "error") return `- {time} error: ${oneLine(text, INPUT_CHARS)}\n`;
  return "";
}

/** The files (not folders) in a folder; none when it is missing. */
function filesIn(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** At most `cap` bytes of a file: its start, or its end with `tail` (a log grows there); a cut line is dropped. */
function readCapped(
  file: string,
  cap: number,
  tail = false,
): { text: string; size: number; truncated: boolean } {
  const size = statSync(file).size;
  const length = Math.min(size, cap);
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buffer, 0, length, tail ? size - length : 0);
  } finally {
    closeSync(fd);
  }
  let text = buffer.toString("utf8").replace(/^\uFEFF/, "");
  if (size > cap)
    text = tail ? text.slice(text.indexOf("\n") + 1) : text.slice(0, Math.max(0, text.lastIndexOf("\n")));
  return { text, size, truncated: size > cap };
}

/** A file that reads as text: a known text extension, else no NUL and valid UTF-8 in its first 4 KB. */
function isText(file: string): boolean {
  const extension = extname(file).toLowerCase();
  if (extension && TEXT_EXTENSIONS.has(extension)) return true;
  if (IMAGE_TYPES[extension]) return false;
  try {
    const head = readCapped(file, 4096);
    return !head.text.includes("\u0000") && !head.text.includes("\uFFFD");
  } catch {
    return false;
  }
}

/** An event's small fields, flattened: `fault.code`, `result.error`, … (frames, lists and long blobs left out). */
function smallFields(event: Record<string, unknown>): HomeEvent["data"] {
  const out: HomeEvent["data"] = {};
  const put = (key: string, value: unknown) => {
    if (typeof value === "number" || typeof value === "boolean") out[key] = value;
    else if (typeof value === "string" && value.length <= 160) out[key] = value;
  };
  for (const [key, value] of Object.entries(event)) {
    if (key === "at" || key === "name") continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (key === "fault" || key === "result" || key === "stm")
        for (const [inner, v] of Object.entries(value as Record<string, unknown>)) put(`${key}.${inner}`, v);
    } else put(key, value);
  }
  return out;
}

const TIME = String.raw`(\d{1,2}:\d{2}(?::\d{2})?)`;
const HEADING = new RegExp(`^## ${TIME} · (.*)$`);
// No capture group here: `split` would put what it captured between the sections.
const SECTION = /^(?=## \d{1,2}:\d{2}(?::\d{2})? · )/m;
const TOOL_LINE = new RegExp(String.raw`^- ${TIME} \`([^\`]+)\`\s?(.*)$`);
const PEER_LINE = new RegExp(`^- ${TIME} (from|to) (.+?): (.*)$`);
const ERROR_LINE = new RegExp(`^- ${TIME} error: (.*)$`);

/**
 * A day of a device's journal (`journalText` writes it) as entries, newest first. Each `## HH:MM:SS · trigger`
 * section starts with the owner's message or the wake's text; then tool calls (a `  - failed:` line under a
 * failed one), messages with other bots and errors, one line each; and quotes (`> `) for what the bot said.
 * The last quote is its answer; earlier ones are steps of their own, in their place.
 */
export function parseJournal(text: string): JournalEntry[] {
  const entries: JournalEntry[] = [];
  for (const section of text.replace(/\r/g, "").split(SECTION)) {
    const lines = section.split("\n");
    const head = HEADING.exec(lines[0] ?? "");
    if (!head) continue;
    lines.shift();
    const prompt: string[] = [];
    const items: ({ step: JournalStep } | { quote: string[] })[] = [];
    let quoting = false;
    for (const line of lines) {
      const last = items.at(-1);
      if (line.startsWith(">")) {
        const body = line.replace(/^> ?/, "");
        if (quoting && last && "quote" in last) last.quote.push(body);
        else items.push({ quote: [body] });
        quoting = true;
        continue;
      }
      quoting = false;
      if (!line.trim()) {
        if (items.length === 0) prompt.push("");
        continue;
      }
      const tool = TOOL_LINE.exec(line);
      const peer = tool ? null : PEER_LINE.exec(line);
      const error = tool || peer ? null : ERROR_LINE.exec(line);
      if (tool)
        items.push({ step: { kind: "tool", time: tool[1] ?? "", name: tool[2] ?? "", text: tool[3] ?? "" } });
      else if (peer)
        items.push({
          step: {
            kind: "peer",
            time: peer[1] ?? "",
            name: peer[3] ?? "",
            direction: peer[2] === "from" ? "in" : "out",
            text: peer[4] ?? "",
          },
        });
      else if (error) items.push({ step: { kind: "error", time: error[1] ?? "", text: error[2] ?? "" } });
      else if (/^\s+- /.test(line) && last && "step" in last && last.step.kind === "tool") {
        const note = line.trim().replace(/^- (failed:\s*)?/, "");
        last.step.failed = last.step.failed ? `${last.step.failed}\n${note}` : note;
      } else if (items.length === 0) prompt.push(line);
    }
    const answerAt = items.findLastIndex((item) => "quote" in item);
    let answer = "";
    const steps = items.flatMap((item, i): JournalStep[] => {
      if ("step" in item) return [item.step];
      const said = item.quote.join("\n").trim();
      if (i !== answerAt) return [{ kind: "said", time: "", text: said }];
      answer = said;
      return [];
    });
    entries.push({
      time: head[1] ?? "",
      trigger: (head[2] ?? "").trim() || "message",
      prompt: prompt.join("\n").trim(),
      steps,
      answer,
    });
  }
  return entries.reverse();
}

type Json = Record<string, unknown>;
const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : typeof value === "number" ? String(value) : undefined;
const optional = <K extends string>(key: K, value: string | undefined) =>
  value === undefined ? {} : ({ [key]: value } as Record<K, string>);

function evidenceOf(value: unknown): ProtocolViewEvidence[] {
  if (typeof value === "string") return value.trim() ? [{ detail: value }] : [];
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): ProtocolViewEvidence[] => {
    if (typeof item === "string") return item.trim() ? [{ detail: item }] : [];
    if (!item || typeof item !== "object" || !("detail" in item)) return [];
    const detail = textOf(item.detail);
    const kind = "kind" in item ? textOf(item.kind) : undefined;
    return detail ? [{ ...optional("kind", kind), detail }] : [];
  });
}

/** Values as one line: Vidar's are text already, Zuro's are `{ "1": "cool" }` → `1=cool, …`. */
function valuesOf(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() ? value : undefined;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const pairs = Object.entries(value as Json).map(([key, meaning]) => `${key}=${String(meaning)}`);
    return pairs.length > 0 ? pairs.join(", ") : undefined;
  }
  return undefined;
}

const statusOf = (row: Json) => textOf(row.status) ?? (row.verified === true ? "verified" : "guess");
/** Zuro writes `tx`/`rx` where Vidar writes `to_unit`/`from_unit`. */
const DIRECTIONS: Record<string, string> = { tx: "to_unit", rx: "from_unit" };
const rows = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter((row): row is Json => Boolean(row) && typeof row === "object") : [];

/** A card in either shape (Vidar's `vidar.protocol/1` or Zuro's) as the pane shows it; undefined when it is none. */
export function protocolView(
  raw: Json,
  fallbackId: string,
  source: ProtocolView["source"],
): ProtocolView | undefined {
  const title = textOf(raw.title) ?? textOf(raw.name);
  if (!title || (!Array.isArray(raw.commands) && !Array.isArray(raw.fields))) return undefined;
  const commands = rows(raw.commands)
    .filter((c) => textOf(c.name))
    .map((c) => {
      const direction = textOf(c.direction);
      return {
        name: textOf(c.name) as string,
        ...optional("meaning", textOf(c.meaning) ?? textOf(c.does)),
        ...optional("direction", direction ? (DIRECTIONS[direction] ?? direction) : undefined),
        ...optional("frame", textOf(c.frame)),
        ...optional("params", textOf(c.params)),
        status: statusOf(c),
        evidence: evidenceOf(c.evidence),
      };
    });
  const fields = rows(raw.fields)
    .filter((f) => textOf(f.name))
    .map((f) => {
      const values = valuesOf(f.values);
      const does = textOf(f.does) ?? textOf(f.meaning);
      return {
        byte: textOf(f.byte) ?? "",
        ...optional("bits", textOf(f.bits)),
        name: textOf(f.name) as string,
        ...optional("values", values && does ? `${values} (${does})` : (values ?? does)),
        ...optional("unit", textOf(f.unit)),
        status: statusOf(f),
        evidence: evidenceOf(f.evidence),
      };
    });
  return {
    id: textOf(raw.id) ?? fallbackId,
    title,
    source,
    ...optional("unit", textOf(raw.unit)),
    ...optional("medium", textOf(raw.medium)),
    ...optional("brand", textOf(raw.brand)),
    ...optional("model", textOf(raw.model)),
    ...optional("frequency", textOf(raw.frequency)),
    ...optional("encoding", textOf(raw.encoding)),
    ...optional("layout", textOf(raw.layout)),
    ...optional("checksum", textOf(raw.checksum)),
    ...optional("confidence", textOf(raw.confidence)),
    ...optional("notes", textOf(raw.notes)),
    examples: Array.isArray(raw.examples)
      ? raw.examples.filter((e): e is string => typeof e === "string")
      : [],
    commands,
    fields,
    ...optional("updatedAt", textOf(raw.updatedAt)),
  };
}

/** A value that says nothing: missing, empty text or an empty list. */
const blank = (value: unknown) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && !value.trim()) ||
  (Array.isArray(value) && value.length === 0);

/** Two copies of one card: `first` wins, `second` fills what it lacks. */
function fill(first: Json, second: Json): Json {
  const out: Json = { ...second };
  for (const [key, value] of Object.entries(first)) if (!blank(value)) out[key] = value;
  return out;
}

/** Of two copies of a card, the newer by `updatedAt` wins; `keep` (the first) wins a tie. */
const newer = (keep: Json, other: Json) =>
  String(other.updatedAt ?? "") > String(keep.updatedAt ?? "") ? fill(other, keep) : fill(keep, other);

/**
 * The cards in a home's `protocols/` folder, each with an id: Vidar's card files and the cards in its
 * `protocols.json` index (one card, merged), and Zuro's cards (their file name is their id).
 */
export function homeProtocols(folder: string): Json[] {
  const byId = new Map<string, Json>();
  const add = (raw: Json, fallbackId: string) => {
    const id = textOf(raw.id) ?? fallbackId;
    const known = byId.get(id);
    byId.set(id, known ? newer(known, raw) : { ...raw, id });
  };
  for (const name of filesIn(folder).filter((file) => file.toLowerCase().endsWith(".json"))) {
    let raw: unknown;
    try {
      const file = join(folder, name);
      if (statSync(file).size > WORKLOG_CAPS.card) continue;
      raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const json = raw as Json;
    if (Array.isArray(json.protocols))
      for (const card of rows(json.protocols)) add(card, `${name.slice(0, -5)}-${byId.size}`);
    else add(json, name.slice(0, -5));
  }
  return [...byId.values()];
}

/**
 * Vidar's cards and a home's, merged by id: the newer `updatedAt` wins and the other fills what it lacks;
 * the database's copy wins a tie. Newest first.
 */
export function mergeProtocols(cards: readonly ProtocolCard[], home: readonly Json[]): ProtocolView[] {
  const fromHome = new Map(home.map((raw) => [String(raw.id), raw]));
  const views: ProtocolView[] = [];
  for (const card of cards) {
    const copy = fromHome.get(card.id);
    fromHome.delete(card.id);
    // A card from before ADR 0038 has no tables; it is a card all the same.
    const raw: Json = { commands: [], fields: [], ...card };
    const view = copy ? protocolView(newer(raw, copy), card.id, "both") : protocolView(raw, card.id, "vidar");
    if (view) views.push(view);
  }
  for (const [id, raw] of fromHome) {
    const view = protocolView(raw, id, "home");
    if (view) views.push(view);
  }
  return views.sort(
    (a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || a.title.localeCompare(b.title),
  );
}

/** What one finding's evidence reads as in a cell or a table: "bus: A5 01 …; owner: it turned on". */
function evidenceText(evidence: readonly FindingEvidence[] | undefined): string {
  return (evidence ?? []).map((e) => `${e.kind}: ${e.detail}`).join("; ");
}

const DIRECTION: Record<NonNullable<ProtocolCommand["direction"]>, string> = {
  to_unit: "board → unit",
  from_unit: "unit → board",
  both: "both",
};

/** A Markdown table cell: one line, its pipes escaped. */
const mdCell = (text: string | undefined) => (text ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");

function cardReport(card: ProtocolCard, label: string): string {
  const facts: [string, string | undefined][] = [
    ["Medium", card.medium],
    ["Brand", card.brand],
    ["Model", card.model],
    ["Frequency", card.frequency],
    ["Encoding", card.encoding],
    ["Checksum", card.checksum],
    ["Confidence", card.confidence],
    ["Updated", card.updatedAt],
  ];
  const commands = card.commands ?? [];
  const fields = card.fields ?? [];
  const commandTable =
    commands.length > 0
      ? `\n## Commands\n\n| Command | What it does | Direction | Frame | Parameters | Status | Evidence |\n| --- | --- | --- | --- | --- | --- | --- |\n${commands
          .map(
            (c) =>
              `| ${mdCell(c.name)} | ${mdCell(c.meaning)} | ${c.direction ? DIRECTION[c.direction] : ""} | ${c.frame ? `\`${mdCell(c.frame)}\`` : ""} | ${mdCell(c.params)} | ${c.status} | ${mdCell(evidenceText(c.evidence))} |`,
          )
          .join("\n")}\n`
      : "";
  const fieldTable =
    fields.length > 0
      ? `\n## Fields\n\n| Byte | Bits | Field | Values and meaning | Unit | Status | Evidence |\n| --- | --- | --- | --- | --- | --- | --- |\n${fields
          .map(
            (f) =>
              `| ${mdCell(f.byte)} | ${mdCell(f.bits)} | ${mdCell(f.name)} | ${mdCell(f.values)} | ${mdCell(f.unit)} | ${f.status} | ${mdCell(evidenceText(f.evidence))} |`,
          )
          .join("\n")}\n`
      : "";
  return `# ${card.title}

Protocol card \`${card.id}\` of ${label}, written by Vidar from the card. The Excel sheet beside it has the same
content, with each example frame split into bytes; the JSON file is the same card for software.

| | |
| --- | --- |
${facts
  .filter((row): row is [string, string] => Boolean(row[1]))
  .map(([name, value]) => `| ${name} | ${mdCell(value)} |`)
  .join("\n")}
${commandTable}${fieldTable}${card.layout ? `\n## Frame layout\n\n${card.layout}\n` : ""}${
  card.examples.length > 0
    ? `\n## Examples\n\n${card.examples.map((example, i) => `${i + 1}. \`${example}\``).join("\n")}\n`
    : ""
}${card.notes ? `\n## Notes\n\n${card.notes}\n` : ""}`;
}

function cardSheets(card: ProtocolCard): Sheet[] {
  const facts: [string, Cell][] = [
    ["Title", card.title],
    ["Id", card.id],
    ["Medium", card.medium],
    ["Brand", card.brand],
    ["Model", card.model],
    ["Frequency", card.frequency],
    ["Encoding", card.encoding],
    ["Frame layout", card.layout],
    ["Checksum", card.checksum],
    ["Confidence", card.confidence],
    ["Notes", card.notes],
    ["Updated", card.updatedAt],
  ];
  const commands: Sheet = {
    name: "Commands",
    rows: [
      ["Command", "What it does", "Direction", "Frame", "Parameters", "Status", "Evidence"],
      ...(card.commands ?? []).map((c) => [
        c.name,
        c.meaning,
        c.direction ? DIRECTION[c.direction] : null,
        c.frame,
        c.params,
        c.status,
        evidenceText(c.evidence),
      ]),
    ],
    widths: [24, 50, 14, 40, 30, 10, 50],
  };
  const fields: Sheet = {
    name: "Fields",
    rows: [
      ["Byte", "Bits", "Field", "Values and meaning", "Unit", "Status", "Evidence"],
      ...(card.fields ?? []).map((f) => [
        f.byte,
        f.bits,
        f.name,
        f.values,
        f.unit,
        f.status,
        evidenceText(f.evidence),
      ]),
    ],
    widths: [8, 8, 24, 50, 8, 10, 50],
  };
  const split = card.examples.map((example) => bytesOf(example));
  const width = Math.max(0, ...split.map((bytes) => bytes?.length ?? 0));
  const examples: Sheet = {
    name: "Examples",
    rows: [
      ["#", "Frame", "Bytes", ...Array.from({ length: width }, (_, i) => `B${i}`)],
      ...card.examples.map((example, i) => {
        const bytes = split[i];
        return [i + 1, example, bytes?.length ?? null, ...(bytes ?? [])];
      }),
    ],
    widths: [5, 50, 7, ...Array.from({ length: width }, () => 5)],
  };
  return [
    { name: "Card", rows: [["Field", "Value"], ...facts], widths: [16, 80] },
    commands,
    fields,
    examples,
  ];
}

/** Pretty JSON with a closing newline. */
const jsonText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** The format name a card's JSON carries, so software can tell what it reads. */
export const PROTOCOL_JSON_FORMAT = "vidar.protocol/1";

/** A card as the JSON file software reads (ADR 0038): every table, empty ones as empty lists. */
function cardJson(card: ProtocolCard, label: string) {
  const { deviceId, ...rest } = card;
  return {
    format: PROTOCOL_JSON_FORMAT,
    device: { id: deviceId, label },
    ...rest,
    commands: card.commands ?? [],
    fields: card.fields ?? [],
  };
}

function indexSheet(cards: ProtocolCard[]): Sheet {
  return {
    name: "Protocols",
    rows: [
      [
        "Title",
        "Medium",
        "Brand",
        "Model",
        "Frequency",
        "Encoding",
        "Checksum",
        "Confidence",
        "Commands",
        "Verified",
        "Fields",
        "Examples",
        "Updated",
        "Id",
      ],
      ...cards.map((card) => [
        card.title,
        card.medium,
        card.brand,
        card.model,
        card.frequency,
        card.encoding,
        card.checksum,
        card.confidence,
        card.commands?.length ?? 0,
        card.commands?.filter((c) => c.status === "verified").length ?? 0,
        card.fields?.length ?? 0,
        card.examples.length,
        card.updatedAt,
        card.id,
      ]),
    ],
  };
}

/** Opens a folder in the file manager of the computer the service runs on. */
export function openFolder(folder: string): void {
  const command =
    process.platform === "win32"
      ? ["explorer.exe", folder]
      : process.platform === "darwin"
        ? ["open", folder]
        : ["xdg-open", folder];
  Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"] });
}
