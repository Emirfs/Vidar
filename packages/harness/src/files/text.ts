/**
 * The line model behind read, grep and edit: a text file split into lines with their own line endings,
 * a short hash per line (the anchor) and a hash of the whole file (the tag).
 */
import { stat } from "node:fs/promises";
import { ToolError } from "../paths.ts";

/** Text files larger than this are refused by read and edit; nobody edits a 10 MB file line by line. */
export const TEXT_FILE_BYTES = 10 * 1024 * 1024;
/** Lines longer than this are cut in tool output (minified code would flood the context otherwise). */
export const LINE_CHARS = 2000;

export interface TextLines {
  /** Line contents without their line ending. */
  lines: string[];
  /** The ending after each line: "\n", "\r\n", or "" for a last line without one. */
  eols: string[];
  /** The ending new lines get: the one most lines already use. */
  eol: "\n" | "\r\n";
}

export interface Snapshot extends TextLines {
  /** The decoded text, without a byte order mark. */
  text: string;
  /** The file started with a UTF-8 byte order mark; writes put it back. */
  bom: boolean;
  tag: string;
}

export function splitLines(text: string): TextLines {
  const lines: string[] = [];
  const eols: string[] = [];
  let crlf = 0;
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    if (newline === -1) {
      lines.push(text.slice(start));
      eols.push("");
      break;
    }
    if (newline > start && text.charCodeAt(newline - 1) === 13) {
      lines.push(text.slice(start, newline - 1));
      eols.push("\r\n");
      crlf++;
    } else {
      lines.push(text.slice(start, newline));
      eols.push("\n");
    }
    start = newline + 1;
  }
  const lf = eols.length - crlf - (eols.at(-1) === "" ? 1 : 0);
  return { lines, eols, eol: crlf > lf ? "\r\n" : "\n" };
}

export function joinLines({ lines, eols }: Pick<TextLines, "lines" | "eols">): string {
  let out = "";
  for (let index = 0; index < lines.length; index++) out += lines[index] + (eols[index] ?? "");
  return out;
}

/**
 * Three hex digits of the line's CRC-32. Short on purpose: it sits in front of every line the model
 * reads. It only has to tell "this line changed" apart from "same line", and the line number does the rest.
 */
export function lineHash(line: string): string {
  return (Bun.hash.crc32(line) & 0xfff).toString(16).padStart(3, "0");
}

/** The tag of a whole file's text: changes whenever any byte of it changes. */
export function textTag(text: string): string {
  return Bun.hash.crc32(text).toString(16).padStart(8, "0").slice(0, 6);
}

export function clipLine(line: string, limit = LINE_CHARS): string {
  return line.length <= limit ? line : `${line.slice(0, limit)}… [${line.length - limit} more characters]`;
}

/** `12#a3f:text`: the form read and grep show and edit's anchors refer to. */
export function anchoredLine(number: number, line: string, separator = ":", limit = LINE_CHARS): string {
  return `${number}#${lineHash(line)}${separator}${clipLine(line, limit)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Magic numbers of the binary formats an agent meets most; the rest is "binary data". */
const MAGIC: [string, number[], number][] = [
  ["PNG image", [0x89, 0x50, 0x4e, 0x47], 0],
  ["JPEG image", [0xff, 0xd8, 0xff], 0],
  ["GIF image", [0x47, 0x49, 0x46, 0x38], 0],
  ["WebP image", [0x57, 0x45, 0x42, 0x50], 8],
  ["ICO icon", [0x00, 0x00, 0x01, 0x00], 0],
  ["PDF document", [0x25, 0x50, 0x44, 0x46], 0],
  ["ZIP archive", [0x50, 0x4b, 0x03, 0x04], 0],
  ["gzip data", [0x1f, 0x8b], 0],
  ["7-Zip archive", [0x37, 0x7a, 0xbc, 0xaf], 0],
  ["RAR archive", [0x52, 0x61, 0x72, 0x21], 0],
  ["Windows executable or DLL", [0x4d, 0x5a], 0],
  ["ELF executable", [0x7f, 0x45, 0x4c, 0x46], 0],
  ["WebAssembly module", [0x00, 0x61, 0x73, 0x6d], 0],
  ["SQLite database", [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65], 0],
  ["MP4/MOV video", [0x66, 0x74, 0x79, 0x70], 4],
  ["MP3 audio", [0x49, 0x44, 0x33], 0],
  ["Ogg media", [0x4f, 0x67, 0x67, 0x53], 0],
  ["FLAC audio", [0x66, 0x4c, 0x61, 0x43], 0],
  ["WOFF font", [0x77, 0x4f, 0x46, 0x46], 0],
  ["WOFF2 font", [0x77, 0x4f, 0x46, 0x32], 0],
];

export function hasMagic(bytes: Uint8Array, magic: number[], offset = 0): boolean {
  return magic.every((byte, index) => bytes[offset + index] === byte);
}

export function binaryKind(bytes: Uint8Array): string {
  for (const [name, magic, offset] of MAGIC) if (hasMagic(bytes, magic, offset)) return name;
  return "binary data";
}

export function isBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8192).includes(0);
}

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function decodeText(bytes: Uint8Array): { text: string; bom: boolean } {
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return { text: decoder.decode(bom ? bytes.subarray(3) : bytes), bom };
}

export function snapshotOf(bytes: Uint8Array): Snapshot {
  const { text, bom } = decodeText(bytes);
  return { ...splitLines(text), text, bom, tag: textTag(text) };
}

/** The file as text, or a `ToolError` the model can act on (missing, a directory, binary, too large). */
export async function readSnapshot(path: string, shown: string): Promise<Snapshot> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined) throw new ToolError(`${shown} does not exist.`);
  if (info.isDirectory()) throw new ToolError(`${shown} is a directory, not a file.`);
  if (info.size > TEXT_FILE_BYTES) {
    throw new ToolError(
      `${shown} is ${formatBytes(info.size)}, more than the ${formatBytes(TEXT_FILE_BYTES)} limit.`,
    );
  }
  const bytes = await Bun.file(path).bytes();
  if (isBinary(bytes)) {
    throw new ToolError(`${shown} is a binary file (${binaryKind(bytes)}, ${formatBytes(bytes.length)}).`);
  }
  return snapshotOf(bytes);
}

/** Writes text back with the byte order mark the file had. */
export async function writeText(path: string, text: string, bom: boolean): Promise<void> {
  await Bun.write(path, bom ? `\uFEFF${text}` : text);
}

/** Lines in the text, counting a last line without a newline. */
export function lineCount(text: string): number {
  if (text === "") return 0;
  const lines = text.split("\n").length;
  return text.endsWith("\n") ? lines - 1 : lines;
}
