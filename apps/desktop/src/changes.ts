/**
 * What a conversation changed, for the right panel's changes view: every file its agent changed and was not
 * undone, with the lines added and removed and a diff built from the edit tools' own input (the text they
 * replaced and what they put in its place). Files a command changed come from the turn's checkpoint, with
 * their counts but no diff.
 */
import type { RunEvent } from "@vidar/protocol";
import { editCounts, editDiff, toolKind } from "./turnFold.ts";

type Of<K extends RunEvent["kind"]> = Extract<RunEvent, { kind: K }>;

/** One line of a change: removed, added, or around them for context. */
export interface ChangeLine {
  sign: "-" | "+" | " ";
  text: string;
}

/** One edit of a file: when it was made and its lines. */
export interface ChangeHunk {
  at: string;
  lines: ChangeLine[];
}

export interface ChangedFile {
  /** Relative to the conversation's folder when inside it, else as the tool named it. */
  path: string;
  added: number;
  removed: number;
  /** Oldest first; empty when only a command changed the file. */
  hunks: ChangeHunk[];
}

/** How many unchanged lines an edit shows around what it changed. */
const CONTEXT = 2;

const linesOf = (text: string): string[] => {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/** An exact-text replacement with up to `CONTEXT` of the lines both sides share at each end. */
function replacement(before: string, after: string): ChangeLine[] {
  const old = linesOf(before);
  const now = linesOf(after);
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  let oldEnd = old.length;
  let nowEnd = now.length;
  while (oldEnd > start && nowEnd > start && old[oldEnd - 1] === now[nowEnd - 1]) {
    oldEnd--;
    nowEnd--;
  }
  const context = (lines: string[]): ChangeLine[] => lines.map((text) => ({ sign: " ", text }));
  return [
    ...context(old.slice(Math.max(0, start - CONTEXT), start)),
    ...old.slice(start, oldEnd).map((text): ChangeLine => ({ sign: "-", text })),
    ...now.slice(start, nowEnd).map((text): ChangeLine => ({ sign: "+", text })),
    ...context(old.slice(oldEnd, oldEnd + CONTEXT)),
  ];
}

/** An edit tool's input as hunks: one per replacement; anchored ops and whole files as one. */
function hunksOf(input: unknown): ChangeLine[][] {
  if (!input || typeof input !== "object") return [];
  const fields = input as Record<string, unknown>;
  const pairs: [string, string][] = [];
  const before = str(fields.old_text) ?? str(fields.old_string);
  const after = str(fields.new_text) ?? str(fields.new_string);
  if (before !== undefined || after !== undefined) pairs.push([before ?? "", after ?? ""]);
  if (Array.isArray(fields.edits))
    for (const edit of fields.edits as Record<string, unknown>[])
      pairs.push([
        str(edit?.old_string) ?? str(edit?.old_text) ?? "",
        str(edit?.new_string) ?? str(edit?.new_text) ?? "",
      ]);
  if (pairs.length > 0) return pairs.map(([old, now]) => replacement(old, now));
  const lines = editDiff(input);
  return lines && lines.length > 0 ? [lines] : [];
}

const slashes = (path: string): string => path.replace(/\\/g, "/");

/** A path under `cwd` relative to it, so an edit's absolute path and a checkpoint's relative one meet. */
export function relativeTo(cwd: string, path: string): string {
  const base = slashes(cwd).replace(/\/+$/, "");
  const full = slashes(path);
  const prefix = `${base}/`;
  // Windows paths compare without case.
  const inside = /^[a-z]:\//i.test(base)
    ? full.toLowerCase().startsWith(prefix.toLowerCase())
    : full.startsWith(prefix);
  return inside ? full.slice(prefix.length) : full.replace(/^\.\//, "");
}

interface Edit {
  at: string;
  path: string;
  call: Of<"tool_call">;
  result: Of<"tool_result">;
}

/** One file's share of a turn: its edits, and the checkpoint's counts when it has them. */
interface TurnShare {
  edits: Edit[];
  counts?: { added: number; removed: number };
}

/** The files a conversation changed and still has changed, the last changed first. */
export function conversationChanges(
  entries: readonly { at: string; event: RunEvent }[],
  cwd: string,
): ChangedFile[] {
  const calls = new Map<string, { at: string; call: Of<"tool_call"> }>();
  const undone = new Set<string>();
  /** Edits since the last checkpoint: the turn in progress. */
  let open: Edit[] = [];
  const turns: { checkpointId: string; files: Map<string, TurnShare> }[] = [];
  for (const { at, event } of entries) {
    if (event.kind === "tool_call" && toolKind(event.name) === "edit")
      calls.set(event.callId, { at, call: event });
    else if (event.kind === "tool_result") {
      const found = calls.get(event.callId);
      const fields = (found?.call.input ?? {}) as Record<string, unknown>;
      const path = str(fields.file_path) ?? str(fields.path) ?? str(fields.notebook_path);
      if (found && path && event.ok)
        open.push({ at: found.at, path: relativeTo(cwd, path), call: found.call, result: event });
    } else if (event.kind === "checkpoint") {
      const files = new Map<string, TurnShare>();
      for (const file of event.files)
        files.set(slashes(file.path), {
          edits: [],
          ...(file.added === undefined && file.removed === undefined
            ? {}
            : { counts: { added: file.added ?? 0, removed: file.removed ?? 0 } }),
        });
      for (const edit of open) {
        const share = files.get(edit.path) ?? { edits: [] };
        share.edits.push(edit);
        files.set(edit.path, share);
      }
      turns.push({ checkpointId: event.checkpointId, files });
      open = [];
    } else if (event.kind === "checkpoint_undone") undone.add(event.checkpointId);
  }
  const shares = turns.filter((turn) => !undone.has(turn.checkpointId)).map((turn) => turn.files);
  const current = new Map<string, TurnShare>();
  for (const edit of open) {
    const share = current.get(edit.path) ?? { edits: [] };
    share.edits.push(edit);
    current.set(edit.path, share);
  }
  shares.push(current);

  const changed = new Map<string, ChangedFile & { last: string }>();
  for (const files of shares)
    for (const [path, share] of files) {
      const file = changed.get(path) ?? { path, added: 0, removed: 0, hunks: [], last: "" };
      let counted = share.counts;
      if (!counted) {
        counted = { added: 0, removed: 0 };
        for (const edit of share.edits) {
          const counts = editCounts(edit.result.output, editDiff(edit.call.input));
          counted.added += counts?.added ?? 0;
          counted.removed += counts?.removed ?? 0;
        }
      }
      file.added += counted.added;
      file.removed += counted.removed;
      for (const edit of share.edits) {
        for (const lines of hunksOf(edit.call.input)) file.hunks.push({ at: edit.at, lines });
        if (edit.at > file.last) file.last = edit.at;
      }
      changed.set(path, file);
    }
  return [...changed.values()]
    .sort((a, b) => (a.last === b.last ? 0 : a.last < b.last ? 1 : -1))
    .map(({ last: _, ...file }) => file);
}
