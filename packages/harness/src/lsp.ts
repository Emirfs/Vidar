/**
 * The `lsp` tool: asks a language server about the project's code (definition, references, hover, document
 * symbols, diagnostics). Servers come from PATH, one per (folder, language), started on first use, reused,
 * and shut down after a few idle minutes or when the service exits.
 */
import { stat } from "node:fs/promises";
import { extname, isAbsolute } from "node:path";
import { type Diagnostic, LspClient, LspError, type Position, type Range, uriToPath } from "./lsp-client.ts";
import { displayPath, resolveInProject, ToolError } from "./paths.ts";
import type { HarnessTool } from "./tools.ts";

const IDLE_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 45_000;
const DIAGNOSTICS_WAIT_MS = 10_000;
const MAX_LOCATIONS = 200;
const MAX_SYMBOL_LINES = 500;
const OUTPUT_CHARS = 30_000;
const LINE_CHARS = 200;

export interface LanguageServer {
  /** The language as people say it, e.g. "TypeScript". */
  language: string;
  /** File extension (lowercase, with the dot) → LSP language id. */
  extensions: Record<string, string>;
  /** Candidate commands, tried in order; the first whose program is on PATH is used. */
  commands: string[][];
  /** How to get one, for the message when none is installed. */
  install: string;
  initializationOptions?: unknown;
}

export const LANGUAGE_SERVERS: readonly LanguageServer[] = [
  {
    language: "TypeScript/JavaScript",
    extensions: {
      ".ts": "typescript",
      ".mts": "typescript",
      ".cts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".jsx": "javascriptreact",
    },
    commands: [["typescript-language-server", "--stdio"]],
    install: "npm install -g typescript-language-server typescript",
  },
  {
    language: "Python",
    extensions: { ".py": "python", ".pyi": "python" },
    commands: [["pyright-langserver", "--stdio"], ["basedpyright-langserver", "--stdio"], ["pylsp"]],
    install: "npm install -g pyright (or pip install python-lsp-server)",
  },
  {
    language: "Rust",
    extensions: { ".rs": "rust" },
    commands: [["rust-analyzer"]],
    install: "rustup component add rust-analyzer",
    // Build scripts and proc macros are project code; a read-only tool must not run them.
    initializationOptions: {
      cargo: { buildScripts: { enable: false } },
      procMacro: { enable: false },
      checkOnSave: false,
    },
  },
  {
    language: "Go",
    extensions: { ".go": "go" },
    commands: [["gopls"]],
    install: "go install golang.org/x/tools/gopls@latest",
  },
  {
    language: "C/C++",
    extensions: {
      ".c": "c",
      ".h": "c",
      ".cc": "cpp",
      ".cpp": "cpp",
      ".cxx": "cpp",
      ".hpp": "cpp",
      ".hh": "cpp",
    },
    commands: [["clangd"]],
    install: "install clangd (LLVM) and put it on PATH",
  },
];

const ACTIONS = ["definition", "references", "hover", "symbols", "diagnostics"] as const;
type Action = (typeof ACTIONS)[number];

const SYMBOL_KINDS = [
  "",
  "file",
  "module",
  "namespace",
  "package",
  "class",
  "method",
  "property",
  "field",
  "constructor",
  "enum",
  "interface",
  "function",
  "variable",
  "constant",
  "string",
  "number",
  "boolean",
  "array",
  "object",
  "key",
  "null",
  "enum member",
  "struct",
  "event",
  "operator",
  "type parameter",
];
const SEVERITIES = ["", "error", "warning", "info", "hint"];

/** The command for `server` on this machine, or `undefined` when none of its candidates is on PATH. */
function findCommand(server: LanguageServer): string[] | undefined {
  for (const [program = "", ...args] of server.commands) {
    const found = isAbsolute(program) ? program : Bun.which(program);
    if (found) return [found, ...args];
  }
  return undefined;
}

interface PoolEntry {
  client: Promise<LspClient>;
  users: number;
  idle?: Timer;
}

