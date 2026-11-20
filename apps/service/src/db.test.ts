import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "./db.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDbPath() {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-db-"));
  dirs.push(dir);
  return join(dir, "cockpit.db");
}

test("reopening an existing database keeps its data and does not re-run migrations", () => {
  const path = tempDbPath();
  openDatabase(path).close();
  const reopened = openDatabase(path);
  expect(reopened.countWorkspaces()).toBe(1);
  reopened.close();
});

test("a database written by a newer service is refused instead of being modified", () => {
  const path = tempDbPath();
  openDatabase(path).close();
  const raw = new Database(path);
  raw.run("PRAGMA user_version = 99");
  raw.close();
  expect(() => openDatabase(path)).toThrow(/newer than this service/);
});
