/**
 * Just enough of the ZIP and tar formats to list an archive and pull one member out of it, so read can
 * look inside `.zip`, `.jar`, `.tar` and `.tar.gz` files without unpacking them to disk.
 */
import { gunzipSync, inflateRawSync } from "node:zlib";
import { ToolError } from "../paths.ts";
import { hasMagic } from "./text.ts";

/** Upper bound on what one archive (or a gzip around a tar) may expand to in memory. */
const EXPANDED_BYTES = 256 * 1024 * 1024;

export interface ArchiveEntry {
  name: string;
  size: number;
  isDirectory: boolean;
}

export interface Archive {
  kind: "ZIP" | "tar";
  entries: ArchiveEntry[];
  /** The member's bytes; undefined when there is no file of that name. */
  read(name: string): Uint8Array | undefined;
}

const ZIP_LOCAL = [0x50, 0x4b, 0x03, 0x04];
const ZIP_EMPTY = [0x50, 0x4b, 0x05, 0x06];
const GZIP = [0x1f, 0x8b];
const USTAR = [0x75, 0x73, 0x74, 0x61, 0x72];

/** The archive inside these bytes, or undefined when they are not a ZIP or tar (optionally gzipped). */
export function openArchive(bytes: Uint8Array): Archive | undefined {
  if (hasMagic(bytes, ZIP_LOCAL) || hasMagic(bytes, ZIP_EMPTY)) return openZip(bytes);
  if (hasMagic(bytes, GZIP)) {
    let inner: Uint8Array;
    try {
      inner = gunzipSync(bytes, { maxOutputLength: EXPANDED_BYTES });
    } catch {
      return undefined;
    }
    return hasMagic(inner, USTAR, 257) ? openTar(inner) : undefined;
  }
  return hasMagic(bytes, USTAR, 257) ? openTar(bytes) : undefined;
}

const utf8 = new TextDecoder();

function openZip(bytes: Uint8Array): Archive {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end-of-central-directory record sits in the last 22 bytes plus an optional comment of up to 64 KB.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end === -1) throw new ToolError("The ZIP archive is damaged: its central directory is missing.");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff) {
    throw new ToolError("This is a ZIP64 archive (over 4 GB or 65535 entries), which read does not support.");
  }
  const members = new Map<string, { method: number; flags: number; compressed: number; local: number }>();
  const entries: ArchiveEntry[] = [];
  for (let index = 0; index < count; index++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) {
      throw new ToolError("The ZIP archive is damaged: a central directory entry is broken.");
    }
    const nameLength = view.getUint16(at + 28, true);
    const name = utf8.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const size = view.getUint32(at + 24, true);
    const isDirectory = name.endsWith("/");
    entries.push({ name, size, isDirectory });
    if (!isDirectory) {
      members.set(name, {
        flags: view.getUint16(at + 8, true),
        method: view.getUint16(at + 10, true),
        compressed: view.getUint32(at + 20, true),
        local: view.getUint32(at + 42, true),
      });
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return {
    kind: "ZIP",
    entries,
    read(name) {
      const member = members.get(name);
      if (member === undefined) return undefined;
      if ((member.flags & 1) !== 0) throw new ToolError(`${name} is encrypted inside the archive.`);
      const local = member.local;
      if (view.getUint32(local, true) !== 0x04034b50) {
        throw new ToolError(`The ZIP archive is damaged: the entry for ${name} is broken.`);
      }
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + member.compressed);
      if (member.method === 0) return data;
      if (member.method === 8) return inflateRawSync(data, { maxOutputLength: EXPANDED_BYTES });
      throw new ToolError(`${name} uses ZIP compression method ${member.method}, which read cannot unpack.`);
    },
  };
}

function tarString(bytes: Uint8Array, from: number, length: number): string {
  const field = bytes.subarray(from, from + length);
  const nul = field.indexOf(0);
  return utf8.decode(nul === -1 ? field : field.subarray(0, nul));
}

function tarSize(bytes: Uint8Array, from: number): number {
  // Sizes over 8 GB switch to base-256 with the high bit set; anything else is octal text.
  if (((bytes[from] ?? 0) & 0x80) !== 0) {
    let size = 0;
    for (let index = from + 1; index < from + 12; index++) size = size * 256 + (bytes[index] ?? 0);
    return size;
  }
  return Number.parseInt(tarString(bytes, from, 12).trim() || "0", 8);
}

function openTar(bytes: Uint8Array): Archive {
  const files = new Map<string, Uint8Array>();
  const entries: ArchiveEntry[] = [];
  let longName: string | undefined;
  for (let at = 0; at + 512 <= bytes.length; ) {
    if (bytes[at] === 0) break; // the archive ends with zero blocks
    const header = at;
    const size = tarSize(bytes, header + 124);
    const type = String.fromCharCode(bytes[header + 156] ?? 0);
    const data = bytes.subarray(header + 512, header + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = tarString(data, 0, data.length);
      continue;
    }
    if (type === "x") {
      longName = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(utf8.decode(data))?.[1] ?? longName;
      continue;
    }
    if (type === "g") continue;
    // Only POSIX ustar ("ustar\0") keeps a path prefix at 345; GNU tar uses that field for other things.
    const prefix = bytes[header + 262] === 0 ? tarString(bytes, header + 345, 155) : "";
    const shortName = tarString(bytes, header, 100);
    const name = longName ?? (prefix === "" ? shortName : `${prefix}/${shortName}`);
    longName = undefined;
    const isDirectory = type === "5" || name.endsWith("/");
    entries.push({ name, size: isDirectory ? 0 : size, isDirectory });
    if (type === "0" || type === "\0" || type === "7") files.set(name, data);
  }
  return { kind: "tar", entries, read: (name) => files.get(name) };
}
