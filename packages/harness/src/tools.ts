import type { Dirent, Stats } from "node:fs";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Tool } from "@earendil-works/pi-ai";
import { displayPath, resolveInProject, ToolError } from "./paths.ts";
import { runShell } from "./shell.ts";

/** Hard limits that keep one tool result from flooding the model's context. */
const READ_FILE_BYTES = 5 * 1024 * 1024;
const READ_DEFAULT_LINES = 2000;
const READ_OUTPUT_CHARS = 50_000;
const LINE_CHARS = 2000;
const LIST_ENTRIES = 1000;
const SEARCH_MATCHES = 200;
const SEARCH_FILE_BYTES = 1024 * 1024;
const SEARCH_LINE_CHARS = 300;
const SEARCH_SKIP_DIRS: Record<string, true> = { ".git": true, node_modules: true };
const SHELL_TIMEOUT_MS = 2 * 60 * 1000;
const SHELL_OUTPUT_CHARS = 30_000;
const SUMMARY_CHARS = 200;

export type ToolArgs = Record<string, unknown>;

export interface ToolContext {
  /** Canonical absolute project directory; every path stays inside it. */
  root: string;
  /** Aborted by `stop()`; long tools end early when it fires. */
  signal: AbortSignal;
}

export interface ToolOutcome {
  ok: boolean;
  output: string;
}

/** A tool call that passed every check that changes nothing; `run` does the work. */
export interface PreparedCall {
  /** One line a person can judge before allowing it. */
  summary: string;
  run(): Promise<ToolOutcome>;
}

export interface HarnessTool {
  definition: Tool;
  needsApproval: boolean;
  /** Throws `ToolError` when the call cannot work, so the user is never asked to approve a doomed call. */
  prepare(args: ToolArgs, context: ToolContext): Promise<PreparedCall>;
}

function stringArg(args: ToolArgs, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw new ToolError(`"${key}" must be a string.`);
  return value;
}

function optionalString(args: ToolArgs, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function optionalPositiveInt(args: ToolArgs, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ToolError(`"${key}" must be a whole number of at least 1.`);
  }
  return value;
}

function lineCount(text: string): number {
  if (text === "") return 0;
  const lines = text.split("\n").length;
  return text.endsWith("\n") ? lines - 1 : lines;
}

function isBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8192).includes(0);
}

function clipLine(line: string, limit: number): string {
  return line.length <= limit ? line : `${line.slice(0, limit)}… [${line.length - limit} more characters]`;
}

async function readTextFile(path: string, shown: string, byteLimit: number): Promise<string> {
  let info: Stats;
  try {
    info = await stat(path);
  } catch {
    throw new ToolError(`${shown} does not exist.`);
  }
  if (info.isDirectory()) throw new ToolError(`${shown} is a directory; use the list tool for directories.`);
  if (info.size > byteLimit) {
    throw new ToolError(`${shown} is ${info.size} bytes, more than the ${byteLimit}-byte limit.`);
  }
  const bytes = await readFile(path);
  if (isBinary(bytes)) throw new ToolError(`${shown} is a binary file.`);
  return new TextDecoder().decode(bytes);
}

const readTool: HarnessTool = {
  definition: {
    name: "read",
    description:
      "Read a text file in the project. Lines are numbered (`N<tab>text`); the numbers are not part of the file. " +
      `Reads up to ${READ_DEFAULT_LINES} lines by default; use offset and limit for larger files.`,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the project directory." },
        offset: { type: "integer", minimum: 1, description: "First line to read (1-based)." },
        limit: { type: "integer", minimum: 1, description: "How many lines to read." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  async prepare(args, { root }) {
    const path = await resolveInProject(root, stringArg(args, "path"));
    const offset = optionalPositiveInt(args, "offset") ?? 1;
    const limit = optionalPositiveInt(args, "limit") ?? READ_DEFAULT_LINES;
    const shown = displayPath(root, path);
    return {
      summary: shown,
      async run() {
        const text = await readTextFile(path, shown, READ_FILE_BYTES);
        if (text === "") return { ok: true, output: `${shown} is empty.` };
        const lines = text.split(/\r?\n/);
        if (lines.at(-1) === "") lines.pop();
        if (offset > lines.length) {
          throw new ToolError(`${shown} has ${lines.length} lines; offset ${offset} is past the end.`);
        }
        const out: string[] = [];
        let size = 0;
        let last = offset - 1;
        for (let index = offset - 1; index < Math.min(lines.length, offset - 1 + limit); index++) {
          const row = `${index + 1}\t${clipLine(lines[index] ?? "", LINE_CHARS)}`;
          if (size + row.length > READ_OUTPUT_CHARS && out.length > 0) break;
          out.push(row);
          size += row.length + 1;
          last = index + 1;
        }
        if (last < lines.length) {
          out.push(
            `[Lines ${offset}-${last} of ${lines.length}. Read again with offset=${last + 1} for more.]`,
          );
        }
        return { ok: true, output: out.join("\n") };
      },
    };
  },
};

const listTool: HarnessTool = {
  definition: {
    name: "list",
    description: "List the entries of a directory in the project. Directories end with `/`.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Directory path, relative to the project. Default: the project root.",
        },
      },
      additionalProperties: false,
    },
  },
  needsApproval: false,
  async prepare(args, { root }) {
    const path = await resolveInProject(root, optionalString(args, "path") ?? ".");
    const shown = displayPath(root, path);
    return {
      summary: shown,
      async run() {
        let entries: Dirent[];
        try {
          entries = await readdir(path, { withFileTypes: true });
        } catch {
          throw new ToolError(`${shown} is not a directory that exists.`);
        }
        const names = entries
          .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
          .sort((a, b) => a.localeCompare(b));
        if (names.length === 0) return { ok: true, output: `${shown} is empty.` };
        const shownNames = names.slice(0, LIST_ENTRIES);
        if (names.length > LIST_ENTRIES) shownNames.push(`[${names.length - LIST_ENTRIES} more entries]`);
        return { ok: true, output: shownNames.join("\n") };
      },
    };
  },
};

