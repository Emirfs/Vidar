/**
 * Finds the git repositories on this computer so the folder pickers and the Projects page can offer them
 * without the owner typing a path. The walk runs in the background, never blocks the service, and its
 * last answer is kept in a file so the list is there the moment the service starts.
 */
import { type Dirent, existsSync, readFileSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathKey } from "./projects.ts";

/** How deep below a root the walk looks: `C:\Users\me\Documents\GitHub\team\repo` is 6. */
export const SCAN_DEPTH = 6;
/** A ceiling on folders read per scan, so a huge disk cannot keep the walk going for long. */
export const SCAN_FOLDER_LIMIT = 200_000;
/** How often the computer is walked again while the service runs. */
export const RESCAN_MS = 30 * 60_000;
const PARALLEL_READS = 16;

/**
 * Folders that never hold the owner's own repositories, or hold so many files that walking them costs
 * more than it finds: the system, installed programs, caches and package folders. Compared lower-case.
 */
const SKIPPED = new Set([
  "windows",
  "program files",
  "program files (x86)",
  "programdata",
  "system volume information",
  "recovery",
  "perflogs",
  "msocache",
  "config.msi",
  "intel",
  "amd",
  "nvidia",
  "appdata",
  "application data",
  "local settings",
  "node_modules",
  "bower_components",
  "vendor",
  "target",
  "build",
  "dist",
  "out",
  "venv",
  "__pycache__",
  "site-packages",
  "library",
]);

/** A folder name the walk does not enter: hidden (`.cache`), system (`$Recycle.Bin`) or in `SKIPPED`. */
export function skippedFolder(name: string): boolean {
  return name.startsWith(".") || name.startsWith("$") || SKIPPED.has(name.toLowerCase());
}

/**
 * Where the walk starts when `VIDAR_PROJECT_ROOTS` is not set: every local fixed disk on Windows (not
 * network shares, CD drives or USB sticks), the home folder elsewhere.
 */
export async function defaultScanRoots(): Promise<string[]> {
  if (process.platform !== "win32") return [homedir()];
  try {
    const child = Bun.spawn(
      [
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { $_.DeviceID }",
      ],
      { stdout: "pipe", stderr: "ignore", windowsHide: true },
    );
    const text = await new Response(child.stdout).text();
    await child.exited;
    const drives = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^[A-Z]:$/i.test(line))
      .map((drive) => `${drive.toUpperCase()}\\`);
    if (drives.length > 0) return drives;
  } catch {}
  // Without PowerShell: the home folder's disk and any other letter that answers, skipping A: and B:.
  const letters = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((letter) => `${letter}:\\`);
  return letters.filter((root) => existsSync(root));
}

/**
 * The git repositories at most `depth` folders below each root, sorted. A folder with a `.git` (a folder,
 * or a file for a worktree or submodule) is a repository and is not entered further. Links and junctions
 * are not followed, so a loop cannot trap the walk; unreadable folders are skipped.
 */
export async function scanRepositories(
  roots: readonly string[],
  { depth = SCAN_DEPTH, limit = SCAN_FOLDER_LIMIT }: { depth?: number; limit?: number } = {},
): Promise<string[]> {
  const found = new Map<string, string>();
  const seen = new Set<string>();
  const queue: { dir: string; level: number }[] = [];
  for (const root of roots) {
    const dir = resolve(root);
    if (seen.has(pathKey(dir))) continue;
    seen.add(pathKey(dir));
    queue.push({ dir, level: 0 });
  }
  let read = 0;
  const visit = async ({ dir, level }: { dir: string; level: number }) => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((entry) => entry.name === ".git")) {
      found.set(pathKey(dir), dir);
      return;
    }
    if (level >= depth) return;
    for (const entry of entries) {
      if (!entry.isDirectory() || skippedFolder(entry.name)) continue;
      const child = join(dir, entry.name);
      const key = pathKey(child);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ dir: child, level: level + 1 });
    }
  };
  // A few reads at a time: fast on an SSD, and the service stays responsive meanwhile.
  const worker = async () => {
    while (queue.length > 0 && read < limit) {
      const next = queue.shift();
      if (!next) break;
      read += 1;
      await visit(next);
    }
  };
  while (queue.length > 0 && read < limit) await Promise.all(Array.from({ length: PARALLEL_READS }, worker));
  return [...found.values()].sort((a, b) => a.localeCompare(b));
}

/**
 * Keeps the list of repositories found on this computer: read from `cacheFile` at once, walked again in
 * the background at start and every `RESCAN_MS`, and `onChange` is called when the list changed.
 */
export class RepositoryScanner {
  private list: string[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly options: {
      /** Where to look; undefined means `defaultScanRoots()`. */
      roots: readonly string[] | undefined;
      /** Where the last list is kept between starts; undefined keeps it in memory only (tests). */
      cacheFile: string | undefined;
      onChange: () => void;
    },
  ) {
    this.list = this.readCache();
  }

  /** The repositories found so far, sorted. */
  repositories(): readonly string[] {
    return this.list;
  }

  /** Walks now and then every `RESCAN_MS`. */
  start(): void {
    void this.rescan();
    this.timer = setInterval(() => void this.rescan(), RESCAN_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  /** Walks the roots again; a walk already under way is joined rather than started twice. */
  rescan(): Promise<void> {
    this.running ??= this.walk().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async walk(): Promise<void> {
    try {
      const roots = this.options.roots ?? (await defaultScanRoots());
      const list = await scanRepositories(roots);
      if (this.stopped) return;
      if (list.length === this.list.length && list.every((path, i) => path === this.list[i])) return;
      this.list = list;
      this.writeCache();
      this.options.onChange();
    } catch (error) {
      console.warn(`repository scan failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private readCache(): string[] {
    const file = this.options.cacheFile;
    if (!file || !existsSync(file)) return [];
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      return Array.isArray(parsed)
        ? parsed.filter((entry): entry is string => typeof entry === "string")
        : [];
    } catch {
      return [];
    }
  }

  private writeCache(): void {
    const file = this.options.cacheFile;
    if (!file) return;
    try {
      writeFileSync(file, JSON.stringify(this.list));
    } catch {}
  }
}
