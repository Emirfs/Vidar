/**
 * File checkpoints: what every file looked like before a turn changed it, so the user can undo a turn.
 *
 * Two sources, merged per turn:
 * - the **shadow repository** (`shadow.ts`) pictures the working folder when the turn starts and when it
 *   ends; the difference is every file the turn changed in that folder, the shell's changes included;
 * - `ToolContext.beforeWrite` keeps a file's content the first time a tool is about to change it, for what
 *   the picture leaves out (another folder, an ignored or big file) or when there is no picture.
 *
 * With a snapshot folder (`setSnapshotRoot`, the service's data folder) and git installed, checkpoints are
 * written to disk (`<root>/sessions/<session>.json`, contents in the shadow repositories under
 * `<root>/repos`) and can be undone after the run ends or the service restarts. Without them they live in
 * memory, as before. A failure on the way only loses the shadow part of that turn.
 */
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CheckpointFile } from "@vidar/protocol";
import { displayPath } from "./paths.ts";
import { inBackground, ShadowRepo, unpicturable } from "./shadow.ts";

/** Snapshot bytes one run keeps in memory; past it the oldest checkpoints are dropped and can no longer be undone. */
export const CHECKPOINT_BYTES = 64 * 1024 * 1024;
/**
 * Checkpoints a session keeps on disk; older ones are dropped (provisional: no measurement yet; count the
 * owner's turns per conversation over a month and keep the 95th percentile).
 */
export const KEPT_CHECKPOINTS = 200;

/** Content before the turn; `null`: the file did not exist; `undefined`: not a file (a directory). */
type Before = Uint8Array | null | undefined;

interface SavedFile extends CheckpointFile {
  absolute: string;
  /** shadow: restored from the turn's start picture; tool: from `before` or `blob`. */
  source: "shadow" | "tool";
  /** A tool file's content in memory, until it is stored as `blob`. */
  before?: Uint8Array | null;
  /** A tool file's content on disk: a blob of the session's repository, or null when it did not exist. */
  blob?: string | null;
}

export interface Checkpoint {
  id: string;
  turn: number;
  files: SavedFile[];
  /** Bytes held in memory. */
  bytes: number;
  state: "kept" | "undone" | "dropped";
  /** The folder pictured and its picture from the start of the turn, for `source: "shadow"` files. */
  shadow?: { folder: string; before: string };
}

/** What a session file holds. */
interface Stored {
  version: 1;
  checkpoints: Omit<Checkpoint, "bytes">[];
}

let snapshotRoot: string | undefined;
let sessionsOnDisk: Set<string> | undefined;
const keptCache = new Map<string, string[]>();
/** First pictures of folders, still running in the background, by repository. */
const firstPictures = new Map<string, Promise<unknown>>();

const SESSION_ID = /^[\w-]{1,120}$/;

/** Where checkpoints are written; undefined keeps them in memory. The service sets it once, at start. */
export function setSnapshotRoot(dir: string | undefined): void {
  snapshotRoot = dir;
  keptCache.clear();
  sessionsOnDisk = undefined;
  if (dir === undefined) return;
  try {
    sessionsOnDisk = new Set(
      readdirSync(join(dir, "sessions"))
        .filter((name) => name.endsWith(".json"))
        .map((name) => name.slice(0, -5)),
    );
  } catch {
    sessionsOnDisk = new Set();
  }
}

const sessionPath = (sessionId: string): string =>
  join(snapshotRoot as string, "sessions", `${sessionId}.json`);
const reposRoot = (): string => join(snapshotRoot as string, "repos");