async function* walkFiles(dir: string, signal: AbortSignal): AsyncGenerator<string> {
  if (signal.aborted) return;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SEARCH_SKIP_DIRS[entry.name] !== true) yield* walkFiles(full, signal);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

const searchTool: HarnessTool = {
  definition: {
    name: "search",
    description:
      "Search file contents in the project with a regular expression (JavaScript syntax). Skips .git, " +
      `node_modules, binary files and files over ${SEARCH_FILE_BYTES} bytes. Returns \`path:line: text\`, ` +
      `at most ${SEARCH_MATCHES} matches.`,
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to look for, matched per line." },
        path: { type: "string", description: "File or directory to search in. Default: the project root." },
        glob: {
          type: "string",
          description: 'Only files matching this glob, e.g. "*.ts" or "src/**/*.tsx".',
        },
        ignore_case: { type: "boolean", description: "Match case-insensitively." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  async prepare(args, { root, signal }) {
    const pattern = stringArg(args, "pattern");
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, args.ignore_case === true ? "i" : "");
    } catch (error) {
      throw new ToolError(`Invalid regular expression: ${(error as Error).message}`);
    }
    const start = await resolveInProject(root, optionalString(args, "path") ?? ".");
    const globText = optionalString(args, "glob");
    const glob = globText === undefined ? undefined : new Bun.Glob(globText);
    const matchesGlob = (shown: string): boolean =>
      glob === undefined ||
      glob.match(shown) ||
      (!globText?.includes("/") && glob.match(shown.slice(shown.lastIndexOf("/") + 1)));
    return {
      summary: `${pattern} in ${displayPath(root, start)}`,
      async run() {
        const info = await stat(start).catch(() => undefined);
        if (info === undefined) throw new ToolError(`${displayPath(root, start)} does not exist.`);
        const files = info.isDirectory() ? walkFiles(start, signal) : [start];
        const out: string[] = [];
        let capped = false;
        search: for await (const file of files) {
          if (signal.aborted) throw new ToolError("The search was interrupted.");
          const shown = displayPath(root, file);
          if (!matchesGlob(shown)) continue;
          const size = (await stat(file).catch(() => undefined))?.size ?? Number.POSITIVE_INFINITY;
          if (size > SEARCH_FILE_BYTES) continue;
          const bytes = await readFile(file).catch(() => undefined);
          if (bytes === undefined || isBinary(bytes)) continue;
          const lines = new TextDecoder().decode(bytes).split(/\r?\n/);
          for (const [index, line] of lines.entries()) {
            if (!regex.test(line)) continue;
            if (out.length === SEARCH_MATCHES) {
              capped = true;
              break search;
            }
            out.push(`${shown}:${index + 1}: ${clipLine(line.trim(), SEARCH_LINE_CHARS)}`);
          }
        }
        if (out.length === 0) return { ok: true, output: "No matches." };
        if (capped) out.push(`[Stopped at ${SEARCH_MATCHES} matches; narrow the pattern, path or glob.]`);
        return { ok: true, output: out.join("\n") };
      },
    };
  },
};

const writeTool: HarnessTool = {
  definition: {
    name: "write",
    description:
      "Create a file, or replace a file's whole content. Creates missing parent directories. " +
      "For changes to an existing file prefer edit. Needs the user's approval.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the project directory." },
        content: { type: "string", description: "The complete new content of the file." },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  needsApproval: true,
  async prepare(args, { root }) {
    const path = await resolveInProject(root, stringArg(args, "path"));
    const content = stringArg(args, "content");
    const shown = displayPath(root, path);
    const info = await stat(path).catch(() => undefined);
    if (info?.isDirectory()) throw new ToolError(`${shown} is a directory.`);
    const summary =
      info === undefined
        ? `${shown} (new file, ${lineCount(content)} lines)`
        : `${shown} (overwrite: ${lineCount(await readFile(path, "utf8"))} → ${lineCount(content)} lines)`;
    return {
      summary,
      async run() {
        await mkdir(dirname(path), { recursive: true });
        await Bun.write(path, content);
        return { ok: true, output: `Wrote ${lineCount(content)} lines to ${shown}.` };
      },
    };
  },
};