/** Running servers, keyed by language and folder; each ends after `idleMs` without use. */
export class LspPool {
  private readonly entries = new Map<string, PoolEntry>();
  private exitHookInstalled = false;

  constructor(private readonly idleMs = IDLE_MS) {}

  /** Runs `use` with the server for (`server`, `root`), starting it if needed. */
  async with<T>(
    server: LanguageServer,
    command: string[],
    root: string,
    use: (client: LspClient) => Promise<T>,
  ) {
    const key = `${server.language}\0${root}`;
    let entry = this.entries.get(key);
    if (entry === undefined) {
      this.installExitHook();
      const created: PoolEntry = {
        users: 0,
        client: LspClient.start({ command, root, initializationOptions: server.initializationOptions }),
      };
      entry = created;
      this.entries.set(key, created);
      created.client.then(
        (client) =>
          client.exited.then(() => {
            if (this.entries.get(key) === created) this.entries.delete(key);
          }),
        () => {
          if (this.entries.get(key) === created) this.entries.delete(key);
        },
      );
    }
    clearTimeout(entry.idle);
    entry.users++;
    try {
      return await use(await entry.client);
    } finally {
      const used = entry;
      used.users--;
      if (used.users === 0 && this.entries.get(key) === used) {
        used.idle = setTimeout(() => {
          this.entries.delete(key);
          void used.client.then((client) => client.shutdown()).catch(() => undefined);
        }, this.idleMs);
        used.idle.unref();
      }
    }
  }

  /** Shuts every server down. */
  async close(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(
      entries.map(async (entry) => {
        clearTimeout(entry.idle);
        await entry.client.then((client) => client.shutdown()).catch(() => undefined);
      }),
    );
  }

  private installExitHook(): void {
    if (this.exitHookInstalled) return;
    this.exitHookInstalled = true;
    // Servers also watch our process id (sent in `initialize`), but not all of them do.
    process.once("exit", () => {
      for (const entry of this.entries.values()) {
        void entry.client.then((client) => client.kill()).catch(() => undefined);
      }
    });
  }
}

/** `src/app.ts:12:5` → path, line, column (1-based). Drive letters (`C:/...`) are kept in the path. */
export function parseTarget(target: string): { path: string; line?: number; column?: number } {
  const match = /^(.*?)(?::(\d+)(?::(\d+))?)?$/.exec(target.trim());
  const path = match?.[1] ?? target;
  const line = match?.[2] === undefined ? undefined : Number(match[2]);
  const column = match?.[3] === undefined ? undefined : Number(match[3]);
  return { path, line, column };
}

interface FlatSymbol {
  name: string;
  qualified: string;
  kind: number;
  detail?: string;
  depth: number;
  /** Where the name itself starts. */
  at: Position;
  line: number;
}

type DocumentSymbol = {
  name: string;
  detail?: string;
  kind: number;
  range: Range;
  selectionRange: Range;
  children?: DocumentSymbol[];
};
type SymbolInformation = {
  name: string;
  kind: number;
  containerName?: string;
  location: { uri: string; range: Range };
};

