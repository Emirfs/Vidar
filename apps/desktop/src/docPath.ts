/**
 * Paths of documents as the reader sees them: the service's paths, in its separator style (`\` on
 * Windows). Plain string work, because the UI has no file system of its own.
 */
const lastSeparator = (path: string) => Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));

/** A document's file name, its tab title. */
export const docName = (path: string): string => path.slice(lastSeparator(path) + 1) || path;

/** The folder a document is in. */
export const docFolder = (path: string): string => path.slice(0, Math.max(lastSeparator(path), 0)) || path;

/** A link or image path in a document, made absolute against the document's folder (in its separator style). */
export function resolveDocPath(docPath: string, target: string): string {
  const sep = docPath.includes("\\") ? "\\" : "/";
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // A stray `%` is part of the name.
  }
  const relative = decoded.replace(/[\\/]/g, sep);
  if (/^[a-z]:[\\/]/i.test(relative) || relative.startsWith(sep)) return relative;
  const parts = docFolder(docPath).split(sep);
  for (const part of relative.split(sep)) {
    if (part === "..") {
      if (parts.length > 1) parts.pop();
    } else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join(sep);
}
