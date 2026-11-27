import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { displayPath, resolvePath, ToolError } from "../paths.ts";
import { type HarnessTool, stringArg } from "../tools.ts";
import { describeHunks } from "./edit.ts";
import {
  binaryKind,
  formatBytes,
  isBinary,
  lineCount,
  snapshotOf,
  splitLines,
  textTag,
  writeText,
} from "./text.ts";

export const writeTool: HarnessTool = {
  definition: {
    name: "write",
    description:
      "Create a file, or replace a file's whole content. Creates missing parent directories. " +
      "For changes to an existing file prefer edit. An overwritten file keeps its CRLF line endings and byte order mark. " +
      "Needs the user's approval.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the project directory." },
        content: { type: "string", description: "The complete new content of the file." },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  tier: "write",
  async prepare(args, { root, confined, beforeWrite }) {
    const path = await resolvePath({ root, confined }, stringArg(args, "path"));
    const shown = displayPath(root, path);
    let content = stringArg(args, "content");
    const info = await stat(path).catch(() => undefined);
    if (info?.isDirectory()) throw new ToolError(`${shown} is a directory.`);
    let summary: string;
    let bom = false;
    if (info === undefined) {
      summary = describeHunks(
        shown,
        [{ line: 1, removed: [], added: splitLines(content).lines, newLine: 1 }],
        "new file",
      );
    } else {
      const bytes = await Bun.file(path).bytes();
      if (isBinary(bytes)) {
        summary = `${shown} (overwrite ${binaryKind(bytes)}, ${formatBytes(bytes.length)}, with ${lineCount(content)} lines of text)`;
      } else {
        const before = snapshotOf(bytes);
        bom = before.bom;
        // Models write "\n"; a file checked out with CRLF should not flip every line ending.
        if (before.eol === "\r\n" && !content.includes("\r\n")) content = content.replace(/\n/g, "\r\n");
        const hunk = { line: 1, removed: before.lines, added: splitLines(content).lines, newLine: 1 };
        summary = describeHunks(shown, [hunk], "overwrite");
      }
    }
    return {
      summary,
      async run() {
        await mkdir(dirname(path), { recursive: true });
        await beforeWrite(path);
        await writeText(path, content, bom);
        return {
          ok: true,
          output: `Wrote ${lineCount(content)} lines to ${shown}. Tag ${textTag(content)}.`,
        };
      },
    };
  },
};

export const deleteTool: HarnessTool = {
  definition: {
    name: "delete",
    description: "Delete one file in the project (not a directory). Needs the user's approval.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "File path, relative to the project directory." } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  tier: "write",
  async prepare(args, { root, confined, beforeWrite }) {
    const path = await resolvePath({ root, confined }, stringArg(args, "path"));
    const shown = displayPath(root, path);
    const info = await stat(path).catch(() => undefined);
    if (info === undefined) throw new ToolError(`${shown} does not exist.`);
    if (!info.isFile()) throw new ToolError(`${shown} is not a file; delete removes single files only.`);
    const bytes = await Bun.file(path).bytes();
    const what = isBinary(bytes)
      ? `${binaryKind(bytes)}, ${formatBytes(bytes.length)}`
      : `${snapshotOf(bytes).lines.length} lines`;
    return {
      summary: `delete ${shown} (${what})`,
      async run() {
        await beforeWrite(path);
        await rm(path);
        return { ok: true, output: `Deleted ${shown}.` };
      },
    };
  },
};

export const moveTool: HarnessTool = {
  definition: {
    name: "move",
    description:
      "Move or rename one file inside the project. Creates missing parent directories; refuses to replace an existing file. " +
      "Needs the user's approval.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "The file to move, relative to the project directory." },
        to: { type: "string", description: "Its new path, relative to the project directory." },
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
  },
  tier: "write",
  async prepare(args, { root, confined, beforeWrite }) {
    const from = await resolvePath({ root, confined }, stringArg(args, "from"));
    const to = await resolvePath({ root, confined }, stringArg(args, "to"));
    const shownFrom = displayPath(root, from);
    const shownTo = displayPath(root, to);
    const info = await stat(from).catch(() => undefined);
    if (info === undefined) throw new ToolError(`${shownFrom} does not exist.`);
    if (!info.isFile()) throw new ToolError(`${shownFrom} is not a file; move handles single files only.`);
    if ((await stat(to).catch(() => undefined)) !== undefined)
      throw new ToolError(`${shownTo} already exists.`);
    return {
      summary: `move ${shownFrom} → ${shownTo}`,
      async run() {
        await mkdir(dirname(to), { recursive: true });
        await beforeWrite(from);
        await beforeWrite(to);
        await rename(from, to);
        return { ok: true, output: `Moved ${shownFrom} to ${shownTo}.` };
      },
    };
  },
};