/** Flattens both shapes of a `documentSymbol` answer into one list in document order. */
function flattenSymbols(answer: unknown): FlatSymbol[] {
  if (!Array.isArray(answer)) return [];
  const out: FlatSymbol[] = [];
  const walk = (symbols: DocumentSymbol[], prefix: string, depth: number): void => {
    for (const symbol of symbols) {
      const qualified = prefix === "" ? symbol.name : `${prefix}.${symbol.name}`;
      out.push({
        name: symbol.name,
        qualified,
        kind: symbol.kind,
        detail: symbol.detail,
        depth,
        at: symbol.selectionRange.start,
        line: symbol.range.start.line,
      });
      if (symbol.children) walk(symbol.children, qualified, depth + 1);
    }
  };
  if (answer.length > 0 && "location" in (answer[0] as object)) {
    for (const symbol of answer as SymbolInformation[]) {
      const container = symbol.containerName ?? "";
      out.push({
        name: symbol.name,
        qualified: container === "" ? symbol.name : `${container}.${symbol.name}`,
        kind: symbol.kind,
        depth: 0,
        at: symbol.location.range.start,
        line: symbol.location.range.start.line,
      });
    }
    return out;
  }
  walk(answer as DocumentSymbol[], "", 0);
  return out;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Column of `word` in `line` as a whole word, else as any substring, else -1. */
function findWord(line: string, word: string): number {
  const whole = new RegExp(`(?<![\\w$])${escapeRegExp(word)}(?![\\w$])`).exec(line);
  return whole?.index ?? line.indexOf(word);
}

function clipLine(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= LINE_CHARS ? trimmed : `${trimmed.slice(0, LINE_CHARS)}…`;
}

function capOutput(text: string): string {
  return text.length <= OUTPUT_CHARS
    ? text
    : `${text.slice(0, OUTPUT_CHARS)}\n… [output cut at ${OUTPUT_CHARS} characters]`;
}

/** Reads lines of files that results point at, each file once per call. */
class LineReader {
  private readonly files = new Map<string, Promise<string[] | undefined>>();

  async line(path: string, index: number): Promise<string> {
    let lines = this.files.get(path);
    if (lines === undefined) {
      lines = Bun.file(path)
        .text()
        .then((text) => text.split(/\r?\n/))
        .catch(() => undefined);
      this.files.set(path, lines);
    }
    return (await lines)?.[index] ?? "";
  }
}

function hoverText(contents: unknown): string {
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents))
    return contents
      .map(hoverText)
      .filter((part) => part !== "")
      .join("\n\n");
  if (contents !== null && typeof contents === "object" && "value" in contents) {
    const { value } = contents;
    if (typeof value !== "string") return "";
    // MarkedString `{language, value}` is code; MarkupContent `{kind, value}` is already Markdown or text.
    if ("language" in contents && typeof contents.language === "string") {
      return `\`\`\`${contents.language}\n${value}\n\`\`\``;
    }
    return value;
  }
  return "";
}

/** `{uri, range}` or `{targetUri, targetSelectionRange}` (LocationLink) → one shape. */
function toLocations(answer: unknown): { uri: string; range: Range }[] {
  const items = Array.isArray(answer) ? answer : answer === null || answer === undefined ? [] : [answer];
  return items.flatMap((item) => {
    const link = item as { targetUri?: string; targetSelectionRange?: Range; uri?: string; range?: Range };
    if (link.targetUri !== undefined && link.targetSelectionRange !== undefined) {
      return [{ uri: link.targetUri, range: link.targetSelectionRange }];
    }
    return link.uri !== undefined && link.range !== undefined ? [{ uri: link.uri, range: link.range }] : [];
  });
}

