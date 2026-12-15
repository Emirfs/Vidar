/**
 * File checkpoints: what every file looked like before a turn first changed it, so the user can undo a
 * turn. Tools report each change through `ToolContext.beforeWrite`; files the shell tool changes are not
 * seen. Snapshots live in the engine's memory only, so undo works while the run is live, not after it
 * ends or the service restarts.
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { CheckpointFile } from "@vidar/protocol";
import { displayPath } from "./paths.ts";

/** Snapshot bytes one run keeps; past it the oldest checkpoints are dropped and can no longer be undone. */
export const CHECKPOINT_BYTES = 64 * 1024 * 1024;

/** Content before the turn; `null`: the file did not exist; `undefined`: not a file (a directory). */
type Before = Uint8Array | null | undefined;

interface SavedFile extends CheckpointFile {
  absolute: string;
  before: Uint8Array | null;
}

export interface Checkpoint {
  id: string;
  turn: number;
  files: SavedFile[];
  bytes: number;
  state: "kept" | "undone" | "dropped";
}

/** Past this many cells (old × new changed lines) the line count stops looking for common lines. */
const COUNT_CELLS = 4_000_000;

function linesOf(bytes: Uint8Array): string[] {
  const text = new TextDecoder().decode(bytes);
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * Lines added and removed between two versions of a text file, as a line diff counts them; undefined for
 * binary content (a NUL byte). A very large changed region counts every line in it as changed.
 */
export function lineCounts(
  before: Uint8Array,
  after: Uint8Array,
): { added: number; removed: number } | undefined {
  if (before.includes(0) || after.includes(0)) return undefined;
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
  const removed = oldEnd - start;
  const added = nowEnd - start;
  if (removed === 0 || added === 0 || removed * added > COUNT_CELLS) return { added, removed };
  // Longest common subsequence of the changed region, one row at a time.
  let previous = new Uint32Array(added + 1);
  let row = new Uint32Array(added + 1);
  for (let i = start; i < oldEnd; i++) {
    for (let j = 1; j <= added; j++) {
      row[j] =
        old[i] === now[start + j - 1]
          ? (previous[j - 1] ?? 0) + 1
          : Math.max(previous[j] ?? 0, row[j - 1] ?? 0);
    }
    [previous, row] = [row, previous];
  }
  const common = previous[added] ?? 0;
  return { added: added - common, removed: removed - common };
}

async function contentOf(path: string): Promise<Before> {
  try {
    return new Uint8Array(await readFile(path));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    if (code === "EISDIR") return undefined;
    throw error;
  }
}

export class Checkpoints {
  /** Files changed in the turn that is running, by lower-cased path where the file system ignores case. */
  #open = new Map<string, { absolute: string; before: Promise<Before> }>();
  readonly #saved: Checkpoint[] = [];

  constructor(private readonly root: string) {}

  /** Keeps the file's content the first time a turn is about to change it. */
  async beforeWrite(path: string): Promise<void> {
    // Windows and macOS treat paths case-insensitively; one file must have one snapshot.
    const key = process.platform === "win32" || process.platform === "darwin" ? path.toLowerCase() : path;
    let entry = this.#open.get(key);
    if (entry === undefined) {
      // Stored before awaiting: helpers running in parallel may touch the same file.
      entry = { absolute: path, before: contentOf(path) };
      this.#open.set(key, entry);
    }
    await entry.before;
  }

  /** Closes the turn: its checkpoint, or undefined when no file ended up different. */
  async endTurn(turn: number): Promise<Checkpoint | undefined> {
    const open = [...this.#open.values()];
    this.#open = new Map();
    const files: SavedFile[] = [];
    for (const { absolute, before: pending } of open) {
      const before = await pending.catch(() => undefined);
      if (before === undefined) continue;
      const now = await contentOf(absolute).catch(() => undefined);
      if (now === undefined) continue;
      const path = displayPath(this.root, absolute);
      const empty = new Uint8Array();
      if (before === null) {
        if (now !== null) files.push({ path, change: "added", ...lineCounts(empty, now), absolute, before });
      } else if (now === null)
        files.push({ path, change: "deleted", ...lineCounts(before, empty), absolute, before });
      else if (Buffer.compare(before, now) !== 0)
        files.push({ path, change: "modified", ...lineCounts(before, now), absolute, before });
    }
    if (files.length === 0) return undefined;
    files.sort((a, b) => a.path.localeCompare(b.path));
    const checkpoint: Checkpoint = {
      id: crypto.randomUUID(),
      turn,
      files,
      bytes: files.reduce((sum, file) => sum + (file.before?.length ?? 0), 0),
      state: "kept",
    };
    this.#saved.push(checkpoint);
    this.#dropOld();
    return checkpoint;
  }

  #dropOld(): void {
    let total = this.#saved.reduce((sum, saved) => sum + (saved.state === "kept" ? saved.bytes : 0), 0);
    for (const saved of this.#saved) {
      if (total <= CHECKPOINT_BYTES) return;
      if (saved.state !== "kept") continue;
      total -= saved.bytes;
      saved.state = "dropped";
      saved.files = [];
    }
  }

  /**
   * Puts the files back as they were before the checkpoint's turn. Later checkpoints are undone first,
   * newest first, because they were made on top of it. Returns every checkpoint undone. Throws an Error
   * whose message is meant for the user.
   */
  async undo(checkpointId: string): Promise<Checkpoint[]> {
    const index = this.#saved.findIndex((saved) => saved.id === checkpointId);
    const target = this.#saved[index];
    if (target === undefined) throw new Error("This run has no such checkpoint.");
    if (target.state === "undone") throw new Error("These changes were already undone.");
    if (target.state === "dropped") {
      throw new Error("This checkpoint is too old: its snapshots were dropped to save memory.");
    }
    const undone: Checkpoint[] = [];
    for (const saved of this.#saved.slice(index).reverse()) {
      if (saved.state !== "kept") continue;
      for (const file of saved.files) {
        if (file.before === null) await rm(file.absolute, { force: true });
        else {
          await mkdir(dirname(file.absolute), { recursive: true });
          await Bun.write(file.absolute, file.before);
        }
      }
      saved.state = "undone";
      undone.push(saved);
    }
    return undone;
  }
}
