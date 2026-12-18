import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyMigration,
  BRAND_PALETTE_MIGRATION,
  CACHE_READ_REPAIR_MIGRATION,
  LEGACY_ENGINE_MIGRATION,
  MIGRATIONS,
  openDatabase,
  RUN_SCHEDULE_MIGRATION,
  USAGE_SESSION_MIGRATION,
} from "./db.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDbPath() {
  const dir = mkdtempSync(join(tmpdir(), "vidar-db-"));
  dirs.push(dir);
  return join(dir, "vidar.db");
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
  for (const migration of MIGRATIONS.slice(0, 4)) applyMigration(raw, migration);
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
  for (const migration of MIGRATIONS.slice(0, 11)) applyMigration(raw, migration);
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

test("notes survive restart, reject stale saves and never cross users", () => {
  const path = tempDbPath();
  const db = openDatabase(path);
  db.addUser({ id: "member", name: "Member", role: "member", createdAt: new Date().toISOString() });
  const note = db.createNote("member", "Ideas", "private");
  expect(note).toMatchObject({ title: "Ideas", text: "private", revision: 1, pinned: false });
  expect(db.updateNote("member", note.id, 1, "Ideas", "first edit")).toBe(true);
  expect(db.updateNote("member", note.id, 1, "Ideas", "stale")).toBe(false);
  expect(db.updateNote("owner", note.id, 2, "Ideas", "overwrite")).toBe(false);
  expect(db.getNote("owner", note.id)).toBeUndefined();
  expect(db.listNotes("owner")).toEqual([]);
  db.close();
  const again = openDatabase(path);
  expect(again.getNote("member", note.id)).toMatchObject({ revision: 2, text: "first edit" });
  const later = again.createNote(
    "member",
    "Later",
    "# Heading\n\nSome *text*.\n\n#idea\n- [x] one\n- [ ] two",
  );
  expect(again.pinNote("member", note.id, true)).toBe(true);
  // Pinned first, then the most recent; the list carries an excerpt, the tags and the checklist, not the text.
  expect(again.listNotes("member").map((n) => [n.id, n.pinned])).toEqual([
    [note.id, true],
    [later.id, false],
  ]);
  expect(again.listNotes("member")[1]).toMatchObject({
    excerpt: "Some text. one, two",
    tags: ["idea"],
    tasks: [1, 2],
  });
  expect(again.deleteNote("owner", later.id)).toBe(false);
  expect(again.deleteNote("member", later.id)).toBe(true);
  again.removeUser("member");
  expect(again.getNote("member", note.id)).toBeUndefined();
  again.close();
});

test("an old notebook becomes the user's first note", () => {
  const path = tempDbPath();
  // A database from just before migration 24 (notes): build it up to there, write a notebook, then open it.
  const NOTES_MIGRATION = 24;
  const before = new Database(path);
  before.run("PRAGMA user_version = 0");
  for (const sql of MIGRATIONS.slice(0, NOTES_MIGRATION - 1)) applyMigration(before, sql);
  before.run(`PRAGMA user_version = ${NOTES_MIGRATION - 1}`);
  before.run("INSERT INTO notebooks (user_id, revision, text) VALUES ('owner', 3, 'kept text')");
  before.close();
  const db = openDatabase(path);
  const [first] = db.listNotes("owner");
  expect(first).toMatchObject({ title: "Notebook", revision: 1 });
  expect(db.getNote("owner", first?.id ?? "")?.text).toBe("kept text");
  // Migration 56 indexed the notes already there.
  expect(db.searchNotes("owner", "kept").map((hit) => hit.noteId)).toEqual([first?.id ?? ""]);
  db.close();
});

