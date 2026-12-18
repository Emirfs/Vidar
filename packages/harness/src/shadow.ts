/**
 * A shadow repository: a git object store of Vidar's own, outside the folder it watches, that takes a picture
 * of a folder's files as a tree (`track`), compares two pictures (`diff`) and puts files back (`restore`).
 * It is what makes checkpoints see what the shell changed and survive a restart (`checkpoints.ts`).
 *
 * It never touches the folder's own git: its git directory and index live under the service's data folder
 * (`GIT_DIR`, `GIT_INDEX_FILE`), so the user's history, index, stash and hooks are not read or written.
 * The folder's `.gitignore` files still apply (git reads them from the work tree), plus `EXCLUDES`, and a
 * file bigger than `SHADOW_FILE_BYTES` is left out.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve } from "node:path";

/**
 * A file bigger than this is not pictured (provisional: no measurement yet; measure the largest files the
 * agent's turns change in the owner's projects and keep the 99th percentile).
 */
export const SHADOW_FILE_BYTES = 8 * 1024 * 1024;
/**
 * A folder whose first picture would hold more files than this is not pictured (provisional: this repository
 * has about 1 400 tracked files; measure the owner's other projects).
 */
export const SHADOW_MAX_FILES = 30_000;
/** Or more bytes than this (provisional, as above). */
export const SHADOW_MAX_BYTES = 512 * 1024 * 1024;
/** Up to this many changed files are added by name; more are added by walking the folder. */
const PATHSPEC_ADD = 500;
/** One git call longer than this is given up; the turn falls back to tool-only checkpoints. */
const GIT_TIMEOUT_MS = 60_000;

/** Left out of every picture, besides the folder's own `.gitignore` files. */
const EXCLUDES = [
  ".git",
  "node_modules/",
  ".venv/",
  "venv/",
  "__pycache__/",
  ".next/",
  ".turbo/",
  ".cache/",
  "target/",
  "*.log",
];

/** Why a folder is not pictured, or undefined when it can be. */
export function unpicturable(folder: string): string | undefined {
  const full = resolve(folder);
  const same = (a: string, b: string): boolean =>
    process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (same(full, parse(full).root)) return "it is the root of a drive";
  if (same(full, resolve(homedir()))) return "it is the home folder";
  return undefined;
}

export interface ShadowFile {
  /** Relative to the folder, with forward slashes, as git names it. */
  path: string;
  change: "added" | "modified" | "deleted";
  added?: number;
  removed?: number;
}

let gitPath: string | null | undefined;

/** The git program, or null when there is none (the checkpoints then keep only what tools write). */
function git(): string | null {
  if (gitPath === undefined) gitPath = Bun.which("git");
  return gitPath;
}

export class ShadowError extends Error {}

export class ShadowRepo {
  /** `<root>/<hash of the folder>`: one store per folder, shared by every session working there. */
  readonly dir: string;

  constructor(
    root: string,
    readonly folder: string,
  ) {
    const key = process.platform === "win32" ? resolve(folder).toLowerCase() : resolve(folder);
    this.dir = join(root, createHash("sha256").update(key).digest("hex").slice(0, 24));
  }

  static available(): boolean {
    return git() !== null;
  }

  /** It has pictured its folder before: the next picture only adds what changed. */
  pictured(): boolean {
    return existsSync(join(this.dir, "index"));
  }

