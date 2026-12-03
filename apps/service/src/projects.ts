import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, resolve, sep } from "node:path";
import type { Project } from "@vidar/protocol";
import { setting } from "./paths.ts";
import { RequestError } from "./runs.ts";

/**
 * Folders searched for git repositories to suggest, from `VIDAR_PROJECT_ROOTS` (separated like PATH).
 * Undefined when it is not set: the scanner then walks every local disk (`defaultScanRoots`).
 */
export function configuredProjectRoots(): string[] | undefined {
  const configured = setting("PROJECT_ROOTS");
  return configured ? configured.split(delimiter).filter(Boolean) : undefined;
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
