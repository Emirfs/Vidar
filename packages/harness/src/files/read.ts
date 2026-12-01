import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative } from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { displayPath, resolvePath, ToolError } from "../paths.ts";
import { SHELL_SPILL_DIR } from "../shell.ts";
import { type HarnessTool, optionalPositiveInt, optionalString, stringArg } from "../tools.ts";
import { openArchive } from "./archive.ts";
import { outlineLines } from "./outline.ts";
import {
  anchoredLine,
  binaryKind,
  clipLine,
  formatBytes,
  hasMagic,
  isBinary,
  LINE_CHARS,
  snapshotOf,
  splitLines,
  TEXT_FILE_BYTES,
} from "./text.ts";

/** One read shows at most this many lines or characters; the rest is a range away. */
const READ_LINES = 2000;
const READ_CHARS = 60_000;
/** Files above either size get a summary unless a range was asked for: the skeleton first (ADR 0028). */
const SUMMARY_ABOVE_LINES = 400;
const SUMMARY_ABOVE_CHARS = 24_000;
const SUMMARY_HEAD_LINES = 60;
const OUTLINE_ENTRIES = 150;
const OUTLINE_LINE_CHARS = 200;
const DIRECTORY_ENTRIES = 1000;
const ARCHIVE_ENTRIES = 1000;
/** PDFs and archives may be larger than text files: only their text or listing reaches the model. */
const CONTAINER_BYTES = 100 * 1024 * 1024;

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46];

interface ReadTarget {
  /** The path without range or archive member. */
  file: string;
  member?: string;
  from?: number;
  to?: number;
}

/** Splits `a.ts:50-80`, `a.ts:50` and `pack.zip:dir/file.txt:1-20` into their parts. */
export function parseReadPath(input: string): ReadTarget {
  let rest = input;
  const target: ReadTarget = { file: input };
  const range = /:(\d+)(?:-(\d*))?$/.exec(rest);
  if (range) {
    rest = rest.slice(0, range.index);
    target.from = Number(range[1]);
    if (range[2] !== undefined && range[2] !== "") target.to = Number(range[2]);
  }
  const archive = /^(.+?\.(?:zip|jar|whl|nupkg|vsix|tar|tgz|tar\.gz)):(.+)$/i.exec(rest);
  if (archive) {
    rest = archive[1] ?? rest;
    target.member = archive[2];
  }
  target.file = rest;
  return target;
}

/** Selects `a.b[0].c` (or `a.b.0.c`, `["key.with.dots"]`) inside parsed JSON. */
export function selectJsonPath(value: unknown, path: string): unknown {
  let current = value;
  const tokens = path.matchAll(/\[(\d+)\]|\["((?:[^"\\]|\\.)*)"\]|([^.[\]]+)/g);
  let walked = "";
  for (const [, index, quoted, plain] of tokens) {
    const key = index ?? (quoted === undefined ? plain : JSON.parse(`"${quoted}"`));
    if (key === undefined) continue;
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, key)) {
      const keys =
        current !== null && typeof current === "object" ? Object.keys(current).slice(0, 30).join(", ") : "";
      throw new ToolError(
        `json_path: ${walked || "the document"} has no "${key}".${keys === "" ? "" : ` It has: ${keys}.`}`,
      );
    }
    current = (current as Record<string, unknown>)[key];
    walked += walked === "" ? key : `.${key}`;
  }
  return current;
}

function describeJson(value: unknown): string {
  if (Array.isArray(value)) return `array of ${value.length}`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).length;
    return `object with ${keys} ${keys === 1 ? "key" : "keys"}`;
  }
  return value === null ? "null" : typeof value;
}

