import { existsSync, mkdirSync, renameSync } from "node:fs";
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
 * Makes the data folder ready and returns it with the database path. A data folder from the `cockpit` days
 * is moved to the new place when the new one does not exist yet, and `cockpit.db` (with its WAL and shared
 * memory files) is renamed to `vidar.db`. Nothing is copied and nothing is deleted.
 */
export function prepareDataDir(): { dir: string; db: string; moved: string[] } {
  const moved: string[] = [];
  let dir = dataDir();
  const legacyDir = appDataDir(LEGACY);
  if (!setting("DATA_DIR") && !existsSync(dir) && existsSync(legacyDir)) {
    try {
      renameSync(legacyDir, dir);
      moved.push(`${legacyDir} → ${dir}`);
    } catch (error) {
      // The old sign-in launcher holds `service.log` in the old folder open while the service starts, so
      // Windows refuses the move. Keep using the old folder; it moves once the launcher is reinstalled.
      dir = legacyDir;
      moved.push(
        `kept ${legacyDir}: it could not be moved (${(error as Error).message}). Run \`bun run service:autostart install\` once.`,
      );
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
