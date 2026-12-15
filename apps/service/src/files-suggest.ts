/**
 * The composer's @ list of files (`files_suggest`): a bounded walk of a folder, shallow folders first, that
 * keeps the files whose path matches what was typed after the @. Version control and generated folders are
 * skipped, so a project's own files come up rather than its dependencies.
 */
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { FILES_SUGGEST_LIMIT } from "@vidar/protocol";

/** Folders never walked into: version control, dependencies, build output and caches. */
const SKIPPED: Record<string, true> = {
  ".git": true,
  ".hg": true,
  ".svn": true,
  node_modules: true,
  ".venv": true,
  venv: true,
  __pycache__: true,
  dist: true,
  build: true,
  target: true,
  ".next": true,
  ".turbo": true,
  ".cache": true,
  coverage: true,
};

/** At most this many folder entries are looked at, so a home folder answers as fast as a project. */
export const FILES_WALK_LIMIT = 20_000;
/** Folders deeper than this are not walked into. */
const MAX_DEPTH = 12;

/** How well `path` (lower case, `/`) matches `query` (lower case): 0 best, undefined not at all. */
function score(path: string, query: string): number | undefined {
  if (query === "") return 0;
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (name.startsWith(query)) return 0;
  if (name.includes(query)) return 1;
  if (path.includes(query)) return 2;
  // The typed letters in order, with gaps between them (`mqlink` finds `main/mqtt_link.c`).
  let at = 0;
  for (const char of path) if (char === query[at]) at++;
  return at === query.length ? 3 : undefined;
}

/**
 * Files under `root` whose path relative to it matches `query`, best first (a name that starts with the
 * query, then one that holds it, then a path, then the letters in order; shorter paths first within each),
 * at most `limit`, having looked at no more than `budget` folder entries. Paths use `/`. Unreadable folders are passed over.
 */
export async function suggestFiles(
  root: string,
  query: string,
  { limit = FILES_SUGGEST_LIMIT, budget = FILES_WALK_LIMIT }: { limit?: number; budget?: number } = {},
): Promise<string[]> {
  const wanted = query.trim().toLowerCase().replaceAll("\\", "/");
  const found: { path: string; score: number }[] = [];
  let folders: { rel: string; depth: number }[] = [{ rel: "", depth: 0 }];
  let seen = 0;
  // Breadth first: a whole level is read before the next, so shallow files win when the budget runs out.
  while (folders.length > 0 && seen < budget) {
    const next: typeof folders = [];
    for (const folder of folders) {
      if (seen >= budget) break;
      let entries: Dirent[];
      try {
        entries = await readdir(folder.rel ? `${root}/${folder.rel}` : root, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (++seen > budget) break;
        const rel = folder.rel ? `${folder.rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!Object.hasOwn(SKIPPED, entry.name) && folder.depth < MAX_DEPTH)
            next.push({ rel, depth: folder.depth + 1 });
        } else if (entry.isFile()) {
          const matched = score(rel.toLowerCase(), wanted);
          if (matched !== undefined) found.push({ path: rel, score: matched });
        }
      }
    }
    folders = next;
  }
  return found
    .sort((a, b) => a.score - b.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((file) => file.path);
}
