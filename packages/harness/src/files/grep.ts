/**
 * Content search. Uses ripgrep when it is on PATH (fast on big trees); otherwise, or when ripgrep
 * rejects the pattern (lookaround, backreferences), walks the project in JavaScript. Both honour
 * .gitignore, skip binary and huge files, and return the same anchored output.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { displayPath, resolveInProject, ToolError } from "../paths.ts";
import { type HarnessTool, optionalPositiveInt, optionalString, stringArg } from "../tools.ts";
import { anchoredLine, decodeText, isBinary, splitLines, textTag } from "./text.ts";
import { globFilter, walkFiles } from "./walk.ts";

const GREP_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MATCHES = 100;
const MAX_MATCHES = 500;
const MAX_CONTEXT = 10;
const OUTPUT_CHARS = 40_000;
const MATCH_LINE_CHARS = 300;
/** Files read at once by the JavaScript search: enough to hide disk latency, few enough to stay small. */
const READ_BATCH = 32;

export interface GrepOptions {
  root: string;
  /** Absolute file or directory to search. */
  start: string;
  pattern: string;
  literal: boolean;
  ignoreCase: boolean;
  context: number;
  glob?: string;
  limit: number;
  signal: AbortSignal;
  /** ripgrep's path, or null to search in JavaScript. */
  rg: string | null;
}

interface Row {
  line: number;
  text: string;
  match: boolean;
}

interface FileResult {
  path: string;
  rows: Row[];
  /** The file's tag, when the search already had its text. */
  tag?: string;
}

export interface GrepResult {
  files: FileResult[];
  matches: number;
  capped: boolean;
}

export function compilePattern(pattern: string, literal: boolean, ignoreCase: boolean): RegExp {
  const source = literal ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : pattern;
  try {
    return new RegExp(source, ignoreCase ? "i" : "");
  } catch (error) {
    throw new ToolError(`Invalid regular expression: ${(error as Error).message}`);
  }
}

/**
 * Up to `room` matching lines of one text, with `context` lines around each, numbered from 1; `more`
 * says a further match exists past the room.
 */
function matchRows(lines: readonly string[], regex: RegExp, context: number, room: number) {
  const hits: number[] = [];
  let more = false;
  for (let index = 0; index < lines.length; index++) {
    if (!regex.test(lines[index] ?? "")) continue;
    if (hits.length === room) {
      more = true;
      break;
    }
    hits.push(index);
  }
  const isHit = new Set(hits);
  const rows: Row[] = [];
  let shownUpTo = 0;
  for (const index of hits) {
    const to = Math.min(lines.length - 1, index + context);
    for (let at = Math.max(shownUpTo, index - context); at <= to; at++) {
      rows.push({ line: at + 1, text: lines[at] ?? "", match: isHit.has(at) });
    }
    shownUpTo = Math.max(shownUpTo, to + 1);
  }
  return { rows, more };
}

async function grepInJs(options: GrepOptions): Promise<GrepResult> {
  const { root, start, signal, limit } = options;
  const regex = compilePattern(options.pattern, options.literal, options.ignoreCase);
  // Literal patterns cheaply rule out most files before they are split into lines.
  const needle = options.literal
    ? options.ignoreCase
      ? options.pattern.toLowerCase()
      : options.pattern
    : undefined;
  const info = await stat(start);
  const accepts = globFilter(options.glob);
  const result: GrepResult = { files: [], matches: 0, capped: false };

  const searchFile = (path: string, bytes: Uint8Array | undefined): boolean => {
    if (bytes === undefined || bytes.length > GREP_FILE_BYTES || isBinary(bytes)) return true;
    const { text } = decodeText(bytes);
    if (needle !== undefined && !(options.ignoreCase ? text.toLowerCase() : text).includes(needle))
      return true;
    const { rows, more } = matchRows(splitLines(text).lines, regex, options.context, limit - result.matches);
    const found = rows.filter((row) => row.match).length;
    if (found > 0) {
      result.files.push({ path, rows, tag: textTag(text) });
      result.matches += found;
    }
    if (more) result.capped = true;
    return !more;
  };

  if (!info.isDirectory()) {
    searchFile(start, await readSearchable(start));
    return result;
  }
  let batch: string[] = [];
  const flush = async (): Promise<boolean> => {
    const contents = await Promise.all(batch.map(readSearchable));
    for (const [index, path] of batch.entries()) if (!searchFile(path, contents[index])) return false;
    batch = [];
    return true;
  };
  for await (const file of walkFiles(root, start, signal)) {
    if (signal.aborted) throw new ToolError("The search was interrupted.");
    if (!accepts(file.rel)) continue;
    batch.push(file.path);
    if (batch.length === READ_BATCH && !(await flush())) return result;
  }
  if (signal.aborted) throw new ToolError("The search was interrupted.");
  await flush();
  return result;
}

