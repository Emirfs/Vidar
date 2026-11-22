/**
 * A table of contents for a large file: the lines where top-level declarations (or headings) start.
 * Plain line patterns per language family, no parser: good enough to pick which range to read next.
 */
import { extname } from "node:path";

const JS_LIKE =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|interface|type|enum|const|let|var|namespace|module)\b/;

const PATTERNS: Record<string, RegExp> = {
  js: JS_LIKE,
  py: /^(?:async\s+)?(?:def|class)\s|^ {4}(?:async\s+)?def\s/,
  rs: /^\s{0,4}(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|impl|mod|type|const|static|macro_rules!)\b/,
  go: /^(?:func|type|var|const)\b/,
  md: /^#{1,6}\s/,
  json: /^ {0,2}"[^"]+"\s*:/,
  config: /^\[[^\]]+\]\s*$|^[A-Za-z_][\w.-]*\s*[:=]/,
  css: /^[^\s{}/*][^{]*\{\s*$|^@/,
};

const FAMILY: Record<string, string> = {
  ".ts": "js",
  ".tsx": "js",
  ".mts": "js",
  ".cts": "js",
  ".js": "js",
  ".jsx": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".py": "py",
  ".rs": "rs",
  ".go": "go",
  ".md": "md",
  ".mdx": "md",
  ".json": "json",
  ".jsonc": "json",
  ".toml": "config",
  ".yaml": "config",
  ".yml": "config",
  ".ini": "config",
  ".css": "css",
  ".scss": "css",
};

/**
 * Other code: a non-indented line that is not a brace, a comment or a preprocessor line usually starts
 * a declaration (C, C#, Java, Kotlin, Swift, shell functions, SQL statements…).
 */
const GENERIC = /^(?![\s})\]]|\/\/|\/\*|\*|#(?!!)|--|<\/)\S.{2,}/;

/** 1-based numbers of the outline's lines. */
export function outlineLines(path: string, lines: readonly string[]): number[] {
  const family = FAMILY[extname(path).toLowerCase()] ?? "";
  const pattern = PATTERNS[family] ?? GENERIC;
  const found: number[] = [];
  let inFence = false;
  for (const [index, line] of lines.entries()) {
    // Markdown code blocks hold "# comments" that are not headings.
    if (family === "md" && line.startsWith("```")) inFence = !inFence;
    if (inFence) continue;
    if (pattern.test(line)) found.push(index + 1);
  }
  return found;
}
