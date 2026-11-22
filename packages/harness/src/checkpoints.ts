/**
 * File checkpoints: what every file looked like before a turn first changed it, so the user can undo a
 * turn. Tools report each change through `ToolContext.beforeWrite`; files the shell tool changes are not
 * seen. Snapshots live in the engine's memory only, so undo works while the run is live, not after it
 * ends or the service restarts.
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { CheckpointFile } from "@cockpit/protocol";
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
      if (before === null) {
        if (now !== null) files.push({ path, change: "added", absolute, before });
      } else if (now === null) files.push({ path, change: "deleted", absolute, before });
      else if (Buffer.compare(before, now) !== 0) files.push({ path, change: "modified", absolute, before });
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
