import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";
import type { Project } from "@cockpit/protocol";
import { RequestError } from "./runs.ts";

/**
 * Folders searched for git repositories to suggest as projects: `COCKPIT_PROJECT_ROOTS`
 * (separated like PATH), else `~/GitHub`.
 */
export function projectRoots(): string[] {
  const configured = process.env.COCKPIT_PROJECT_ROOTS;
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

export function newProject(path: string, existing: readonly Project[]): Project {
  const given = resolve(path.trim());
  if (!existsSync(given) || !statSync(given).isDirectory()) throw new RequestError(`No folder at ${given}.`);
  // The OS's own spelling: resolves Windows 8.3 short names (EMIR~1.SAR) and symlinks, so one folder is one project.
  const full = realpathSync.native(given);
  if (existing.some((p) => pathKey(p.path) === pathKey(full)))
    throw new RequestError("This folder is already a project.");
  return { id: crypto.randomUUID(), name: basename(full), path: full, addedAt: new Date().toISOString() };
}
