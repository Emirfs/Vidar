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
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  ChatMessage,
  DeviceEvent,
  DeviceInfo,
  FindingEvidence,
  HomeFile,
  HomeFileContent,
  ProtocolCard,
  ProtocolCommand,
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
