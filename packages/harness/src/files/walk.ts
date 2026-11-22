/**
 * Walks the files of a project the way git sees them: `.gitignore` (and `.ignore`) files in every
 * directory apply to what is below them, `.git` and `node_modules` are never entered, and links are
 * not followed (they could lead outside the project or in circles).
 */
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const IGNORE_FILES = [".gitignore", ".ignore"];
const ALWAYS_SKIPPED: Record<string, true> = { ".git": true, node_modules: true };

interface IgnoreRule {
  /** Directory of the ignore file, relative to the walk's root, with a trailing "/" (or ""). */
  base: string;
  glob: Bun.Glob;
  negate: boolean;
  dirOnly: boolean;
  /** Contains a "/": matched against the path below `base`; otherwise against the name alone. */
  anchored: boolean;
}

/** One `.gitignore` file's rules; `base` is its directory relative to the root ("" or "dir/"). */
export function parseIgnoreFile(text: string, base: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, "");
    if (line === "" || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    if (line.startsWith("\\")) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes("/");
    if (anchored) line = line.replace(/^\//, "");
    if (line === "") continue;
    rules.push({ base, glob: new Bun.Glob(line), negate, dirOnly, anchored });
  }
  return rules;
}

/** Whether `rel` (relative to the root, forward slashes) is ignored; the last matching rule wins. */
export function isIgnored(rules: readonly IgnoreRule[], rel: string, isDirectory: boolean): boolean {
  let ignored = false;
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  for (const rule of rules) {
    if (rule.dirOnly && !isDirectory) continue;
    if (!rel.startsWith(rule.base)) continue;
    const subject = rule.anchored ? rel.slice(rule.base.length) : name;
    if (rule.glob.match(subject)) ignored = !rule.negate;
  }
  return ignored;
}

async function loadRules(dir: string, base: string): Promise<IgnoreRule[]> {
  const rules: IgnoreRule[] = [];
  for (const name of IGNORE_FILES) {
    const text = await readFile(join(dir, name), "utf8").catch(() => undefined);
    if (text !== undefined) rules.push(...parseIgnoreFile(text, base));
  }
  return rules;
}

export interface WalkedFile {
  path: string;
  /** Relative to the walk's start, forward slashes. */
  rel: string;
}

/**
 * Every file under `start` (a directory inside `root`) that the ignore files do not exclude, in a
 * stable order. The ignore files of `root` and of every directory between it and `start` apply too.
 */
export async function* walkFiles(
  root: string,
  start: string,
  signal: AbortSignal,
): AsyncGenerator<WalkedFile> {
  const startRel = relative(root, start).split(sep).join("/");
  const rules: IgnoreRule[] = [];
  let dir = root;
  let base = "";
  rules.push(...(await loadRules(root, "")));
  for (const part of startRel === "" ? [] : startRel.split("/")) {
    dir = join(dir, part);
    base += `${part}/`;
    rules.push(...(await loadRules(dir, base)));
  }
  const prefix = startRel === "" ? "" : `${startRel}/`;
  yield* walkDirectory(start, prefix, prefix.length, rules, signal);
}

async function* walkDirectory(
  dir: string,
  base: string,
  startLength: number,
  inherited: IgnoreRule[],
  signal: AbortSignal,
): AsyncGenerator<WalkedFile> {
  if (signal.aborted) return;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const hasIgnoreFile = entries.some((entry) => entry.isFile() && IGNORE_FILES.includes(entry.name));
  const rules =
    hasIgnoreFile && base.length > startLength ? [...inherited, ...(await loadRules(dir, base))] : inherited;
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const rel = base + entry.name;
    if (entry.isDirectory()) {
      if (ALWAYS_SKIPPED[entry.name] === true || isIgnored(rules, rel, true)) continue;
      yield* walkDirectory(join(dir, entry.name), `${rel}/`, startLength, rules, signal);
    } else if (entry.isFile() && !isIgnored(rules, rel, false)) {
      yield { path: join(dir, entry.name), rel: rel.slice(startLength) };
    }
  }
}

/**
 * A file-name filter: a pattern with a "/" is matched against the path relative to the search
 * directory, one without against the file name alone (so `*.ts` finds TypeScript files at any depth).
 */
export function globFilter(pattern: string | undefined): (rel: string) => boolean {
  if (pattern === undefined) return () => true;
  const glob = new Bun.Glob(pattern);
  if (pattern.includes("/")) return (rel) => glob.match(rel);
  return (rel) => glob.match(rel.slice(rel.lastIndexOf("/") + 1));
}
