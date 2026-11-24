/**
 * The edit tool: changes addressed by line anchors (`12#a3f`) from read or grep, or one exact text
 * replacement. Anchors carry a hash of the line, so an edit against lines that changed since the model
 * read them is refused instead of landing in the wrong place.
 */
import { displayPath, resolveInProject, ToolError } from "../paths.ts";
import { type HarnessTool, optionalString, stringArg, type ToolArgs } from "../tools.ts";
import {
  anchoredLine,
  clipLine,
  joinLines,
  lineHash,
  readSnapshot,
  type Snapshot,
  splitLines,
  textTag,
  writeText,
} from "./text.ts";

const DIFF_ROWS = 60;
const DIFF_LINE_CHARS = 160;
const VIEW_ROWS = 80;
const STALE_ROWS = 40;
const OPS_LIMIT = 100;

type OpName = "replace" | "insert_before" | "insert_after" | "delete";

export interface LineOp {
  op: OpName;
  start: string;
  end?: string;
  lines?: string[] | string;
}

/** One change in the file, in the coordinates of the file before the edit. */
export interface Hunk {
  /** 1-based line where the change starts in the old file. */
  line: number;
  removed: string[];
  added: string[];
  /** 1-based line where the added lines start in the new file. */
  newLine: number;
}

export interface EditResult {
  text: string;
  lines: string[];
  hunks: Hunk[];
  /** The tag the model gave no longer matched, but every addressed line still did. */
  tagChanged: boolean;
}

interface Splice {
  at: number;
  remove: number;
  add: string[];
  order: number;
}

const ANCHOR = /^\s*(\d+)#([0-9a-f]{3})(?:[:-][\s\S]*)?$/;
const ANCHOR_PREFIX = /^\d+#[0-9a-f]{3}[:-]/;

function newLines(op: LineOp, index: number): string[] {
  if (op.op === "delete") {
    if (op.lines !== undefined && op.lines.length > 0) {
      throw new ToolError(`ops[${index}]: delete takes no lines.`);
    }
    return [];
  }
  if (op.lines === undefined) throw new ToolError(`ops[${index}]: ${op.op} needs lines.`);
  const lines = (typeof op.lines === "string" ? [op.lines] : op.lines).flatMap((line) => line.split(/\r?\n/));
  if (op.op !== "replace" && lines.length === 0) throw new ToolError(`ops[${index}]: ${op.op} needs lines.`);
  if (lines.length > 0 && lines.every((line) => line === "" || ANCHOR_PREFIX.test(line))) {
    throw new ToolError(
      `ops[${index}]: lines must hold the new text only, without the "12#a3f:" anchors that read puts in front.`,
    );
  }
  return lines;
}

function staleMessage(
  snapshot: Snapshot,
  tag: string,
  stale: { anchor: string; line: number }[],
  shown: string,
): string {
  const rows: string[] = [
    tag === snapshot.tag
      ? `These anchors do not match ${shown}:`
      : `${shown} changed since you read it (tag ${tag}, now ${snapshot.tag}); these anchors no longer match:`,
  ];
  for (const { anchor, line } of stale) {
    rows.push(`- ${anchor}: line ${line} is now ${anchoredLine(line, snapshot.lines[line - 1] ?? "")}`);
  }
  rows.push("Current lines around them:");
  const shownLines = new Set<number>();
  for (const { line } of stale) {
    for (let number = Math.max(1, line - 3); number <= Math.min(snapshot.lines.length, line + 3); number++) {
      shownLines.add(number);
    }
  }
  let previous = 0;
  for (const number of [...shownLines].sort((a, b) => a - b).slice(0, STALE_ROWS)) {
    if (previous !== 0 && number !== previous + 1) rows.push("…");
    rows.push(anchoredLine(number, snapshot.lines[number - 1] ?? ""));
    previous = number;
  }
  rows.push(`Use these anchors with tag ${snapshot.tag}, or read the file again.`);
  return rows.join("\n");
}