export function createLspTool(
  options: { servers?: readonly LanguageServer[]; pool?: LspPool } = {},
): HarnessTool {
  const servers = options.servers ?? LANGUAGE_SERVERS;
  const pool = options.pool ?? new LspPool();
  const supported = [...new Set(servers.flatMap((server) => Object.keys(server.extensions)))].join(" ");

  return {
    definition: {
      name: "lsp",
      description:
        "Ask a language server about code in the project: definition, references, hover (type and docs), " +
        "symbols (outline of a file) or diagnostics (errors and warnings of a file). Give the position as " +
        'path:line:column (1-based), or give a path and a symbol name, e.g. path "src/app.ts" symbol ' +
        `"startServer". Works for ${supported} when a matching server is installed.`,
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...ACTIONS], description: "What to ask." },
          path: {
            type: "string",
            minLength: 1,
            description: "File, relative to the project, optionally with :line or :line:column (1-based).",
          },
          symbol: {
            type: "string",
            description:
              "Name to look up when no column is given: a symbol declared in the file (Class.method works), " +
              "or any word on the given line.",
          },
        },
        required: ["action", "path"],
        additionalProperties: false,
      },
    },
    needsApproval: false,
    async prepare(args, { root, signal }) {
      const action = args.action as Action;
      if (!ACTIONS.includes(action)) throw new ToolError(`action must be one of ${ACTIONS.join(", ")}.`);
      const target = parseTarget(typeof args.path === "string" ? args.path : "");
      const symbol =
        typeof args.symbol === "string" && args.symbol.trim() !== "" ? args.symbol.trim() : undefined;
      const path = await resolveInProject(root, target.path);
      const shown = displayPath(root, path);
      const info = await stat(path).catch(() => undefined);
      if (info === undefined) throw new ToolError(`${shown} does not exist.`);
      if (info.isDirectory()) throw new ToolError(`${shown} is a directory; lsp works on one file.`);
      const extension = extname(path).toLowerCase();
      const server = servers.find((candidate) => candidate.extensions[extension] !== undefined);
      if (server === undefined) {
        throw new ToolError(
          `No language server is set up for ${extension || "files without an extension"}. Supported: ${supported}.`,
        );
      }
      const command = findCommand(server);
      if (command === undefined) {
        const names = server.commands.map((candidate) => candidate[0]).join(", ");
        throw new ToolError(
          `No ${server.language} language server is installed (looked on PATH for ${names}). ` +
            `The user can install one: ${server.install}. Until then use read and search.`,
        );
      }
      const needsPosition = action === "definition" || action === "references" || action === "hover";
      if (needsPosition && target.line === undefined && symbol === undefined) {
        throw new ToolError(`${action} needs a position: path:line:column, or a symbol name.`);
      }
      const languageId = server.extensions[extension] ?? "plaintext";
      const where =
        target.line === undefined
          ? ""
          : `:${target.line}${target.column === undefined ? "" : `:${target.column}`}`;

      return {
        summary: `${action} ${shown}${where}${symbol === undefined ? "" : ` ${symbol}`}`,
        async run() {
          try {
            return await pool.with(server, command, root, async (client) => {
              const uri = await client.sync(path, languageId);
              const text = client.text(uri) ?? "";
              const lines = new LineReader();
              const showLocation = async (location: { uri: string; range: Range }): Promise<string> => {
                const file = uriToPath(location.uri);
                const inside = displayPath(root, file);
                const name =
                  inside.startsWith("../") || isAbsolute(inside) ? file.replaceAll("\\", "/") : inside;
                const { line, character } = location.range.start;
                return `${name}:${line + 1}:${character + 1}: ${clipLine(await lines.line(file, line))}`;
              };
              const request = (method: string, params: object): Promise<unknown> =>
                client.request(
                  method,
                  { textDocument: { uri }, ...params },
                  { signal, timeoutMs: REQUEST_TIMEOUT_MS },
                );

              if (action === "diagnostics") {
                const found = await client.diagnosticsFor(uri, DIAGNOSTICS_WAIT_MS, signal);
                if (found === undefined) {
                  return {
                    ok: true,
                    output:
                      `The ${server.language} server sent no diagnostics for ${shown} within ` +
                      `${DIAGNOSTICS_WAIT_MS / 1000} seconds; it may still be loading the project. Try again shortly.`,
                  };
                }
                if (found.length === 0) return { ok: true, output: `No problems reported in ${shown}.` };
                return { ok: true, output: capOutput(formatDiagnostics(shown, found)) };
              }

              const symbols = async (): Promise<FlatSymbol[]> =>
                flattenSymbols(await request("textDocument/documentSymbol", {}));

              if (action === "symbols") {
                const all = await symbols();
                if (all.length === 0) return { ok: true, output: `The server lists no symbols in ${shown}.` };
                const rows = all.slice(0, MAX_SYMBOL_LINES).map((entry) => {
                  const kind = SYMBOL_KINDS[entry.kind] ?? "symbol";
                  const detail = entry.detail ? `  ${clipLine(entry.detail)}` : "";
                  return `${"  ".repeat(entry.depth)}${kind} ${entry.name}${detail}  (line ${entry.line + 1})`;
                });
                if (all.length > MAX_SYMBOL_LINES)
                  rows.push(`[${all.length - MAX_SYMBOL_LINES} more symbols]`);
                return { ok: true, output: capOutput(rows.join("\n")) };
              }

              const position = await resolvePosition(text, shown, target, symbol, symbols);
              if (action === "hover") {
                const answer = (await request("textDocument/hover", { position })) as {
                  contents?: unknown;
                } | null;
                const shownText = hoverText(answer?.contents).trim();
                return {
                  ok: true,
                  output: shownText === "" ? "The server has nothing to show here." : capOutput(shownText),
                };
              }
              const found =
                action === "definition"
                  ? toLocations(await request("textDocument/definition", { position }))
                  : toLocations(
                      await request("textDocument/references", {
                        position,
                        context: { includeDeclaration: true },
                      }),
                    );
              if (found.length === 0) {
                return {
                  ok: true,
                  output: `No ${action === "definition" ? "definition" : "references"} found.`,
                };
              }
              const rows = await Promise.all(found.slice(0, MAX_LOCATIONS).map(showLocation));
              if (found.length > MAX_LOCATIONS) rows.push(`[${found.length - MAX_LOCATIONS} more locations]`);
              return { ok: true, output: capOutput(rows.join("\n")) };
            });
          } catch (error) {
            if (error instanceof LspError)
              throw new ToolError(`${server.language} language server: ${error.message}`);
            throw error;
          }
        },
      };
    },
  };
}