  async #run(args: readonly string[], input?: string | Uint8Array): Promise<string> {
    const program = git();
    if (program === null) throw new ShadowError("git is not installed");
    const proc = Bun.spawn(
      [
        program,
        // Nothing of the user's or the folder's configuration may run a program or change line endings.
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.safecrlf=false",
        "-c",
        "core.quotepath=false",
        "-c",
        "core.longpaths=true",
        ...args,
      ],
      {
        cwd: this.folder,
        stdin: input === undefined ? "ignore" : new Blob([input]),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
        env: {
          ...process.env,
          GIT_DIR: this.dir,
          GIT_WORK_TREE: this.folder,
          GIT_INDEX_FILE: join(this.dir, "index"),
          GIT_TERMINAL_PROMPT: "0",
          GIT_LITERAL_PATHSPECS: "1",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
          GIT_AUTHOR_NAME: "Vidar",
          GIT_AUTHOR_EMAIL: "vidar@localhost",
          GIT_COMMITTER_NAME: "Vidar",
          GIT_COMMITTER_EMAIL: "vidar@localhost",
        },
      },
    );
    const timer = setTimeout(() => proc.kill(), GIT_TIMEOUT_MS);
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    if (code !== 0) throw new ShadowError(`git ${args[0]} failed: ${err.trim() || `exit ${code}`}`);
    return out;
  }

  /** Creates the store the first time. */
  async #ready(): Promise<void> {
    if (existsSync(join(this.dir, "HEAD"))) return;
    await mkdir(this.dir, { recursive: true });
    await this.#run(["init", "-q"]);
    await mkdir(join(this.dir, "info"), { recursive: true });
    // The snapshot folder itself, when it lies inside the folder pictured (a test, a data folder in a project).
    const store = relative(this.folder, dirname(dirname(this.dir)));
    const own =
      store !== "" && !store.startsWith("..") && !isAbsolute(store)
        ? [`/${store.replaceAll("\\", "/")}/`]
        : [];
    await writeFile(join(this.dir, "info", "exclude"), `${[...EXCLUDES, ...own].join("\n")}\n`);
    await writeFile(join(this.dir, "vidar-folder"), this.folder);
  }

  /**
   * Pictures the folder now and returns the tree's id. The first picture of a folder that is too large
   * throws (`ShadowError`) and remembers why, so later turns do not walk it again.
   */
  async track(): Promise<string> {
    const why = unpicturable(this.folder);
    if (why !== undefined) throw new ShadowError(`not pictured: ${why}`);
    await this.#ready();
    const marker = join(this.dir, "vidar-too-large");
    if (existsSync(marker)) throw new ShadowError(`not pictured: ${await readFile(marker, "utf8")}`);
    const fresh = !existsSync(join(this.dir, "index"));
    // What changed since the last picture: untracked and modified files (deleted ones count as modified).
    const listed = (await this.#run(["ls-files", "-z", "--others", "--modified", "--exclude-standard"]))
      .split("\0")
      .filter((path) => path !== "");
    if (fresh && listed.length > SHADOW_MAX_FILES) {
      const reason = `the folder has more than ${SHADOW_MAX_FILES} files`;
      await writeFile(marker, reason);
      throw new ShadowError(`not pictured: ${reason}`);
    }
    const big: string[] = [];
    let bytes = 0;
    const paths = [...new Set(listed)];
    for (let at = 0; at < paths.length; at += 256) {
      const sizes = await Promise.all(
        paths.slice(at, at + 256).map((path) =>
          stat(join(this.folder, path)).then(
            (info) => (info.isFile() ? info.size : 0),
            () => 0,
          ),
        ),
      );
      sizes.forEach((size, i) => {
        if (size > SHADOW_FILE_BYTES) big.push(paths[at + i] as string);
        else bytes += size;
      });
    }
    if (fresh && bytes > SHADOW_MAX_BYTES) {
      const reason = `the folder holds more than ${Math.round(SHADOW_MAX_BYTES / 1024 / 1024)} MB`;
      await writeFile(marker, reason);
      throw new ShadowError(`not pictured: ${reason}`);
    }
    if (paths.length > 0 && paths.length <= PATHSPEC_ADD) {
      // The usual turn: a few changed files, named one by one. `add -A .` would visit every nested repository
      // (3.5 s with nothing to add in a checkout holding 60 worktrees, measured 2026-12-18).
      const named = paths.filter((path) => !big.includes(path));
      if (named.length > 0)
        await this.#run(
          ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
          `${named.join("\0")}\0`,
        );
    } else if (paths.length > 0) {
      // Many files (the first picture): big ones are left out by an exclude file of their own, anchored and
      // escaped; a pathspec per file would make `add` compare every file with every pathspec.
      const bigFile = join(this.dir, "vidar-big");
      await writeFile(
        bigFile,
        big.map((path) => `/${path.replace(/[\\*?[\]!#]/g, "\\$&").replace(/ $/, "\\ ")}\n`).join(""),
      );
      await this.#run(["-c", `core.excludesFile=${bigFile}`, "add", "-A", "."]);
    }
    return (await this.#run(["write-tree"])).trim();
  }

  /** Keeps a picture from git's cleanup: a ref names it (`refs/vidar/<name>`). */
  async keep(name: string, tree: string): Promise<void> {
    await this.#run(["update-ref", `refs/vidar/${name}`, tree]);
  }

  /** Lets a picture go. */
  async drop(name: string): Promise<void> {
    await this.#run(["update-ref", "-d", `refs/vidar/${name}`]).catch(() => undefined);
  }

  /** Stores bytes and returns their blob id. */
  async store(bytes: Uint8Array): Promise<string> {
    await this.#ready();
    return (await this.#run(["hash-object", "-w", "--stdin"], bytes)).trim();
  }

  /** The bytes of a stored blob. */
  async blob(id: string): Promise<Uint8Array> {
    const program = git();
    if (program === null) throw new ShadowError("git is not installed");
    const proc = Bun.spawn([program, "cat-file", "blob", id], {
      cwd: this.folder,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      env: { ...process.env, GIT_DIR: this.dir, GIT_CONFIG_NOSYSTEM: "1" },
    });
    const [bytes, code] = await Promise.all([new Response(proc.stdout).bytes(), proc.exited]);
    if (code !== 0) throw new ShadowError(`the snapshot of ${id} is gone`);
    return bytes;
  }

  /** The files that differ between two pictures, with the lines added and removed in text files. */
  async diff(before: string, after: string): Promise<ShadowFile[]> {
    if (before === after) return [];
    const status = (
      await this.#run(["diff-tree", "-r", "-z", "--no-renames", "--name-status", before, after])
    )
      .split("\0")
      .filter((part) => part !== "");
    const counts = (await this.#run(["diff-tree", "-r", "-z", "--no-renames", "--numstat", before, after]))
      .split("\0")
      .filter((part) => part !== "");
    const lines = new Map<string, { added?: number; removed?: number }>();
    for (const entry of counts) {
      const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(entry);
      if (!match) continue;
      const [, add, del, path] = match as unknown as [string, string, string, string];
      lines.set(path, add === "-" ? {} : { added: Number(add), removed: Number(del) });
    }
    const files: ShadowFile[] = [];
    for (let i = 0; i + 1 < status.length; i += 2) {
      const code = status[i] as string;
      const path = status[i + 1] as string;
      const change = code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : "modified";
      files.push({ path, change, ...lines.get(path) });
    }
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Which of `paths` the picture holds. */
  async holds(tree: string, paths: readonly string[]): Promise<Set<string>> {
    if (paths.length === 0) return new Set();
    // The whole listing, filtered here: a long list of paths would not fit on a command line.
    const wanted = new Set(paths);
    const out = await this.#run(["ls-tree", "-r", "-z", "--name-only", tree]);
    return new Set(out.split("\0").filter((path) => wanted.has(path)));
  }

  /** Puts `paths` back as the picture has them; a path the picture lacks is deleted. */
  async restore(tree: string, paths: readonly string[]): Promise<void> {
    const held = await this.holds(tree, paths);
    const back = paths.filter((path) => held.has(path));
    if (back.length > 0)
      await this.#run(
        ["checkout", tree, "--pathspec-from-file=-", "--pathspec-file-nul"],
        `${back.join("\0")}\0`,
      );
    const { rm } = await import("node:fs/promises");
    for (const path of paths) if (!held.has(path)) await rm(join(this.folder, path), { force: true });
  }

  /** Lets git pack and prune what no picture names any more, in the background. */
  tidy(): void {
    inBackground(this.#run(["gc", "--auto", "--quiet"]).catch(() => undefined));
  }
}

/** Work of the shadow repositories still running in the background (`tidy`, a folder's first picture). */
const background = new Set<Promise<unknown>>();

/** Keeps `work` among what `shadowSettled` waits for. */
export function inBackground(work: Promise<unknown>): void {
  background.add(work);
  void work.finally(() => background.delete(work));
}

/** Resolves once nothing runs in the background any more: before a store is removed (tests, shutdown). */
export async function shadowSettled(): Promise<void> {
  while (background.size > 0) await Promise.all([...background]);
}
