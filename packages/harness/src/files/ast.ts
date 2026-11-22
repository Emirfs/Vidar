/**
 * Structural search with ast-grep: the pattern is code with `$NAME` holes, matched against syntax
 * trees instead of text, so `foo($A)` finds every call of foo whatever its argument and formatting.
 */
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { Lang, parseAsync, type SgNode } from "@ast-grep/napi";
import { displayPath, resolveInProject, ToolError } from "../paths.ts";
import { type HarnessTool, optionalPositiveInt, optionalString, stringArg } from "../tools.ts";
import { anchoredLine, decodeText, isBinary, splitLines, textTag } from "./text.ts";
import { globFilter, walkFiles } from "./walk.ts";

const AST_FILE_BYTES = 1024 * 1024;
const DEFAULT_MATCHES = 50;
const MAX_MATCHES = 200;
const OUTPUT_CHARS = 40_000;
const CAPTURE_CHARS = 120;
const PARSE_BATCH = 8;

const LANGUAGES: Record<string, Lang> = {
  typescript: Lang.TypeScript,
  tsx: Lang.Tsx,
  javascript: Lang.JavaScript,
  html: Lang.Html,
  css: Lang.Css,
};

const BY_EXTENSION: Record<string, Lang> = {
  ".ts": Lang.TypeScript,
  ".mts": Lang.TypeScript,
  ".cts": Lang.TypeScript,
  ".tsx": Lang.Tsx,
  ".js": Lang.JavaScript,
  ".jsx": Lang.JavaScript,
  ".mjs": Lang.JavaScript,
  ".cjs": Lang.JavaScript,
  ".html": Lang.Html,
  ".htm": Lang.Html,
  ".css": Lang.Css,
};

/** `$A`, `$$$ARGS` in the pattern; `$_` and `$$$` alone match without capturing. */
function metaVariables(pattern: string): { name: string; multiple: boolean }[] {
  const seen = new Map<string, boolean>();
  for (const match of pattern.matchAll(/(\$\$\$|\$)([A-Z][A-Z0-9_]*)/g)) {
    seen.set(match[2] ?? "", match[1] === "$$$");
  }
  return [...seen].map(([name, multiple]) => ({ name, multiple }));
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= CAPTURE_CHARS ? flat : `${flat.slice(0, CAPTURE_CHARS)}…`;
}

