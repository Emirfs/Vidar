import { lstat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

/** Auto-approval is only for ordinary project files. Links (including dangling links), hard-linked
 * files, hidden control directories and Windows aliases/streams stay on the manual approval path. */
export async function ordinaryProjectFile(root: string, path: string): Promise<boolean> {
  const rel = relative(root, path);
  if (!rel || isAbsolute(rel)) return false;
  const parts = rel.split(sep);
  if (
    parts.some(
      (p) =>
        p.startsWith(".") || /[:~]|[. ]$/.test(p) || /^(con|prn|aux|nul|(?:com|lpt)[1-9])(?:\.|$)/i.test(p),
    )
  )
    return false;
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) return false;
      if (index === parts.length - 1) return info.isFile() && info.nlink === 1;
      if (!info.isDirectory()) return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
  }
  return false;
}
