/**
 * The Markdown reader's file access: documents and the images they show, read from this machine's disk.
 * Only the owner may ask (team.ts), because a path can name any file the service can read.
 */
import { readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { extname } from "node:path";
import { type Ack, DOC_ASSET_MAX_BYTES, DOC_MAX_BYTES } from "@cockpit/protocol";
import { absolutePath } from "./projects.ts";
import { RequestError } from "./runs.ts";

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

/** The canonical path and stats of an existing file no larger than `limit`; refuses folders and devices. */
function existingFile(path: string, limit: number): { path: string; stats: Stats } {
  const given = absolutePath(path);
  let stats: Stats;
  try {
    stats = statSync(given);
  } catch {
    throw new RequestError(`No file at ${given}.`);
  }
  if (!stats.isFile()) throw new RequestError(`${given} is not a file.`);
  if (stats.size > limit) throw new RequestError(`${given} is larger than ${limit / 1024 / 1024} MB.`);
  return { path: realpathSync.native(given), stats };
}

/** A document for the reader: its canonical path, its text (UTF-8, without a byte order mark) and when it changed. */
export function readDoc(path: string): NonNullable<Ack["doc"]> {
  const file = existingFile(path, DOC_MAX_BYTES);
  return {
    path: file.path,
    text: readFileSync(file.path, "utf8").replace(/^\uFEFF/, ""),
    mtime: file.stats.mtime.toISOString(),
  };
}

/** An image a document shows, as a `data:` URL; any other kind of file is refused. */
export function readDocAsset(path: string): string {
  const mime = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!mime) throw new RequestError("Only png, jpg, gif, svg and webp images can be shown.");
  const file = existingFile(path, DOC_ASSET_MAX_BYTES);
  return `data:${mime};base64,${readFileSync(file.path).toString("base64")}`;
}