function formatDiagnostics(shown: string, diagnostics: Diagnostic[]): string {
  return [...diagnostics]
    .sort(
      (a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character,
    )
    .map((item) => {
      const { line, character } = item.range.start;
      const severity = SEVERITIES[item.severity ?? 1] ?? "error";
      const tag = [item.source, item.code].filter((part) => part !== undefined && part !== "").join(" ");
      const message = item.message.replace(/\r?\n/g, "\n    ");
      return `${shown}:${line + 1}:${character + 1} ${severity}${tag ? ` [${tag}]` : ""}: ${message}`;
    })
    .join("\n");
}

/** The LSP position (0-based) for a line/column target or a symbol name. */
async function resolvePosition(
  text: string,
  shown: string,
  target: { line?: number; column?: number },
  symbol: string | undefined,
  symbols: () => Promise<FlatSymbol[]>,
): Promise<Position> {
  const lines = text.split(/\r?\n/);
  if (target.line !== undefined) {
    const line = lines[target.line - 1];
    if (line === undefined)
      throw new ToolError(`${shown} has ${lines.length} lines; line ${target.line} does not exist.`);
    if (target.column !== undefined)
      return { line: target.line - 1, character: Math.min(target.column - 1, line.length) };
    if (symbol !== undefined) {
      const column = findWord(line, symbol);
      if (column === -1)
        throw new ToolError(`"${symbol}" does not appear on line ${target.line} of ${shown}.`);
      return { line: target.line - 1, character: column };
    }
    return { line: target.line - 1, character: line.length - line.trimStart().length };
  }
  const name = symbol ?? "";
  const all = await symbols();
  const declared =
    all.find((entry) => entry.qualified === name) ??
    all.find((entry) => entry.name === name) ??
    all.find((entry) => entry.qualified.endsWith(`.${name}`));
  if (declared !== undefined) {
    // SymbolInformation ranges start at the declaration, not the name; move onto the name.
    const line = lines[declared.at.line] ?? "";
    const column = line.indexOf(declared.name, declared.at.character);
    return { line: declared.at.line, character: column === -1 ? declared.at.character : column };
  }
  // Not declared here (an import, a call): its first use in the file.
  const word = name.split(".").pop() ?? name;
  for (const [index, line] of lines.entries()) {
    const column = findWord(line, word);
    if (column !== -1) return { line: index, character: column };
  }
  const known = all.slice(0, 30).map((entry) => entry.qualified);
  throw new ToolError(
    `"${name}" is not in ${shown}.${known.length > 0 ? ` Symbols there: ${known.join(", ")}.` : ""}`,
  );
}

export const lspTool: HarnessTool = createLspTool();