test("note search reads the whole text, folds Turkish letters and shows where it matched", () => {
  const db = openDatabase(tempDbPath());
  db.addUser({ id: "member", name: "Member", role: "member", createdAt: new Date().toISOString() });
  const filler = "Lorem ipsum dolor sit amet. ".repeat(20);
  const long = db.createNote(
    "owner",
    "Long",
    `${filler}Then the IŞIK sensor on the\nKuşadası board.\n\n${filler}`,
  );
  const trip = db.createNote("owner", "Iğdır trip", "Packing list");
  const ligature = db.createNote("owner", "Release", "The ﬁnal ﬁx goes out in Şubat.");
  db.createNote("member", "Theirs", "ışık too");
  const marked = (query: string) =>
    db.searchNotes("owner", query).map((hit) => [hit.noteId, hit.mark && hit.snippet.slice(...hit.mark)]);

  // Far past the list's 160-character excerpt, any case, ı/I and ş/s folded, matched by a word's start.
  expect(marked("ışık")).toEqual([[long.id, "IŞIK"]]);
  expect(marked("isik")).toEqual([[long.id, "IŞIK"]]);
  expect(marked("KUSADA")).toEqual([[long.id, "Kuşadası"]]);
  expect(marked("subat")).toEqual([[ligature.id, "Şubat"]]);
  const [hit] = db.searchNotes("owner", "sensor");
  expect(hit?.snippet).toMatch(/^….*Then the IŞIK sensor on the Kuşadası board\. Lorem.*…$/);
  // A title-only match shows the text's start, unmarked; every word must match; nobody else's notes.
  expect(db.searchNotes("owner", "igdir")).toEqual([{ noteId: trip.id, snippet: "Packing list" }]);
  expect(marked("igdir sensor")).toEqual([]);
  expect(db.searchNotes("member", "isik").map((h) => h.noteId)).not.toContain(long.id);
  // Saves and deletes keep the index current.
  expect(db.updateNote("owner", trip.id, 1, "Iğdır trip", "Packing list and şemsiye")).toBe(true);
  expect(marked("şemsiye")).toEqual([[trip.id, "şemsiye"]]);
  expect(marked("packing")).toEqual([[trip.id, "Packing"]]);
  expect(db.deleteNote("owner", trip.id)).toBe(true);
  expect(marked("igdir")).toEqual([]);
  db.close();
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

test("the codename's engine id and ledger source become vidar in columns and stored documents", () => {
  const path = tempDbPath();
  openDatabase(path).close();
  const raw = new Database(path);
  raw.run(
    `INSERT INTO runs (id, workspace_id, cwd, engine, title, status, created_at, updated_at)
     VALUES ('r1', 'personal', 'C:/w', 'cockpit', 't', 'idle', '2026-01-01', '2026-01-01'),
            ('r2', 'personal', 'C:/w', 'claude', 't', 'idle', '2026-01-01', '2026-01-01')`,
  );
  raw.run(
    `INSERT INTO usage (id, workspace_id, at, day, source, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_is_estimate)
     VALUES ('u1', 'personal', '2026-01-01', '2026-01-01', 'cockpit', 'm', 1, 1, 0, 0, 0)`,
  );
  raw.run(
    `INSERT INTO tasks (id, workspace_id, task, created_at, updated_at)
     VALUES ('t1', 'personal', '{"title":"cockpit docs","engine":"cockpit","mode":"cockpit"}', '2026-01-01', '2026-01-01')`,
  );
  raw.run(`PRAGMA user_version = ${MIGRATIONS.indexOf(LEGACY_ENGINE_MIGRATION)}`);
  raw.close();

  openDatabase(path).close();
  const after = new Database(path);
  expect(after.query("SELECT id, engine FROM runs ORDER BY id").all()).toEqual([
    { id: "r1", engine: "vidar" },
    { id: "r2", engine: "claude" },
  ]);
  expect(after.query("SELECT source FROM usage").get()).toEqual({ source: "vidar" });
  expect(after.query("SELECT task FROM tasks").get()).toEqual({
    task: '{"title":"cockpit docs","engine":"vidar","mode":"vidar"}',
  });
  after.close();
});

test("saved appearances move to the Bone palette once, keeping everything else", () => {
  const path = tempDbPath();
  openDatabase(path).close();
  const raw = new Database(path);
  const saved = {
    version: 1,
    theme: "dark",
    textScale: 1.1,
    density: "compact",
    lineLength: "wide",
    accent: "violet",
    palette: "slate",
    uiFont: "geist",
    codeFont: "geist",
    shortcuts: {},
  };
  raw.run(
    "INSERT INTO ui_state (workspace_id, key, value, updated_at) VALUES ('personal', ?, ?, 'x'), ('personal', ?, ?, 'x')",
    ["preferences:owner", JSON.stringify(saved), "layout:owner", '{"palette":"slate"}'],
  );
  raw.run(`PRAGMA user_version = ${MIGRATIONS.indexOf(BRAND_PALETTE_MIGRATION)}`);
  raw.close();

  openDatabase(path).close();
  const after = new Database(path);
  const value = (key: string) =>
    JSON.parse((after.query("SELECT value FROM ui_state WHERE key = ?").get(key) as { value: string }).value);
  expect(value("preferences:owner")).toEqual({ ...saved, palette: "bone", accent: "auto" });
  expect(value("layout:owner")).toEqual({ palette: "slate" });
  after.close();
});

test("runs and chats from before cache reads were kept apart get theirs from the ledger", () => {
  const path = tempDbPath();
  openDatabase(path).close();
  const raw = new Database(path);
  raw.run(
    `INSERT INTO runs (id, workspace_id, cwd, engine, title, status, created_at, updated_at, input_tokens, output_tokens, cache_read_tokens)
     VALUES ('r1', 'personal', 'C:/w', 'vidar', 't', 'idle', '2026-11-27', '2026-11-27', 1000, 10, 0),
            ('r2', 'personal', 'C:/w', 'vidar', 't', 'idle', '2026-12-09', '2026-12-09', 500, 10, 400)`,
  );
  raw.run(
    `INSERT INTO chats (id, workspace_id, title, model, created_at, updated_at, input_tokens, output_tokens, cache_read_tokens)
     VALUES ('c1', 'personal', 't', 'm', '2026-12-01', '2026-12-01', 300, 5, 0)`,
  );
  const usage = (id: string, source: string, cacheRead: number) =>
    raw.run(
      `INSERT INTO usage (id, workspace_id, at, day, source, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_is_estimate)
       VALUES (?, 'personal', '2026-11-27', '2026-11-27', ?, 'm', 1, 1, ?, 0, 1)`,
      [id, source, cacheRead],
    );
  // From before the rename, from after it, and a ledger sum above the stored input.
  usage("cockpit:r1:a", "vidar", 600);
  usage("vidar:r1:b", "vidar", 300);
  usage("vidar:r2:a", "vidar", 400);
  usage("chat:c1:a", "chat", 900);
  // Claude Code's records name no run of Vidar's.
  usage("claude-code:msg:req", "claude-code", 5000);
  raw.run(`PRAGMA user_version = ${MIGRATIONS.indexOf(CACHE_READ_REPAIR_MIGRATION)}`);
  raw.close();

  openDatabase(path).close();
  const after = new Database(path);
  expect(after.query("SELECT id, cache_read_tokens AS cached FROM runs ORDER BY id").all()).toEqual([
    { id: "r1", cached: 900 },
    { id: "r2", cached: 400 },
  ]);
  expect(after.query("SELECT cache_read_tokens AS cached FROM chats").get()).toEqual({ cached: 300 });
  after.close();
});

test("earlier calls get their chat or run from their id, and a bot's chat its bot", () => {
  const path = tempDbPath();
  openDatabase(path).close();
  const raw = new Database(path);
  raw.run("INSERT INTO bots (id, bot, chat_id, updated_at) VALUES ('b1', '{}', 'c-bot', '2026-12-10')");
  const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const usage = (id: string, source: string) =>
    raw.run(
      `INSERT INTO usage (id, workspace_id, at, day, source, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_is_estimate)
       VALUES (?, 'personal', '2026-12-10T10:00:00.000Z', '2026-12-10', ?, 'm', 1, 1, 0, 0, 1)`,
      [id, source],
    );
  usage(`chat:c-bot:${uuid}`, "chat");
  usage(`memory:distill:chat:c-bot:${uuid}`, "memory");
  usage(`cockpit:r:1:${uuid}`, "vidar");
  usage(`chat:c-mine:${uuid}`, "chat");
  usage("claude-code:msg:req", "claude-code");
  raw.run(`PRAGMA user_version = ${MIGRATIONS.indexOf(USAGE_SESSION_MIGRATION)}`);
  raw.close();

  openDatabase(path).close();
  const after = new Database(path);
  expect(
    after.query("SELECT source, session_id AS session, bot_id AS bot FROM usage ORDER BY id").all(),
  ).toEqual([
    { source: "chat", session: "c-bot", bot: "b1" },
    { source: "chat", session: "c-mine", bot: null },
    { source: "claude-code", session: null, bot: null },
    { source: "vidar", session: "r:1", bot: null },
    { source: "memory", session: "c-bot", bot: "b1" },
  ]);
  after.close();
});

test("runs a schedule's kept fires name become its runs, and task runs run unattended", () => {
  const path = tempDbPath();
  openDatabase(path).close();
  const raw = new Database(path);
  raw.run(
    `INSERT INTO runs (id, workspace_id, cwd, engine, title, status, created_at, updated_at)
     VALUES ('fired', 'personal', 'C:/w', 'claude', 't', 'idle', '2026-12-01', '2026-12-01'),
            ('task', 'personal', 'C:/w', 'claude', 't', 'idle', '2026-12-02', '2026-12-02'),
            ('own', 'personal', 'C:/w', 'claude', 't', 'idle', '2026-12-03', '2026-12-03')`,
  );
  raw.run(
    "INSERT INTO schedules (id, workspace_id, schedule, created_at) VALUES ('s1', 'personal', '{}', '2026-12-01')",
  );
  raw.run(
    `INSERT INTO schedule_fires (id, schedule_id, at, fire)
     VALUES ('f1', 's1', '2026-12-01', '{"id":"f1","runId":"fired"}'), ('f2', 's1', '2026-12-02', '{"id":"f2"}')`,
  );
  raw.run(
    "INSERT INTO tasks (id, workspace_id, task, created_at, updated_at) VALUES ('t1', 'personal', '{}', 'x', 'x')",
  );
  raw.run("INSERT INTO task_runs (task_id, run_id, started_at) VALUES ('t1', 'task', 'x')");
  raw.run(`PRAGMA user_version = ${MIGRATIONS.indexOf(RUN_SCHEDULE_MIGRATION)}`);
  raw.close();

  const db = openDatabase(path);
  expect(db.getRun("fired")).toMatchObject({ scheduleId: "s1", unattended: true });
  expect(db.getRun("task")).toMatchObject({ unattended: true });
  expect(db.getRun("task")?.scheduleId).toBeUndefined();
  expect(db.getRun("own")?.unattended).toBeUndefined();
  expect(db.scheduleRun("s1")?.id).toBe("fired");
  // Removing runs takes their events and task links along.
  db.appendEvent("task", { seq: 1, at: "x", event: { kind: "status", status: "idle" } });
  db.deleteRuns(["task", "fired"]);
  expect(db.listRuns(10).map((r) => r.id)).toEqual(["own"]);
  expect(db.listEvents("task")).toEqual([]);
  expect(db.listTaskRuns()).toEqual([]);
  expect(db.scheduleRun("s1")).toBeUndefined();
  db.close();
});

test("a bot's or a box's chat drops the emoji in front of its title; other chats keep theirs", () => {
  const path = tempDbPath();
  openDatabase(path).close();
  const raw = new Database(path);
  const at = "2026-12-01T00:00:00.000Z";
  const chats: [string, string][] = [
    ["bot", "🤖 Support"],
    ["box", "📟 Lab"],
    ["mine", "🤖 robots I like"],
  ];
  for (const [id, title] of chats)
    raw.run(
      "INSERT INTO chats (id, workspace_id, title, model, created_at, updated_at) VALUES (?, 'personal', ?, 'm/x', ?, ?)",
      [id, title, at, at],
    );
  raw.run("INSERT INTO bots (id, bot, chat_id, updated_at) VALUES ('b1', '{}', 'bot', ?)", [at]);
  raw.run(
    "INSERT INTO esp_devices (id, workspace_id, label, created_at, chat_id) VALUES ('d1', 'personal', 'Lab', ?, 'box')",
    [at],
  );
  // Just before migration 66, the one that drops the emoji.
  raw.run("PRAGMA user_version = 65");
  raw.close();

  const db = openDatabase(path);
  expect(["bot", "box", "mine"].map((id) => db.getChat(id)?.title)).toEqual([
    "Support",
    "Lab",
    "🤖 robots I like",
  ]);
  db.close();
});

test("runs that failed without using a token are listed apart, so they cannot push real ones out", () => {
  const db = openDatabase(tempDbPath());
  db.addUser({ id: "ana", name: "Ana", role: "member", createdAt: "2026-12-01T00:00:00.000Z" });
  const add = (id: string, minute: number, failed: boolean, tokens: number, ownerUserId = "owner") =>
    db.insertRun({
      id,
      cwd: "C:/w",
      engine: "vidar",
      ownerUserId,
      title: id,
      status: failed ? "failed" : "idle",
      createdAt: new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString(),
      updatedAt: new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString(),
      inputTokens: tokens,
      outputTokens: 0,
      costUsd: 0,
      costIsEstimate: false,
      forward: false,
    });
  add("real-old", 0, false, 10);
  // A failure that reached the model stays with the real runs.
  add("failed-used", 1, true, 10);
  add("ana", 2, false, 10, "ana");
  for (let i = 0; i < 5; i++) add(`dead-${i}`, 10 + i, true, 0);
  add("real-new", 20, false, 0);

  expect(db.listRuns(3).map((r) => r.id)).toEqual(["real-new", "dead-4", "dead-3"]);
  expect(db.listRuns(3, undefined, 2).map((r) => r.id)).toEqual([
    "real-new",
    "dead-4",
    "dead-3",
    "ana",
    "failed-used",
  ]);
  expect(db.listRuns(10, "ana", 1).map((r) => r.id)).toEqual(["ana"]);
  db.close();
});

test("runs are listed by their last activity, and unused failures are found by how long they rested", () => {
  const db = openDatabase(tempDbPath());
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();
  const add = (id: string, created: number, updated: number, failed = false, tokens = 10) =>
    db.insertRun({
      id,
      cwd: "C:/w",
      engine: "vidar",
      ownerUserId: "owner",
      title: id,
      status: failed ? "failed" : "idle",
      createdAt: at(created),
      updatedAt: at(updated),
      inputTokens: tokens,
      outputTokens: 0,
      costUsd: 0,
      costIsEstimate: false,
      forward: false,
    });
  // A schedule's conversation: started first, followed up last.
  add("schedule-run", 0, 50);
  add("newer", 10, 10);
  add("dead-old", 1, 2, true, 0);
  add("dead-new", 40, 40, true, 0);
  add("used-failure-old", 3, 3, true);

  expect(db.listRuns(2).map((r) => r.id)).toEqual(["schedule-run", "dead-new"]);
  expect(db.listRuns(1, undefined, 1).map((r) => r.id)).toEqual(["schedule-run", "dead-new"]);
  // A failure that used tokens is a real conversation; it is never removed by age.
  expect(db.unusedRunsBefore(at(5))).toEqual(["dead-old"]);
  expect(db.unusedRunsBefore(at(60)).sort()).toEqual(["dead-new", "dead-old"]);
  db.close();
});