function countOccurrences(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) count++;
  return count;
}

/**
 * Replaces the one occurrence of `oldText` in `content`. Zero or several occurrences are a `ToolError`
 * that tells the model how to fix its call.
 */
export function replaceOnce(content: string, oldText: string, newText: string, shown: string): string {
  if (oldText === "") throw new ToolError("old_text is empty. To create or replace a whole file, use write.");
  if (oldText === newText)
    throw new ToolError("old_text and new_text are identical; there is nothing to change.");
  let from = oldText;
  let to = newText;
  let count = countOccurrences(content, from);
  // Models write "\n"; files checked out on Windows often use "\r\n".
  if (count === 0 && content.includes("\r\n") && !from.includes("\r")) {
    from = oldText.replace(/\n/g, "\r\n");
    to = newText.replace(/\r?\n/g, "\r\n");
    count = countOccurrences(content, from);
  }
  if (count === 0) {
    throw new ToolError(
      `old_text was not found in ${shown}. It must match the file exactly, including whitespace and ` +
        "indentation, and must not contain the line numbers that read adds. Read the file again and copy the text.",
    );
  }
  if (count > 1) {
    throw new ToolError(
      `old_text matches ${count} places in ${shown}; it must match exactly one. ` +
        "Include more surrounding lines to make it unique.",
    );
  }
  const at = content.indexOf(from);
  return content.slice(0, at) + to + content.slice(at + from.length);
}

const editTool: HarnessTool = {
  definition: {
    name: "edit",
    description:
      "Change part of an existing file: replaces old_text with new_text. old_text must match the file exactly " +
      "(whitespace included, no line numbers) and exactly once. Needs the user's approval.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the project directory." },
        old_text: { type: "string", description: "The exact text to replace; must occur exactly once." },
        new_text: { type: "string", description: "The text to put in its place." },
      },
      required: ["path", "old_text", "new_text"],
      additionalProperties: false,
    },
  },
  needsApproval: true,
  async prepare(args, { root }) {
    const path = await resolveInProject(root, stringArg(args, "path"));
    const oldText = stringArg(args, "old_text");
    const newText = stringArg(args, "new_text");
    const shown = displayPath(root, path);
    const apply = async (): Promise<string> =>
      replaceOnce(await readTextFile(path, shown, READ_FILE_BYTES), oldText, newText, shown);
    await apply();
    const summary = `${shown} (-${lineCount(oldText)} +${lineCount(newText)} lines)`;
    return {
      summary,
      async run() {
        // Applied to the file as it is now: it may have changed while the approval was pending.
        await Bun.write(path, await apply());
        return { ok: true, output: `Edited ${summary}.` };
      },
    };
  },
};

const shellTool: HarnessTool = {
  definition: {
    name: "shell",
    description:
      `Run a command in ${process.platform === "win32" ? "Windows PowerShell" : "sh"} in the project directory. ` +
      `Times out after ${SHELL_TIMEOUT_MS / 60_000} minutes; no input can be typed into it. Output is capped. ` +
      "Needs the user's approval.",
    parameters: {
      type: "object",
      properties: { command: { type: "string", description: "The command to run." } },
      required: ["command"],
      additionalProperties: false,
    },
  },
  needsApproval: true,
  async prepare(args, { root, signal }) {
    const command = stringArg(args, "command");
    if (command.trim() === "") throw new ToolError("command is empty.");
    const flat = command.replace(/\s+/g, " ").trim();
    return {
      summary: flat.length <= SUMMARY_CHARS ? flat : `${flat.slice(0, SUMMARY_CHARS)}…`,
      async run() {
        const result = await runShell(command, {
          cwd: root,
          signal,
          timeoutMs: SHELL_TIMEOUT_MS,
          outputLimit: SHELL_OUTPUT_CHARS,
        });
        const parts: string[] = [];
        if (result.stdout.trim() !== "") parts.push(result.stdout.trimEnd());
        if (result.stderr.trim() !== "") parts.push(`[stderr]\n${result.stderr.trimEnd()}`);
        if (result.timedOut) parts.push(`[Killed after ${SHELL_TIMEOUT_MS / 1000} seconds]`);
        else if (result.aborted) parts.push("[Stopped by the user]");
        else parts.push(`[Exit code ${result.exitCode}]`);
        return { ok: result.exitCode === 0, output: parts.join("\n") };
      },
    };
  },
};

export const TOOLS: readonly HarnessTool[] = [readTool, listTool, searchTool, writeTool, editTool, shellTool];
