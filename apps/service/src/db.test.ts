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

test("upgrading to team mode makes everything so far the owner's, and removing a user hands it back", () => {
  const path = tempDbPath();
  const raw = new Database(path);
  for (const migration of MIGRATIONS.slice(0, 11)) raw.run(migration);
  raw.run("PRAGMA user_version = 11");
  raw.run(
    `INSERT INTO runs (id, workspace_id, cwd, engine, title, status, created_at, updated_at)
     VALUES ('r', 'personal', 'C:\\code', 'claude', 'Old run', 'done', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
  );
  raw.run(
    `INSERT INTO devices (id, workspace_id, name, token_hash, paired_at)
     VALUES ('d', 'personal', 'Phone', 'hash', '2026-11-01T00:00:00.000Z')`,
  );
  raw.close();

  const db = openDatabase(path);
  expect(db.listUsers()).toEqual([
    { id: "owner", name: "Owner", role: "owner", createdAt: expect.any(String) },
  ]);
  // Runs from before forwarding keep reaching the gateways.
  expect(db.listRuns(10)).toMatchObject([{ id: "r", ownerUserId: "owner", forward: true }]);
  expect(db.listDevices()).toMatchObject([{ id: "d", userId: "owner" }]);

  db.addUser({ id: "ana", name: "Ana", role: "member", createdAt: "2026-11-02T00:00:00.000Z" });
  db.addDevice({
    id: "d2",
    userId: "ana",
    name: "Ana's phone",
    tokenHash: "h2",
    pairedAt: "2026-11-02T00:00:00.000Z",
  });
  db.insertRun({
    id: "r2",
    cwd: "C:\\code",
    engine: "claude",
    ownerUserId: "ana",
    title: "Ana's run",
    status: "done",
    createdAt: "2026-11-02T00:00:00.000Z",
    updatedAt: "2026-11-02T00:00:00.000Z",
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
    forward: false,
  });
  expect(db.listRuns(10, "ana").map((r) => r.id)).toEqual(["r2"]);
  expect(db.removeUser("ana")).toEqual(["d2"]);
  expect(db.listUsers().map((u) => u.id)).toEqual(["owner"]);
  expect(db.getRun("r2")).toMatchObject({ ownerUserId: "owner" });
  expect(db.listDevices().map((d) => d.id)).toEqual(["d"]);
  db.close();
});

test("notebook revisions survive restart, reject stale writes and never cross users", () => {
  const path = tempDbPath();
  const db = openDatabase(path);
  db.addUser({ id: "member", name: "Member", role: "member", createdAt: new Date().toISOString() });
  expect(db.saveNotebook("member", 0, "private")).toBe(true);
  expect(db.saveNotebook("member", 0, "stale")).toBe(false);
  expect(db.saveNotebook("owner", 1, "overwrite")).toBe(false);
  expect(db.getNotebook("owner")).toEqual({ revision: 0, text: "" });
  db.close();
  const again = openDatabase(path);
  expect(again.getNotebook("member")).toEqual({ revision: 1, text: "private" });
  expect(again.saveNotebook("member", 1, "new")).toBe(true);
  expect(again.saveNotebook("member", 1, "old")).toBe(false);
  expect(again.getNotebook("member")).toEqual({ revision: 2, text: "new" });
  again.removeUser("member");
  expect(again.getNotebook("member")).toEqual({ revision: 0, text: "" });
  again.close();
});

test("memory retrieval isolates owners and projects across edits, forget and expiry", () => {
  const db = openDatabase(tempDbPath());
  try {
    const now = new Date().toISOString();
    db.addUser({ id: "peer", name: "Peer", role: "member", createdAt: now });
    for (const id of ["a", "b"]) db.addProject({ id, name: id, path: id, addedAt: now });
    const note = {
      id: crypto.randomUUID(),
      revision: 0,
      title: "Package notes",
      text: "Basalt",
      source: "Review",
    };
    expect(db.saveMemory("owner", { ...note, projectId: "a" })).toBe(true);
    expect(db.listMemory("peer", "Basalt", "a")).toEqual([]);
    expect(db.listMemory("owner", "Basalt", "b")).toEqual([]);
    expect(db.listMemory("owner", "Basalt")).toEqual([]);
    expect(db.listMemory("owner", "Basalt", "a")[0]?.source).toBe("Review");
    expect(db.saveMemory("peer", { ...note, revision: 1 })).toBe(false);
    expect(db.forgetMemory("peer", note.id, 1)).toBe(false);
    expect(db.saveMemory("owner", { ...note, revision: 1, text: "Marble" })).toBe(true);
    expect(db.listMemory("owner", "Basalt", "a")).toEqual([]);
    expect(db.listMemory("owner", "Marble", "b")[0]?.revision).toBe(2);
    expect(db.forgetMemory("owner", note.id, 1)).toBe(false);
    expect(db.forgetMemory("owner", note.id, 2)).toBe(true);
    expect(db.listMemory("owner", "Marble")).toEqual([]);
    expect(db.saveMemory("owner", { ...note, expiresAt: "2000-01-01T00:00:00Z" })).toBe(true);
    expect(db.listMemory("owner", "")).toEqual([]);
    expect(db.forgetMemory("owner", note.id, 1)).toBe(false);
  } finally {
    db.close();
  }
});
