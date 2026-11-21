import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, openDatabase } from "./db.ts";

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

test("upgrading to folder-based runs keeps every run and its events, and removing a project no longer deletes them", () => {
  const path = tempDbPath();
  const raw = new Database(path);
  raw.run("PRAGMA foreign_keys = ON");
  for (const migration of MIGRATIONS.slice(0, 4)) raw.run(migration);
  raw.run("PRAGMA user_version = 4");
  raw.run(
    "INSERT INTO projects (id, workspace_id, name, path, added_at) VALUES ('p', 'personal', 'app', 'C:\\code\\app', '2026-11-01T00:00:00.000Z')",
  );
  raw.run(
    `INSERT INTO runs (id, project_id, engine, title, status, created_at, updated_at)
     VALUES ('r', 'p', 'claude', 'Fix it', 'done', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:01.000Z')`,
  );
  raw.run(
    `INSERT INTO run_events (run_id, seq, at, event) VALUES ('r', 1, '2026-11-01T00:00:00.000Z', '{"kind":"message","role":"user","text":"Fix it"}')`,
  );
  raw.close();

  const db = openDatabase(path);
  expect(db.listRuns(10)).toMatchObject([{ id: "r", cwd: "C:\\code\\app", title: "Fix it", status: "done" }]);
  expect(db.listEvents("r")).toHaveLength(1);
  db.removeProject("p");
  expect(db.listRuns(10)).toHaveLength(1);
  expect(db.listEvents("r")).toHaveLength(1);
  expect(db.recentFolders(5)).toEqual(["C:\\code\\app"]);
  db.close();
});
