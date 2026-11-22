import { homedir } from "node:os";
import { join } from "node:path";

/** Where the service keeps its database and log: `COCKPIT_DATA_DIR`, else the per-user app data folder. */
export function dataDir(): string {
  if (process.env.COCKPIT_DATA_DIR) return process.env.COCKPIT_DATA_DIR;
  if (process.platform === "win32" && process.env.LOCALAPPDATA)
    return join(process.env.LOCALAPPDATA, "cockpit");
  return join(homedir(), ".local", "share", "cockpit");
}