function readStored(sessionId: string): Stored | undefined {
  if (snapshotRoot === undefined || !SESSION_ID.test(sessionId)) return undefined;
  if (sessionsOnDisk !== undefined && !sessionsOnDisk.has(sessionId)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(sessionPath(sessionId), "utf8")) as Stored;
    return parsed.version === 1 && Array.isArray(parsed.checkpoints) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The checkpoints of a session that can still be undone from disk, oldest first: what the service offers
 * before the session's agent is running again.
 */
export function keptCheckpoints(sessionId: string): string[] {
  const cached = keptCache.get(sessionId);
  if (cached !== undefined) return [...cached];
  const kept = (readStored(sessionId)?.checkpoints ?? []).filter((c) => c.state === "kept").map((c) => c.id);
  keptCache.set(sessionId, kept);
  return [...kept];
}

/** Lines added and removed between two versions of a text file; see `lineCounts`. */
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

/** Windows and macOS treat paths case-insensitively; one file must have one snapshot. */
const fileKey = (path: string): string =>
  process.platform === "win32" || process.platform === "darwin" ? path.toLowerCase() : path;

export class Checkpoints {
  /** Files tools changed in the turn that is running. */
  #open = new Map<string, { absolute: string; before: Promise<Before> }>();
  readonly #saved: Checkpoint[] = [];
  /** The running turn's picture, when its folder could be pictured. */
  #turn: { repo: ShadowRepo; before: string } | undefined;
  readonly #persistent: boolean;

  constructor(
    private readonly root: string,
    private readonly sessionId?: string,
  ) {
    this.#persistent =
      snapshotRoot !== undefined &&
      sessionId !== undefined &&
      SESSION_ID.test(sessionId) &&
      ShadowRepo.available();
    if (!this.#persistent || sessionId === undefined) return;
    for (const stored of readStored(sessionId)?.checkpoints ?? []) this.#saved.push({ ...stored, bytes: 0 });
  }

  /**
   * Pictures `folder` as the turn starts. The first picture of a folder runs in the background (seconds for
   * a large one) and this turn keeps only what tools write; from the next turn on the picture is ready.
   */
  async beginTurn(folder: string): Promise<void> {
    this.#turn = undefined;
    if (!this.#persistent || unpicturable(folder) !== undefined) return;
    try {
      const repo = new ShadowRepo(reposRoot(), folder);
      const pending = firstPictures.get(repo.dir);
      if (pending === undefined && !repo.pictured()) {
        const first = repo.track().catch(() => undefined);
        firstPictures.set(repo.dir, first);
        inBackground(first);
        void first.finally(() => firstPictures.delete(repo.dir));
        return;
      }
      if (pending !== undefined) await pending;
      if (!repo.pictured()) return;
      this.#turn = { repo, before: await repo.track() };
    } catch {
      this.#turn = undefined;
    }
  }

  /** Keeps the file's content the first time a turn is about to change it. */
  async beforeWrite(path: string): Promise<void> {
    const key = fileKey(path);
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
    const pictured = this.#turn;
    this.#turn = undefined;
    const files: SavedFile[] = [];
    let shadow: Checkpoint["shadow"];
    if (pictured !== undefined) {
      try {
        const after = await pictured.repo.track();
        for (const file of await pictured.repo.diff(pictured.before, after)) {
          const absolute = join(pictured.repo.folder, file.path);
          files.push({ ...file, path: displayPath(this.root, absolute), absolute, source: "shadow" });
        }
        shadow = { folder: pictured.repo.folder, before: pictured.before };
      } catch {
        files.length = 0;
        shadow = undefined;
      }
    }
    const seen = new Set(files.map((file) => fileKey(file.absolute)));
    const empty = new Uint8Array();
    for (const { absolute, before: pending } of open) {
      if (seen.has(fileKey(absolute))) continue;
      const before = await pending.catch(() => undefined);
      if (before === undefined) continue;
      const now = await contentOf(absolute).catch(() => undefined);
      if (now === undefined) continue;
      const path = displayPath(this.root, absolute);
      const base = { path, absolute, source: "tool" as const, before };
      if (before === null) {
        if (now !== null) files.push({ ...base, change: "added", ...lineCounts(empty, now) });
      } else if (now === null) files.push({ ...base, change: "deleted", ...lineCounts(before, empty) });
      else if (Buffer.compare(before, now) !== 0)
        files.push({ ...base, change: "modified", ...lineCounts(before, now) });
    }
    if (files.length === 0) return undefined;
    files.sort((a, b) => a.path.localeCompare(b.path));
    const checkpoint: Checkpoint = {
      id: crypto.randomUUID(),
      turn,
      files,
      bytes: files.reduce((sum, file) => sum + (file.before?.length ?? 0), 0),
      state: "kept",
      ...(shadow === undefined ? {} : { shadow }),
    };
    this.#saved.push(checkpoint);
    if (this.#persistent) await this.#store(checkpoint, pictured?.repo);
    await this.#dropOld();
    if (this.#persistent) await this.#write();
    return checkpoint;
  }

  /** Writes a checkpoint's contents to disk: the start picture is named, tool files become blobs. */
  async #store(checkpoint: Checkpoint, pictured: ShadowRepo | undefined): Promise<void> {
    try {
      if (checkpoint.shadow !== undefined && pictured !== undefined) {
        await pictured.keep(checkpoint.id, checkpoint.shadow.before);
        pictured.tidy();
      }
      const blobs = new ShadowRepo(reposRoot(), this.root);
      for (const file of checkpoint.files) {
        if (file.source !== "tool" || file.before === undefined) continue;
        file.blob = file.before === null ? null : await blobs.store(file.before);
        checkpoint.bytes -= file.before?.length ?? 0;
        delete file.before;
      }
    } catch {
      // What could not be written stays in memory: it is undone while the session lives.
    }
  }

  /** The session's file, written whole and then renamed into place. */
  async #write(): Promise<void> {
    const sessionId = this.sessionId as string;
    const stored: Stored = {
      version: 1,
      checkpoints: this.#saved.map(({ bytes: _bytes, files, ...rest }) => ({
        ...rest,
        files: files.map(({ before: _before, ...file }) => file),
      })),
    };
    try {
      const path = sessionPath(sessionId);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.tmp`, JSON.stringify(stored));
      await rename(`${path}.tmp`, path);
      sessionsOnDisk?.add(sessionId);
      keptCache.set(
        sessionId,
        this.#saved.filter((saved) => saved.state === "kept").map((saved) => saved.id),
      );
    } catch {
      // The checkpoints still work in memory.
    }
  }

  async #dropOld(): Promise<void> {
    let total = this.#saved.reduce((sum, saved) => sum + (saved.state === "kept" ? saved.bytes : 0), 0);
    let kept = this.#saved.filter((saved) => saved.state === "kept").length;
    for (const saved of this.#saved) {
      if (total <= CHECKPOINT_BYTES && kept <= KEPT_CHECKPOINTS) return;
      if (saved.state !== "kept") continue;
      total -= saved.bytes;
      kept--;
      saved.state = "dropped";
      saved.files = [];
      if (saved.shadow !== undefined && this.#persistent)
        await new ShadowRepo(reposRoot(), saved.shadow.folder).drop(saved.id);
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
      throw new Error("This checkpoint is too old: its snapshots were dropped to save space.");
    }
    const undone: Checkpoint[] = [];
    try {
      for (const saved of this.#saved.slice(index).reverse()) {
        if (saved.state !== "kept") continue;
        await this.#restore(saved);
        saved.state = "undone";
        undone.push(saved);
        if (saved.shadow !== undefined && this.#persistent)
          await new ShadowRepo(reposRoot(), saved.shadow.folder).drop(saved.id);
      }
    } finally {
      if (this.#persistent) await this.#write();
    }
    return undone;
  }

  async #restore(saved: Checkpoint): Promise<void> {
    const shadowed = saved.files.filter((file) => file.source === "shadow");
    if (shadowed.length > 0) {
      if (saved.shadow === undefined) throw new Error("The snapshot of this turn is missing.");
      const repo = new ShadowRepo(reposRoot(), saved.shadow.folder);
      const relative = shadowed.map((file) =>
        file.absolute
          .slice(saved.shadow?.folder.length)
          .replace(/^[\\/]+/, "")
          .replaceAll("\\", "/"),
      );
      await repo.restore(saved.shadow.before, relative).catch((error) => {
        throw new Error(`The files could not be put back: ${error instanceof Error ? error.message : error}`);
      });
    }
    for (const file of saved.files) {
      if (file.source !== "tool") continue;
      let before: Uint8Array | null;
      if (file.before !== undefined) before = file.before;
      else if (file.blob === null) before = null;
      else if (typeof file.blob === "string")
        before = await new ShadowRepo(reposRoot(), this.root).blob(file.blob);
      else throw new Error(`The snapshot of ${file.path} is missing.`);
      if (before === null) await rm(file.absolute, { force: true });
      else {
        await mkdir(dirname(file.absolute), { recursive: true });
        await Bun.write(file.absolute, before);
      }
    }
  }
}
