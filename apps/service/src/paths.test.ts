import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareDataDir, setting } from "./paths.ts";

const KEYS = ["LOCALAPPDATA", "HOME", "USERPROFILE", "VIDAR_DATA_DIR", "COCKPIT_DATA_DIR"] as const;
let saved: Record<string, string | undefined>;
let root: string;

/** Where the per-user app data folders are on this platform, with the home folder pointed at `root`. */
const appData = () => (process.platform === "win32" ? root : join(root, ".local", "share"));

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  root = mkdtempSync(join(tmpdir(), "vidar-paths-"));
  process.env.LOCALAPPDATA = root;
  process.env.HOME = root;
  process.env.USERPROFILE = root;
  delete process.env.VIDAR_DATA_DIR;
  delete process.env.COCKPIT_DATA_DIR;
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(root, { recursive: true, force: true });
});

test("the data folder and database from the cockpit days move to their new names once", () => {
  const legacy = join(appData(), "cockpit");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "cockpit.db"), "db");
  writeFileSync(join(legacy, "cockpit.db-wal"), "wal");
  writeFileSync(join(legacy, "service.log"), "log");

  const first = prepareDataDir();
  expect(first.dir).toBe(join(appData(), "vidar"));
  expect(first.db).toBe(join(first.dir, "vidar.db"));
  expect(readFileSync(first.db, "utf8")).toBe("db");
  expect(readFileSync(`${first.db}-wal`, "utf8")).toBe("wal");
  expect(readFileSync(join(first.dir, "service.log"), "utf8")).toBe("log");
  expect(existsSync(legacy)).toBe(false);
  expect(first.moved).toHaveLength(2);

  expect(prepareDataDir().moved).toEqual([]);
});

test("a new data folder is left alone even when an old one is still there", () => {
  mkdirSync(join(appData(), "cockpit"), { recursive: true });
  mkdirSync(join(appData(), "vidar"), { recursive: true });
  const { dir, moved } = prepareDataDir();
  expect(dir).toBe(join(appData(), "vidar"));
  expect(moved).toEqual([]);
  expect(existsSync(join(appData(), "cockpit"))).toBe(true);
});

test("VIDAR_ settings win and the old COCKPIT_ names still work", () => {
  expect(setting("PORT", { COCKPIT_PORT: "7000" })).toBe("7000");
  expect(setting("PORT", { COCKPIT_PORT: "7000", VIDAR_PORT: "7001" })).toBe("7001");
  expect(setting("PORT", {})).toBeUndefined();

  process.env.COCKPIT_DATA_DIR = join(root, "custom");
  expect(prepareDataDir().dir).toBe(join(root, "custom"));
});