interface RgMessage {
  type: string;
  data: {
    path?: { text?: string };
    lines?: { text?: string };
    line_number?: number;
  };
}

/** ripgrep's answer, or undefined when it refused the pattern and the JavaScript search should try. */
async function grepWithRipgrep(options: GrepOptions, rg: string): Promise<GrepResult | undefined> {
  const { start, limit, signal } = options;
  // No --sort: it makes ripgrep single-threaded (20x slower on a big tree); results are sorted afterwards.
  const args = ["--json", "--no-config", "--hidden", "--no-require-git"];
  args.push("--max-filesize", String(GREP_FILE_BYTES), "-g", "!.git", "-g", "!node_modules");
  if (options.ignoreCase) args.push("-i");
  if (options.literal) args.push("-F");
  if (options.context > 0) args.push("-C", String(options.context));
  if (options.glob !== undefined) args.push("-g", options.glob);
  args.push("-e", options.pattern, "--", ".");
  const child = Bun.spawn([rg, ...args], { cwd: start, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const stop = () => child.kill();
  signal.addEventListener("abort", stop, { once: true });
  const stderr = new Response(child.stderr).text();

  const result: GrepResult = { files: [], matches: 0, capped: false };
  const byPath = new Map<string, FileResult>();
  const decoder = new TextDecoder();
  let pending = "";
  const handle = (json: string): boolean => {
    const message = JSON.parse(json) as RgMessage;
    if (message.type !== "match" && message.type !== "context") return true;
    const rel = message.data.path?.text;
    const text = message.data.lines?.text;
    const line = message.data.line_number;
    if (rel === undefined || text === undefined || line === undefined) return true;
    const isMatch = message.type === "match";
    if (isMatch && result.matches === limit) {
      result.capped = true;
      return false;
    }
    const path = join(start, rel.replace(/^\.[\\/]/, ""));
    let file = byPath.get(path);
    if (file === undefined) {
      file = { path, rows: [] };
      byPath.set(path, file);
      result.files.push(file);
    }
    file.rows.push({ line, text: text.replace(/\r?\n$/, ""), match: isMatch });
    if (isMatch) result.matches++;
    return true;
  };
  try {
    read: for await (const chunk of child.stdout) {
      pending += decoder.decode(chunk, { stream: true });
      let newline = pending.indexOf("\n");
      while (newline !== -1) {
        if (!handle(pending.slice(0, newline))) {
          child.kill();
          break read;
        }
        pending = pending.slice(newline + 1);
        newline = pending.indexOf("\n");
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
  const code = await child.exited;
  if (signal.aborted) throw new ToolError("The search was interrupted.");
  // The match past the cap may have left its leading context behind: keep only the context of shown
  // matches, and drop a file that got nothing but such lines.
  const last = result.files.at(-1);
  if (result.capped && last !== undefined) {
    const lastMatch = last.rows.findLast((row) => row.match)?.line;
    if (lastMatch === undefined) result.files.pop();
    else last.rows = last.rows.filter((row) => row.line <= lastMatch + options.context);
  }
  if (code === 2 && result.matches === 0 && !result.capped) {
    const message = (await stderr).trim();
    if (/regex parse error|error parsing regex|look-around|backreferences/i.test(message)) return undefined;
    throw new ToolError(`grep failed: ${message.slice(0, 500)}`);
  }
  result.files.sort((a, b) => comparePaths(a.path, b.path));
  return result;
}

/** Path order of the JavaScript walk: directory by directory, names compared by code unit. */
function comparePaths(a: string, b: string): number {
  const left = a.split(/[\\/]/);
  const right = b.split(/[\\/]/);
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const x = left[index] ?? "";
    const y = right[index] ?? "";
    if (x !== y) return x < y ? -1 : 1;
  }
  return left.length - right.length;
}

/**
 * The file's bytes when grep should search it. Large files are first checked by their head, so a
 * multi-megabyte binary costs one small read instead of a full one (ripgrep behaves the same way).
 */
async function readSearchable(path: string): Promise<Uint8Array | undefined> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined || info.size > GREP_FILE_BYTES) return undefined;
  const file = Bun.file(path);
  try {
    if (info.size > 64 * 1024 && isBinary(await file.slice(0, 8192).bytes())) return undefined;
    return await file.bytes();
  } catch {
    return undefined;
  }
}

export async function grepProject(options: GrepOptions): Promise<GrepResult> {
  const info = await stat(options.start).catch(() => undefined);
  if (info === undefined) throw new ToolError(`${displayPath(options.root, options.start)} does not exist.`);
  if (options.rg !== null && info.isDirectory()) {
    const result = await grepWithRipgrep(options, options.rg);
    if (result !== undefined) return result;
  }
  return grepInJs(options);
}

async function formatResult(root: string, result: GrepResult, limit: number): Promise<string> {
  if (result.matches === 0) return "No matches.";
  const files = result.files.length;
  const rows = [
    `[${result.matches} ${result.matches === 1 ? "match" : "matches"} in ${files} ${files === 1 ? "file" : "files"}]`,
  ];
  let size = 0;
  let cut = false;
  for (const file of result.files) {
    const tag = file.tag ?? textTag(decodeText(await Bun.file(file.path).bytes()).text);
    const block = [`${displayPath(root, file.path)} · tag ${tag}`];
    let previous = 0;
    for (const row of file.rows) {
      if (previous !== 0 && row.line !== previous + 1) block.push("--");
      block.push(anchoredLine(row.line, row.text, row.match ? ":" : "-", MATCH_LINE_CHARS));
      previous = row.line;
    }
    const text = block.join("\n");
    if (size + text.length > OUTPUT_CHARS && rows.length > 1) {
      cut = true;
      break;
    }
    rows.push(text);
    size += text.length;
  }
  if (result.capped)
    rows.push(`[Stopped at ${limit} matches; narrow the pattern, path or glob, or raise limit.]`);
  else if (cut) rows.push(`[Output cut at ${OUTPUT_CHARS} characters; narrow the pattern, path or glob.]`);
  return rows.join("\n");
}

let ripgrep: string | null | undefined;

export const grepTool: HarnessTool = {
  definition: {
    name: "grep",
    description: [
      "Search file contents with a regular expression (JavaScript syntax; with literal: true, plain text).",
      "Honours .gitignore, skips .git, node_modules, binary files and files over 2 MB.",
      "Output: per file a header `path · tag T`, then anchored lines `12#a3f:text` (context lines use `-` instead of `:`). The anchors and tag work with edit directly.",
      `At most ${DEFAULT_MATCHES} matches by default (limit raises it to ${MAX_MATCHES}).`,
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", minLength: 1, description: "Regular expression, matched per line." },
        path: { type: "string", description: "File or directory to search in. Default: the project root." },
        glob: {
          type: "string",
          description:
            'Only files matching this glob: "*.ts" (file name, any depth) or "src/**/*.tsx" (path below path).',
        },
        literal: { type: "boolean", description: "Treat pattern as plain text, not a regular expression." },
        ignore_case: { type: "boolean", description: "Match case-insensitively." },
        context: {
          type: "integer",
          minimum: 0,
          maximum: MAX_CONTEXT,
          description: "Lines to show before and after each match. Default 0.",
        },
        limit: { type: "integer", minimum: 1, maximum: MAX_MATCHES, description: "Most matches to return." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  async prepare(args, { root, signal }) {
    const pattern = stringArg(args, "pattern");
    const literal = args.literal === true;
    const ignoreCase = args.ignore_case === true;
    compilePattern(pattern, literal, ignoreCase);
    const start = await resolveInProject(root, optionalString(args, "path") ?? ".");
    const glob = optionalString(args, "glob");
    const context = typeof args.context === "number" ? Math.min(MAX_CONTEXT, Math.max(0, args.context)) : 0;
    const limit = Math.min(MAX_MATCHES, optionalPositiveInt(args, "limit") ?? DEFAULT_MATCHES);
    return {
      summary: `${pattern} in ${displayPath(root, start)}${glob === undefined ? "" : ` (${glob})`}`,
      async run() {
        if (ripgrep === undefined) ripgrep = Bun.which("rg");
        const result = await grepProject({
          root,
          start,
          pattern,
          literal,
          ignoreCase,
          context,
          glob,
          limit,
          signal,
          rg: ripgrep,
        });
        return { ok: true, output: await formatResult(root, result, limit) };
      },
    };
  },
};
