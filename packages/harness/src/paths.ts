import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** A failure the model should see and can act on; the loop turns it into an error tool result. */
export class ToolError extends Error {}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Real path of `path`, resolving links through its nearest existing ancestor (the rest may not exist yet). */
async function realPathOfNearest(path: string): Promise<string> {
  const missing: string[] = [];
  let current = path;
  while (true) {
    try {
      return resolve(await realpath(current), ...missing.reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = dirname(current);
      if (parent === current) return path;
      missing.push(basename(current));
      current = parent;
    }
  }
}

/**
 * Resolves a path the model gave against the project directory. Refuses anything outside it, both
 * lexically (`..`, other drives) and through symbolic links or junctions inside the project.
 */
export async function resolveInProject(root: string, input: string): Promise<string> {
  const absolute = resolve(root, input);
  if (!isInside(root, absolute)) {
    throw new ToolError(
      `"${input}" is outside the project directory (${root}). Only paths inside the project are allowed.`,
    );
  }
  const real = await realPathOfNearest(absolute);
  if (!isInside(await realPathOfNearest(root), real)) {
    throw new ToolError(
      `"${input}" leads outside the project directory through a link. Only paths inside the project are allowed.`,
    );
  }
  return absolute;
}

/** The path as the model and the user should see it: relative to the project, with forward slashes. */
export function displayPath(root: string, absolute: string): string {
  const rel = relative(root, absolute);
  return rel === "" ? "." : rel.split(sep).join("/");
}