export const astGrepTool: HarnessTool = {
  definition: {
    name: "ast_grep",
    description: [
      "Structural code search: the pattern is a code snippet where $NAME matches any one node and $$$NAME any number of nodes (arguments, statements).",
      'Examples: "console.log($$$ARGS)", "useState($INIT)", "import { $$$NAMES } from \'react\'", "function $F($$$P) { $$$BODY }", "$X as any".',
      "Whitespace and formatting do not matter. The pattern must be valid code on its own.",
      "Languages by file extension: TypeScript (.ts .mts .cts), TSX (.tsx), JavaScript (.js .jsx .mjs .cjs), HTML, CSS. Honours .gitignore.",
      "Output: per file `path · tag T`, then the anchored line where each match starts (usable with edit) and the captured metavariables.",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", minLength: 1, description: "Code pattern with $METAVARIABLES." },
        path: { type: "string", description: "File or directory to search. Default: the project root." },
        lang: {
          type: "string",
          enum: Object.keys(LANGUAGES),
          description: "Only search files of this language (default: every supported file).",
        },
        glob: {
          type: "string",
          description: 'Only files matching this glob, e.g. "*.tsx" or "src/**/*.ts".',
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_MATCHES,
          description: `Most matches (default ${DEFAULT_MATCHES}).`,
        },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  async prepare(args, { root, signal }) {
    const pattern = stringArg(args, "pattern");
    const start = await resolveInProject(root, optionalString(args, "path") ?? ".");
    const langName = optionalString(args, "lang");
    const forced = langName === undefined ? undefined : LANGUAGES[langName];
    if (langName !== undefined && forced === undefined) {
      throw new ToolError(`lang must be one of ${Object.keys(LANGUAGES).join(", ")}.`);
    }
    const accepts = globFilter(optionalString(args, "glob"));
    const limit = Math.min(MAX_MATCHES, optionalPositiveInt(args, "limit") ?? DEFAULT_MATCHES);
    const variables = metaVariables(pattern);
    const shown = displayPath(root, start);
    return {
      summary: `${pattern} in ${shown}`,
      async run() {
        const info = await stat(start).catch(() => undefined);
        if (info === undefined) throw new ToolError(`${shown} does not exist.`);
        const candidates: { path: string; lang: Lang }[] = [];
        if (info.isDirectory()) {
          for await (const file of walkFiles(root, start, signal)) {
            const lang = BY_EXTENSION[extname(file.path).toLowerCase()];
            if (lang === undefined || (forced !== undefined && lang !== forced) || !accepts(file.rel))
              continue;
            candidates.push({ path: file.path, lang });
          }
        } else {
          const lang = forced ?? BY_EXTENSION[extname(start).toLowerCase()];
          if (lang === undefined) throw new ToolError(`${shown}: unknown language; set lang.`);
          candidates.push({ path: start, lang });
        }

        const blocks: string[] = [];
        let matches = 0;
        let size = 0;
        let capped = false;
        const searchOne = async ({ path, lang }: { path: string; lang: Lang }) => {
          const bytes = await Bun.file(path)
            .bytes()
            .catch(() => undefined);
          if (bytes === undefined || bytes.length > AST_FILE_BYTES || isBinary(bytes)) return undefined;
          const { text } = decodeText(bytes);
          let found: SgNode[];
          try {
            found = (await parseAsync(lang, text)).root().findAll(pattern);
          } catch (error) {
            throw new ToolError(`The pattern does not work for ${lang}: ${(error as Error).message}`);
          }
          return { path, text, found };
        };
        outer: for (let index = 0; index < candidates.length; index += PARSE_BATCH) {
          if (signal.aborted) throw new ToolError("The search was interrupted.");
          const results = await Promise.all(candidates.slice(index, index + PARSE_BATCH).map(searchOne));
          for (const result of results) {
            if (result === undefined || result.found.length === 0) continue;
            const lines = splitLines(result.text).lines;
            const block = [`${displayPath(root, result.path)} · tag ${textTag(result.text)}`];
            for (const node of result.found) {
              if (matches === limit) {
                capped = true;
                break;
              }
              matches++;
              const { start: from, end } = node.range();
              const span =
                end.line > from.line ? ` [match spans lines ${from.line + 1}-${end.line + 1}]` : "";
              block.push(`${anchoredLine(from.line + 1, lines[from.line] ?? "", ":", 300)}${span}`);
              const captures = variables
                .map(({ name, multiple }) => {
                  const text = multiple
                    ? node
                        .getMultipleMatches(name)
                        .map((part) => part.text())
                        .filter((part) => part.trim() !== ",")
                        .join(", ")
                    : node.getMatch(name)?.text();
                  return text === undefined ? undefined : `$${name} = ${oneLine(text)}`;
                })
                .filter((capture) => capture !== undefined);
              if (captures.length > 0) block.push(`  ${captures.join("  ")}`);
            }
            const joined = block.join("\n");
            if (size + joined.length > OUTPUT_CHARS && blocks.length > 0) {
              capped = true;
              break outer;
            }
            blocks.push(joined);
            size += joined.length;
            if (capped) break outer;
          }
        }
        if (matches === 0) {
          const scope =
            candidates.length === 0
              ? "No supported files to search."
              : `No matches in ${candidates.length} files.`;
          return {
            ok: true,
            output: `${scope} Check that the pattern is valid code in the file's language.`,
          };
        }
        const rows = [`[${matches} matches]`, ...blocks];
        if (capped) rows.push("[Stopped early; narrow the pattern, path or glob, or raise limit.]");
        return { ok: true, output: rows.join("\n") };
      },
    };
  },
};
