import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve, sep } from "node:path";
import type { Project } from "@vidar/protocol";
import { setting } from "./paths.ts";
import { RequestError } from "./runs.ts";

/**
 * Folders searched for git repositories to suggest as projects: `VIDAR_PROJECT_ROOTS`
 * (separated like PATH), else `~/GitHub`.
 */
export function projectRoots(): string[] {
  const configured = setting("PROJECT_ROOTS");
  if (configured) return configured.split(delimiter).filter(Boolean);
  return [join(homedir(), "GitHub")];
}

/** Git repositories at most `depth` levels below each root. Unreadable folders are skipped. */
export function findRepositories(roots: readonly string[], depth = 2): string[] {
  const found: string[] = [];
  const walk = (dir: string, level: number) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    if (entries.includes(".git")) {
      found.push(dir);
      return;
    }
    if (level >= depth) return;
    for (const entry of entries) {
      if (entry.startsWith(".") || entry === "node_modules") continue;
      const child = join(dir, entry);
      try {
        if (statSync(child).isDirectory()) walk(child, level + 1);
      } catch {}
    }
  };
  for (const root of roots) if (existsSync(root)) walk(realpathSync.native(resolve(root)), 0);
  return found.sort((a, b) => a.localeCompare(b));
}

/** Comparison key for folder paths: Windows paths are case-insensitive, elsewhere two spellings are two folders. */
export const pathKey = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);

/** An absolute path; a leading `~` stands for the home folder. */
export function absolutePath(path: string): string {
  const trimmed = path.trim();
  return resolve(/^~(?=$|[\\/])/.test(trimmed) ? homedir() + trimmed.slice(1) : trimmed);
}

/**
 * The canonical path of an existing folder; `~` stands for the home folder. The OS's own spelling
 * resolves Windows 8.3 short names (EMIR~1.SAR) and symlinks, so one folder has one path.
 */
export function resolveFolder(path: string): string {
  const given = absolutePath(path);
  if (!existsSync(given) || !statSync(given).isDirectory()) throw new RequestError(`No folder at ${given}.`);
  return realpathSync.native(given);
}

/** A file's canonical path, as `resolveFolder` gives a folder's; refused when there is no such file. */
export function resolveFile(path: string): string {
  const given = absolutePath(path);
  if (!existsSync(given) || !statSync(given).isFile()) throw new RequestError(`No file at ${given}.`);
  return realpathSync.native(given);
}

/** The project whose folder is `cwd` or holds it; the deepest one when projects are nested. */
export function projectFor(cwd: string, projects: readonly Project[]): Project | undefined {
  const key = pathKey(cwd);
  let best: Project | undefined;
  for (const project of projects) {
    const root = pathKey(project.path);
    const inside = key === root || key.startsWith(root.endsWith(sep) ? root : root + sep);
    if (inside && (best === undefined || project.path.length > best.path.length)) best = project;
  }
  return best;
}

export function newProject(path: string, existing: readonly Project[]): Project {
  const full = resolveFolder(path);
  if (existing.some((p) => pathKey(p.path) === pathKey(full)))
    throw new RequestError("This folder is already a project.");
  return { id: crypto.randomUUID(), name: basename(full), path: full, addedAt: new Date().toISOString() };
}
