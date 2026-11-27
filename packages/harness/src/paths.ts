import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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

/** `input` as an absolute path: `~` is the user's home, anything else relative to `cwd`. */
export function absolutePath(cwd: string, input: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) return join(homedir(), input.slice(2));
  return resolve(cwd, input);
}

/** Where a tool's paths may lead: the session's working directory, and whether paths must stay inside it. */
export interface PathScope {
  /** Canonical absolute working directory: relative paths start here. */
  root: string;
  /**
   * Paths must stay inside `root`: a consultation from another computer reads only its folder. The user's
   * own chats and runs are not confined; they reach every path the service's user can.
   */
  confined?: boolean;
}

/**
 * Resolves a path the model gave against the working directory. A confined scope refuses anything outside
 * it, both lexically (`..`, other drives) and through symbolic links or junctions inside the folder.
 */
export async function resolvePath({ root, confined }: PathScope, input: string): Promise<string> {
  const absolute = absolutePath(root, input);
  if (!confined) return absolute;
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

/**
 * The path as the model and the user should see it: relative to the working directory with forward
 * slashes, or the whole absolute path when it lies elsewhere.
 */
export function displayPath(root: string, absolute: string): string {
  if (!isInside(root, absolute)) return absolute.split(sep).join("/");
  const rel = relative(root, absolute);
  return rel === "" ? "." : rel.split(sep).join("/");
}