/** Applies anchored operations to the file, bottom-up so earlier line numbers stay valid. */
export function applyLineOps(
  snapshot: Snapshot,
  tag: string,
  ops: readonly LineOp[],
  shown: string,
): EditResult {
  if (ops.length > OPS_LIMIT) throw new ToolError(`At most ${OPS_LIMIT} operations per edit.`);
  const total = snapshot.lines.length;
  const stale: { anchor: string; line: number }[] = [];
  const resolve = (anchor: string, index: number): number => {
    const match = ANCHOR.exec(anchor);
    if (match === null) {
      throw new ToolError(
        `ops[${index}]: "${anchor}" is not an anchor. Anchors look like 12#a3f: the line number and hash that read shows.`,
      );
    }
    const line = Number(match[1]);
    if (line < 1 || line > total) {
      throw new ToolError(`ops[${index}]: line ${line} does not exist; ${shown} has ${total} lines.`);
    }
    if (lineHash(snapshot.lines[line - 1] ?? "") !== match[2])
      stale.push({ anchor: `${line}#${match[2]}`, line });
    return line;
  };

  const splices: Splice[] = ops.map((op, order) => {
    const start = resolve(op.start, order);
    const end = op.end === undefined || op.end === "" ? start : resolve(op.end, order);
    const add = newLines(op, order);
    if (op.op === "insert_before" || op.op === "insert_after") {
      if (op.end !== undefined && op.end !== "") throw new ToolError(`ops[${order}]: ${op.op} takes no end.`);
      return { at: op.op === "insert_before" ? start - 1 : start, remove: 0, add, order };
    }
    if (end < start) throw new ToolError(`ops[${order}]: end (line ${end}) is before start (line ${start}).`);
    return { at: start - 1, remove: end - start + 1, add, order };
  });
  if (stale.length > 0) throw new ToolError(staleMessage(snapshot, tag, stale, shown));

  for (const a of splices) {
    if (a.remove === 0) continue;
    for (const b of splices) {
      if (a === b) continue;
      const inside = b.at > a.at && b.at < a.at + a.remove;
      const bothRemoveSame = b.remove > 0 && b.at === a.at;
      if (inside || bothRemoveSame) {
        throw new ToolError(
          `ops[${a.order}] and ops[${b.order}] overlap. Each line may be changed by one operation; merge them into one replace.`,
        );
      }
    }
  }

  // Bottom-up. At the same position the removal goes first and inserts follow in reverse, so the final
  // order is: inserts as given, then the replacement.
  const applyOrder = [...splices].sort(
    (a, b) => b.at - a.at || (b.remove > 0 ? 1 : 0) - (a.remove > 0 ? 1 : 0) || b.order - a.order,
  );
  const lines = [...snapshot.lines];
  const eols = [...snapshot.eols];
  const hadFinalNewline = total === 0 || eols[total - 1] !== "";
  for (const splice of applyOrder) {
    lines.splice(splice.at, splice.remove, ...splice.add);
    eols.splice(splice.at, splice.remove, ...splice.add.map(() => snapshot.eol));
  }
  for (let index = 0; index < eols.length - 1; index++) if (eols[index] === "") eols[index] = snapshot.eol;
  if (eols.length > 0) eols[eols.length - 1] = hadFinalNewline ? eols.at(-1) || snapshot.eol : "";

  const hunks: Hunk[] = [];
  let shift = 0;
  for (const splice of applyOrder.reverse()) {
    hunks.push({
      line: splice.at + 1,
      removed: snapshot.lines.slice(splice.at, splice.at + splice.remove),
      added: splice.add,
      newLine: splice.at + 1 + shift,
    });
    shift += splice.add.length - splice.remove;
  }
  const text = joinLines({ lines, eols });
  if (text === snapshot.text) throw new ToolError("These operations change nothing in the file.");
  return { text, lines, hunks, tagChanged: tag !== snapshot.tag };
}

function countOccurrences(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) count++;
  return count;
}

function replaceText(content: string, oldText: string, newText: string, shown: string) {
  if (oldText === "") throw new ToolError("old_text is empty. To create or replace a whole file, use write.");
  if (oldText === newText) {
    throw new ToolError("old_text and new_text are identical; there is nothing to change.");
  }
  let from = oldText;
  let to = newText;
  let count = countOccurrences(content, from);
  // Models write "\n"; files checked out on Windows often use "\r\n".
  if (count === 0 && content.includes("\r\n") && !from.includes("\r")) {
    from = oldText.replace(/\n/g, "\r\n");
    to = newText.replace(/\r?\n/g, "\r\n");
    count = countOccurrences(content, from);
  }
  if (count === 0) {
    throw new ToolError(
      `old_text was not found in ${shown}. It must match the file exactly, including whitespace and ` +
        "indentation, and must not contain the anchors that read adds. Read the file again, or edit by anchors.",
    );
  }
  if (count > 1) {
    throw new ToolError(
      `old_text matches ${count} places in ${shown}; it must match exactly one. ` +
        "Include more surrounding lines to make it unique, or edit by anchors.",
    );
  }
  const at = content.indexOf(from);
  return { text: content.slice(0, at) + to + content.slice(at + from.length), at };
}