/** Numbered rows for lines `from`..`to` (1-based, inclusive), stopping early at the character cap. */
function renderRange(lines: readonly string[], from: number, to: number, anchored: boolean) {
  const rows: string[] = [];
  let size = 0;
  let last = from - 1;
  for (let number = from; number <= to; number++) {
    const line = lines[number - 1] ?? "";
    const row = anchored ? anchoredLine(number, line) : `${number}:${clipLine(line)}`;
    if (size + row.length > READ_CHARS && rows.length > 0) break;
    rows.push(row);
    size += row.length + 1;
    last = number;
  }
  return { rows, last };
}

/** Rows for the asked range plus a hint when more lines exist after what fit. */
function readRange(lines: readonly string[], target: ReadTarget, pathForHint: string, anchored: boolean) {
  const total = lines.length;
  const from = target.from ?? 1;
  if (from > total) throw new ToolError(`${pathForHint} has ${total} lines; line ${from} is past the end.`);
  const end = Math.min(total, target.to ?? total, from + READ_LINES - 1);
  const { rows, last } = renderRange(lines, from, end, anchored);
  const wanted = Math.min(total, target.to ?? total);
  if (last < wanted) {
    rows.push(
      `[Showed lines ${from}-${last} of ${total}. Read "${pathForHint}:${last + 1}-${Math.min(wanted, last + READ_LINES)}" for more.]`,
    );
  }
  return rows;
}

function summarise(lines: readonly string[], shown: string): string[] {
  const head = renderRange(lines, 1, Math.min(lines.length, SUMMARY_HEAD_LINES), true);
  const outline = outlineLines(shown, lines).filter((number) => number > head.last);
  const rows = [
    `[Large file: showing the first ${head.last} lines and an outline. Read a range such as "${shown}:${head.last + 1}-${head.last + 200}" for the rest; one read shows up to ${READ_LINES} lines.]`,
    ...head.rows,
  ];
  if (outline.length > 0) {
    rows.push("[Outline: where top-level declarations start]");
    for (const number of outline.slice(0, OUTLINE_ENTRIES)) {
      rows.push(anchoredLine(number, lines[number - 1] ?? "", ":", OUTLINE_LINE_CHARS));
    }
    if (outline.length > OUTLINE_ENTRIES) {
      rows.push(
        `[${outline.length - OUTLINE_ENTRIES} more outline entries after line ${outline[OUTLINE_ENTRIES - 1]}]`,
      );
    }
  }
  return rows;
}

async function listDirectory(path: string, shown: string): Promise<string> {
  let entries: Dirent[];
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    throw new ToolError(`${shown} cannot be listed.`);
  }
  if (entries.length === 0) return `[${shown}/ · empty directory]`;
  const names = entries
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .sort((a, b) => a.localeCompare(b));
  const rows = [`[${shown === "." ? "./" : `${shown}/`} · ${names.length} entries; directories end with /]`];
  rows.push(...names.slice(0, DIRECTORY_ENTRIES));
  if (names.length > DIRECTORY_ENTRIES) {
    rows.push(`[${names.length - DIRECTORY_ENTRIES} more entries; use glob to find files by name]`);
  }
  return rows.join("\n");
}

async function pdfLines(bytes: Uint8Array): Promise<{ pages: number; lines: string[] }> {
  let result: { totalPages: number; text: string[] };
  try {
    result = await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: false });
  } catch (error) {
    throw new ToolError(`The PDF could not be read: ${(error as Error).message}`);
  }
  const lines: string[] = [];
  for (const [index, page] of result.text.entries()) {
    lines.push(`--- page ${index + 1} ---`, ...splitLines(page.trim()).lines);
  }
  return { pages: result.totalPages, lines };
}

function readJsonPath(text: string, jsonPath: string, shown: string): string {
  let value: unknown;
  try {
    value = Bun.JSONC.parse(text);
  } catch (error) {
    throw new ToolError(`${shown} is not valid JSON: ${(error as Error).message}`);
  }
  const selected = selectJsonPath(value, jsonPath);
  const pretty = JSON.stringify(selected, null, 2) ?? "undefined";
  const clipped =
    pretty.length <= READ_CHARS
      ? pretty
      : `${pretty.slice(0, READ_CHARS)}\n[Cut at ${READ_CHARS} characters; ask for a deeper json_path.]`;
  return `[${shown} → ${jsonPath} · ${describeJson(selected)}]\n${clipped}`;
}

