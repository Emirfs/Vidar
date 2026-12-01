import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The product was called `cockpit` before it was named Vidar (ADR 0030). Settings, folders and files made
 * under that name still work: `VIDAR_*` wins, the old `COCKPIT_*` variable is the fallback, and the old data
 * folder and database file are moved once on the first start under the new name.
 */
const LEGACY = "cockpit";

/** `VIDAR_<name>`, else the old `COCKPIT_<name>`. */
export function setting(
  name: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return env[`VIDAR_${name}`] || env[`COCKPIT_${name}`] || undefined;
}

function appDataDir(name: string): string {
  if (process.platform === "win32" && process.env.LOCALAPPDATA) return join(process.env.LOCALAPPDATA, name);
  return join(homedir(), ".local", "share", name);
}

/** Where the service keeps its database and log: `VIDAR_DATA_DIR`, else the per-user app data folder. */
export function dataDir(): string {
  return setting("DATA_DIR") ?? appDataDir("vidar");
}

/**
 * Downloads every Vidar service on this computer shares (SolidCraft's build and program, ADR 0023):
 * `VIDAR_CACHE_DIR`, else `$XDG_CACHE_HOME/vidar` or `~/.cache/vidar`. Not inside the data folder, so a
 * second data folder (a test, a worktree, `VIDAR_DATA_DIR`) does not download them again; and not under
 * AppData on Windows, which a packaged app's shell sees redirected, so every process finds the same copy.
 */
export function cacheDir(env: Record<string, string | undefined> = process.env): string {
  const own = setting("CACHE_DIR", env);
  if (own) return own;
  const xdg = process.platform === "win32" ? undefined : env.XDG_CACHE_HOME;
  return join(xdg || join(homedir(), ".cache"), "vidar");
}

/**
 * The old desktop installer's own files, which shared the per-user folder with the data. They stay where
 * they are so the old uninstaller still works.
 */
const INSTALLER_FILES = new Set(["cockpit-desktop.exe", "uninstall.exe"]);

/**
 * Makes the data folder ready and returns it with the database path. While the new folder holds no
 * `vidar.db`, everything in a data folder from the `cockpit` days is moved into it (the new folder may
 * already exist: the desktop installer puts the app in the same per-user folder), and `cockpit.db` (with its
 * WAL and shared memory files) is renamed to `vidar.db`. Nothing is copied and nothing is deleted; an entry
 * already in the new folder is left where it was.
 */
export function prepareDataDir(): { dir: string; db: string; moved: string[] } {
  const moved: string[] = [];
  let dir = dataDir();
  const legacyDir = appDataDir(LEGACY);
  if (!setting("DATA_DIR") && existsSync(legacyDir) && !existsSync(join(dir, "vidar.db"))) {
    mkdirSync(dir, { recursive: true });
    const names = readdirSync(legacyDir).filter((name) => !INSTALLER_FILES.has(name.toLowerCase()));
    // The database first: when it cannot move, the old folder stays in use and nothing else moves.
    const database = names.filter((name) => name.startsWith(`${LEGACY}.db`));
    try {
      for (const name of database)
        if (!existsSync(join(dir, name))) renameSync(join(legacyDir, name), join(dir, name));
      for (const name of names.filter((name) => !database.includes(name))) {
        if (existsSync(join(dir, name))) continue;
        try {
          renameSync(join(legacyDir, name), join(dir, name));
        } catch {
          // A file held open (the old launcher's `service.log`) stays behind; it is not needed.
        }
      }
      moved.push(`${legacyDir} → ${dir}`);
      try {
        rmdirSync(legacyDir);
      } catch {
        // Not empty: the old app's files, or something that could not move.
      }
    } catch (error) {
      dir = legacyDir;
      moved.push(`kept ${legacyDir}: its database could not be moved (${(error as Error).message}).`);
    }
  }
  mkdirSync(dir, { recursive: true });
  const db = join(dir, "vidar.db");
  const legacyDb = join(dir, `${LEGACY}.db`);
  if (!existsSync(db) && existsSync(legacyDb)) {
    for (const suffix of ["", "-wal", "-shm"])
      if (existsSync(legacyDb + suffix)) renameSync(legacyDb + suffix, db + suffix);
    moved.push(`${legacyDb} → ${db}`);
  }
  return { dir, db, moved };
}