function replaceAsEdit(snapshot: Snapshot, oldText: string, newText: string, shown: string): EditResult {
  const { text, at } = replaceText(snapshot.text, oldText, newText, shown);
  const line = countOccurrences(snapshot.text.slice(0, at), "\n") + 1;
  const toLines = (part: string) => {
    const lines = part.split(/\r?\n/);
    return lines.length > 1 && lines.at(-1) === "" ? lines.slice(0, -1) : lines;
  };
  return {
    text,
    lines: splitLines(text).lines,
    hunks: [{ line, removed: toLines(oldText), added: toLines(newText), newLine: line }],
    tagChanged: false,
  };
}

/** Drops lines a hunk removes and adds back unchanged, so the diff shows only what really changes. */
function trimHunk(hunk: Hunk): Hunk {
  let { line, removed, added, newLine } = hunk;
  while (removed.length > 0 && added.length > 0 && removed[0] === added[0]) {
    removed = removed.slice(1);
    added = added.slice(1);
    line++;
    newLine++;
  }
  while (removed.length > 0 && added.length > 0 && removed.at(-1) === added.at(-1)) {
    removed = removed.slice(0, -1);
    added = added.slice(0, -1);
  }
  return { line, removed, added, newLine };
}

/** `-N +M lines` plus a capped unified-style diff: the text of an approval card. */
export function describeHunks(shown: string, hunks: readonly Hunk[], kind?: string): string {
  const trimmed = hunks.map(trimHunk).filter((hunk) => hunk.removed.length + hunk.added.length > 0);
  const removed = trimmed.reduce((sum, hunk) => sum + hunk.removed.length, 0);
  const added = trimmed.reduce((sum, hunk) => sum + hunk.added.length, 0);
  const rows = [`${shown} (${kind === undefined ? "" : `${kind}, `}-${removed} +${added} lines)`];
  let budget = DIFF_ROWS;
  for (const hunk of trimmed) {
    if (budget <= 0) break;
    rows.push(`@@ line ${hunk.line}`);
    const body = [
      ...hunk.removed.map((line) => `-${clipLine(line, DIFF_LINE_CHARS)}`),
      ...hunk.added.map((line) => `+${clipLine(line, DIFF_LINE_CHARS)}`),
    ];
    rows.push(...body.slice(0, budget));
    if (body.length > budget) rows.push(`… ${body.length - budget} more diff lines`);
    budget -= body.length;
  }
  const hidden = trimmed.length - rows.filter((row) => row.startsWith("@@ ")).length;
  if (hidden > 0) rows.push(`… ${hidden} more changes`);
  return rows.join("\n");
}

/** The changed regions of the new file with fresh anchors, so the model can keep editing without a read. */
function changedView(result: EditResult): string[] {
  const wanted = new Set<number>();
  for (const hunk of result.hunks) {
    const first = Math.max(1, hunk.newLine - 2);
    const last = Math.min(result.lines.length, hunk.newLine + hunk.added.length + 1);
    for (let number = first; number <= last; number++) wanted.add(number);
  }
  const rows: string[] = [];
  let previous = 0;
  const numbers = [...wanted].sort((a, b) => a - b);
  for (const number of numbers.slice(0, VIEW_ROWS)) {
    if (previous !== 0 && number !== previous + 1) rows.push("…");
    rows.push(anchoredLine(number, result.lines[number - 1] ?? ""));
    previous = number;
  }
  if (numbers.length > VIEW_ROWS)
    rows.push(`[${numbers.length - VIEW_ROWS} more changed lines; read the file to see them]`);
  return rows;
}