/**
 * A shell command's full-output file (`SHELL_SPILL_DIR`): the one place outside the project the read tool
 * opens. Both sides are real paths, so a link or `..` cannot lead elsewhere.
 */
async function spillFile(input: string): Promise<string | undefined> {
  if (!isAbsolute(input)) return undefined;
  try {
    const [dir, file] = await Promise.all([realpath(SHELL_SPILL_DIR), realpath(input)]);
    const rel = relative(dir, file);
    if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return file;
  } catch {}
  return undefined;
}

export const readTool: HarnessTool = {
  definition: {
    name: "read",
    description: [
      "Read a file or list a directory in the project.",
      "Text files come back as anchored lines, `LINE#HASH:text` (e.g. `12#a3f:const x = 1;`), after a header `[path · N lines · tag T]`. The anchor and the tag are what edit needs; they are not part of the file.",
      `Ranges: "src/app.ts:50-80" (lines 50-80), "src/app.ts:50" (from line 50), or offset/limit. One read shows at most ${READ_LINES} lines.`,
      `Files over ${SUMMARY_ABOVE_LINES} lines come back as a summary (first lines plus an outline of declarations with their line numbers) unless you ask for a range: then read the range you need.`,
      "A directory lists its entries (directories end with /).",
      'JSON: json_path selects part of the document, pretty-printed (e.g. "scripts" or "compilerOptions.paths").',
      'PDFs come back as their text, page by page. ZIP and tar archives (.zip, .jar, .tar, .tar.gz, .tgz) list their entries; read one entry with "archive.zip:folder/file.txt".',
      "Other binary files are refused with their type and size.",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            'File or directory path relative to the project, optionally with a line range: "src/a.ts:10-40".',
        },
        offset: {
          type: "integer",
          minimum: 1,
          description: "First line to show (1-based). Alternative to a range in path.",
        },
        limit: { type: "integer", minimum: 1, description: "How many lines to show from offset." },
        json_path: {
          type: "string",
          description:
            'For JSON files: the part to show, as keys and indexes, e.g. "dependencies" or "items[0].name".',
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  tier: "read",
  async prepare(args, { root, confined }) {
    const target = parseReadPath(stringArg(args, "path"));
    const offset = optionalPositiveInt(args, "offset");
    const limit = optionalPositiveInt(args, "limit");
    const jsonPath = optionalString(args, "json_path");
    if ((offset !== undefined || limit !== undefined) && target.from !== undefined) {
      throw new ToolError("Give a range either in path (a.ts:10-40) or with offset/limit, not both.");
    }
    if (offset !== undefined || limit !== undefined) {
      target.from = offset ?? 1;
      if (limit !== undefined) target.to = target.from + limit - 1;
    }
    if (target.to !== undefined && target.from !== undefined && target.to < target.from) {
      throw new ToolError(`The range ends (${target.to}) before it starts (${target.from}).`);
    }
    const spilled = await spillFile(target.file);
    const path = spilled ?? (await resolvePath({ root, confined }, target.file));
    const shown = spilled ?? displayPath(root, path);
    const where = target.member === undefined ? shown : `${shown}:${target.member}`;
    const range =
      target.from === undefined
        ? ""
        : target.to === undefined
          ? `:${target.from}`
          : `:${target.from}-${target.to}`;
    return {
      summary: `${where}${range}`,
      async run() {
        const info = await stat(path).catch(() => undefined);
        if (info === undefined) throw new ToolError(`${shown} does not exist.`);
        if (info.isDirectory()) {
          if (target.member !== undefined) throw new ToolError(`${shown} is a directory, not an archive.`);
          return { ok: true, output: await listDirectory(path, shown) };
        }
        if (info.size > CONTAINER_BYTES) {
          throw new ToolError(`${shown} is ${formatBytes(info.size)}, too large to read.`);
        }
        const bytes = await Bun.file(path).bytes();

        const archive = hasMagic(bytes, PDF_MAGIC) ? undefined : openArchive(bytes);
        if (target.member !== undefined) {
          if (archive === undefined) throw new ToolError(`${shown} is not a ZIP or tar archive.`);
          const member = archive.read(target.member);
          if (member === undefined) {
            throw new ToolError(
              `${shown} has no file "${target.member}". Read ${shown} to list its entries.`,
            );
          }
          if (isBinary(member)) {
            throw new ToolError(
              `${where} is a binary file (${binaryKind(member)}, ${formatBytes(member.length)}).`,
            );
          }
          const { lines } = snapshotOf(member);
          const header = `[${where} · ${lines.length} lines · inside an archive, read-only]`;
          return { ok: true, output: [header, ...readRange(lines, target, where, false)].join("\n") };
        }
        if (archive !== undefined) {
          const rows = [`[${shown} · ${archive.kind} archive · ${archive.entries.length} entries]`];
          for (const entry of archive.entries.slice(0, ARCHIVE_ENTRIES)) {
            rows.push(entry.isDirectory ? entry.name : `${entry.name}  (${formatBytes(entry.size)})`);
          }
          if (archive.entries.length > ARCHIVE_ENTRIES) {
            rows.push(`[${archive.entries.length - ARCHIVE_ENTRIES} more entries]`);
          }
          rows.push(`[Read one entry with path "${shown}:<entry name>".]`);
          return { ok: true, output: rows.join("\n") };
        }
        if (hasMagic(bytes, PDF_MAGIC)) {
          const { pages, lines } = await pdfLines(bytes);
          const header = `[${shown} · PDF, ${pages} pages · ${lines.length} lines of extracted text, read-only]`;
          if (lines.length === pages)
            return { ok: true, output: `${header}\n[The PDF has no text layer (scanned?).]` };
          return { ok: true, output: [header, ...readRange(lines, target, shown, false)].join("\n") };
        }
        if (isBinary(bytes)) {
          throw new ToolError(
            `${shown} is a binary file (${binaryKind(bytes)}, ${formatBytes(bytes.length)}); read shows text, PDFs and archives only.`,
          );
        }
        if (bytes.length > TEXT_FILE_BYTES) {
          throw new ToolError(
            `${shown} is ${formatBytes(bytes.length)}, more than the ${formatBytes(TEXT_FILE_BYTES)} limit for text.`,
          );
        }

        const snapshot = snapshotOf(bytes);
        if (jsonPath !== undefined) return { ok: true, output: readJsonPath(snapshot.text, jsonPath, shown) };
        const { lines, tag } = snapshot;
        if (lines.length === 0) return { ok: true, output: `[${shown} · empty · tag ${tag}]` };
        const header = `[${shown} · ${lines.length} lines · tag ${tag}]`;
        if (target.from !== undefined) {
          return { ok: true, output: [header, ...readRange(lines, target, shown, true)].join("\n") };
        }
        const minified = lines.some((line) => line.length > LINE_CHARS);
        if (minified && [".json", ".map"].includes(extname(path).toLowerCase())) {
          const pretty = readJsonPath(snapshot.text, "", shown).replace(/^\[[^\n]*\]\n/, "");
          return {
            ok: true,
            output: `${header}\n[Minified JSON, shown pretty-printed without anchors; change it with write.]\n${pretty}`,
          };
        }
        const large = lines.length > SUMMARY_ABOVE_LINES || snapshot.text.length > SUMMARY_ABOVE_CHARS;
        const rows = large ? summarise(lines, shown) : readRange(lines, target, shown, true);
        return { ok: true, output: [header, ...rows].join("\n") };
      },
    };
  },
};