function parseOps(args: ToolArgs): LineOp[] | undefined {
  const ops = args.ops;
  if (ops === undefined || ops === null) return undefined;
  if (!Array.isArray(ops) || ops.length === 0) throw new ToolError("ops must be a non-empty list.");
  return ops as LineOp[];
}

export const editTool: HarnessTool = {
  definition: {
    name: "edit",
    description: [
      "Change an existing text file. Needs the user's approval.",
      "By anchors (preferred): give the tag from read's header and a list of ops. Each op addresses lines by the anchors read or grep showed (`12#a3f`, without the text after the colon):",
      '- {"op":"replace","start":"12#a3f","end":"14#0b2","lines":["new line 1","new line 2"]} replaces lines 12-14 (end defaults to start; lines: [] deletes them)',
      '- {"op":"insert_before"|"insert_after","start":"12#a3f","lines":[...]} adds lines next to line 12',
      '- {"op":"delete","start":"12#a3f","end":"14#0b2"} removes lines 12-14',
      "All anchors refer to the file as you read it; ops are applied bottom-up, so do not adjust numbers for earlier ops in the same call. Ops must not overlap. `lines` hold the new text only, without anchors, with the indentation the file uses.",
      "If an addressed line changed since your read, the edit is refused and shows the current lines and their anchors. The result shows the changed region with new anchors and the new tag, so you can keep editing without reading again.",
      "Exact text (small edits): old_text and new_text instead of tag/ops; old_text must match exactly one place, whitespace included.",
      "Line endings (CRLF/LF) and the final newline are kept.",
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the project directory." },
        tag: {
          type: "string",
          description: "The file's tag from read (header `[path · N lines · tag T]`) or grep.",
        },
        ops: {
          type: "array",
          minItems: 1,
          description: "Line operations, addressed by anchors from the same read.",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["replace", "insert_before", "insert_after", "delete"] },
              start: { type: "string", description: 'Anchor of the first line, e.g. "12#a3f".' },
              end: {
                type: "string",
                description: "Anchor of the last line (replace, delete). Default: start.",
              },
              lines: {
                type: ["array", "string"],
                items: { type: "string" },
                description: "The new lines (replace, insert_*), without anchors.",
              },
            },
            required: ["op", "start"],
            additionalProperties: false,
          },
        },
        old_text: { type: "string", description: "Exact text to replace (instead of ops); must occur once." },
        new_text: { type: "string", description: "The text to put in place of old_text." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  needsApproval: true,
  async prepare(args, { root, beforeWrite }) {
    const path = await resolveInProject(root, stringArg(args, "path"));
    const shown = displayPath(root, path);
    const ops = parseOps(args);
    const hasText = args.old_text !== undefined || args.new_text !== undefined;
    let plan: (snapshot: Snapshot) => EditResult;
    if (ops !== undefined) {
      if (hasText) throw new ToolError("Give either ops (with tag) or old_text/new_text, not both.");
      const tag = optionalString(args, "tag");
      if (tag === undefined) {
        throw new ToolError(
          "tag is missing: copy it from the header of read's output ([path · N lines · tag T]).",
        );
      }
      plan = (snapshot) => applyLineOps(snapshot, tag, ops, shown);
    } else {
      if (!hasText) throw new ToolError("Give ops (with tag) to edit by anchors, or old_text and new_text.");
      const oldText = stringArg(args, "old_text");
      const newText = stringArg(args, "new_text");
      plan = (snapshot) => replaceAsEdit(snapshot, oldText, newText, shown);
    }
    const before = await readSnapshot(path, shown);
    const planned = plan(before);
    const summary = describeHunks(shown, planned.hunks);
    return {
      summary,
      autoTarget: path,
      async run() {
        // The file may have changed while the approval was pending; anchors are checked again.
        const now = await readSnapshot(path, shown);
        const result = now.tag === before.tag ? planned : plan(now);
        await beforeWrite(path);
        await writeText(path, result.text, now.bom);
        const note = result.tagChanged
          ? " The file had changed since your read; the lines you addressed had not, so the edit was applied."
          : "";
        const counts = describeHunks(shown, result.hunks).split("\n")[0];
        const head = `Edited ${counts}. New tag ${textTag(result.text)}.${note}`;
        return { ok: true, output: [head, ...changedView(result)].join("\n") };
      },
    };
  },
};
