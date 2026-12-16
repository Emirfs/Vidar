import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@vidar/llm";
import { scriptedAnswer } from "@vidar/llm/testing";
import { type Bot, type FreshStartProgress, OWNER_USER_ID } from "@vidar/protocol";
import { ChatImports } from "./chat-imports.ts";
import { ClaudeCodeMemory } from "./claude-code-memory.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { chatTranscript, Distiller, type DistillSource } from "./distill.ts";
import { FreshStart } from "./fresh-start.ts";
import { Memories } from "./memory.ts";
import { fakeLlm } from "./testing.ts";

const MODEL = "fake/echo-1";
const NOW = Date.parse("2026-12-01T12:00:00Z");
const LONG = "Checked the loop. ".repeat(120);
let root: string;
let claude: string;
let db: ServiceDatabase;
let memories: Memories;
let imports: ChatImports;
let distiller: Distiller;
let calls: CallRequest[];
let script: AssistantMessage[];
let progress: FreshStartProgress[];
let deleted: string[];
let fresh: FreshStart;

/** Chats of registered boxes, and the gateway's chat. */
const BOX_CHATS = new Set(["c-box"]);
const DEVICES = new Set(["klima-mhi"]);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vidar-fresh-start-"));
  claude = join(root, ".claude");
  db = openDatabase(":memory:");
  memories = new Memories(db, () => {});
  imports = new ChatImports(
    db,
    db.imports,
    () => {},
    () => new Date(NOW),
    join(root, "temp"),
  );
  calls = [];
  script = [];
  progress = [];
  deleted = [];
  const chatSource = (id: string): DistillSource | undefined => {
    const row = db.getChat(id);
    const bot = db.listBots().find((r) => r.chatId === id)?.bot;
    return row
      ? {
          ref: `chat:${id}`,
          ownerUserId: row.ownerUserId,
          model: row.model,
          ...(bot ? { tags: [bot.name] } : {}),
          read: (afterSeq) => chatTranscript(db, id, afterSeq),
        }
      : undefined;
  };
  distiller = new Distiller(db, fakeLlm({ calls, script }), memories, (ref) =>
    ref.startsWith("claude-code:") ? sessions.source(ref.slice("claude-code:".length)) : undefined,
  );
  const sessions = new ClaudeCodeMemory(
    db,
    imports,
    distiller,
    () => {},
    () => NOW,
  );
  fresh = new FreshStart({
    db,
    imports,
    distiller,
    memories,
    chatSource,
    sessionSource: (id) => sessions.source(id),
    runSource: () => undefined,
    bots: {
      botOfChat: (chatId) => db.listBots().find((r) => r.chatId === chatId)?.bot,
      remove: (botId) => {
        db.removeBot(botId);
      },
    },
    deviceExists: (deviceId) => DEVICES.has(deviceId),
    deviceChat: (chatId) => BOX_CHATS.has(chatId),
    gatewayChats: () => ["c-telegram"],
    deleteChats: async (chatIds) => {
      for (const chatId of chatIds) {
        deleted.push(chatId);
        db.deleteChat(chatId);
      }
    },
    projectOf: () => undefined,
    dataDir: root,
    progress: (p) => progress.push(p),
    now: () => new Date(NOW),
  });
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function chat(id: string, at: string, extra: { pinned?: true } = {}) {
  db.insertChat({
    id,
    title: `Chat ${id}`,
    ownerUserId: OWNER_USER_ID,
    model: MODEL,
    createdAt: at,
    updatedAt: at,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
    forward: false,
    ...extra,
  });
  db.appendChatMessage(id, { seq: 1, at, role: "user", text: `What about ${id}?` });
  db.appendChatMessage(id, { seq: 2, at, role: "assistant", text: `${id}: ${LONG}` });
}

function bot(id: string, name: string, chatId: string, deviceId?: string) {
  const at = "2026-11-01T00:00:00.000Z";
  const row: Bot = {
    id,
    name,
    handle: id,
    role: deviceId ? "device" : "lead",
    job: "Watch things.",
    instructions: "",
    model: MODEL,
    workspace: join(root, id),
    enabled: false,
    paused: false,
    ...(deviceId ? { deviceId } : {}),
    createdAt: at,
    updatedAt: at,
  };
  db.saveBot({ bot: row, chatId });
}

/** A Claude Code session file: a prompt and a long answer written at `at`. */
function session(id: string, at: string, more = "") {
  const cwd = join(root, "work");
  const dir = join(claude, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const entry = (uuid: string, parentUuid: string | null, role: "user" | "assistant", text: string) =>
    JSON.stringify({
      type: role,
      uuid,
      parentUuid,
      cwd,
      timestamp: at,
      message: { role, content: role === "user" ? text : [{ type: "text", text }] },
    });
  writeFileSync(
    join(dir, `${id}.jsonl`),
    [
      entry(`${id}-u`, null, "user", `Why does ${id} fail?`),
      entry(`${id}-a`, `${id}-u`, "assistant", `${id} failed on the parser. ${LONG}`),
      ...(more ? [entry(`${id}-u2`, `${id}-a`, "user", more)] : []),
    ].join("\n"),
  );
}

const sync = () =>
  imports.claudeCode(OWNER_USER_ID, { dryRun: false, model: MODEL, memories: false }, claude, memories);

const cards = (cost: number, text: string) =>
  scriptedAnswer(JSON.stringify([{ kind: "decision", title: text, text }]), {
    usage: {
      input: 1_000,
      output: 100,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1_100,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
    },
  });

test("everything is distilled: old Claude Code sessions too, distilled chats skipped, lessons as cards", async () => {
  // A session older than the quiet path's 30 days, and a Vidar chat distilled before.
  session("s-old", "2026-08-01T10:00:00Z");
  sync();
  chat("c-new", "2026-11-30T10:00:00.000Z");
  chat("c-done", "2026-11-29T10:00:00.000Z");
  db.setUiValue("distilled:chat:c-done", 2);
  bot("b-gone", "Scout", "c-gone");
  chat("c-gone", "2026-11-28T10:00:00.000Z");
  db.addBotLesson("b-gone", {
    id: "l1",
    text: "Ask before restarting a box.",
    at: "2026-11-01T00:00:00.000Z",
  });

  expect(fresh.counts()).toEqual({ chats: 4, sessions: 1, notInMemory: 3, runs: 0, lessons: 1 });
  script.push(
    cards(0.5, "The parser keeps its last line."),
    cards(0.5, "Boxes restart only at night."),
    cards(0.5, "The lexer handles tabs now."),
  );
  const end = await fresh.start(30);

  expect(end).toMatchObject({ state: "finished", done: 3, total: 3, spentUsd: 1.5, cards: 4 });
  // Newest first, each source once; the chat distilled before is not read again.
  expect(calls.map((call) => call.sessionId)).toEqual([
    "distill:chat:c-new",
    "distill:chat:c-gone",
    "distill:claude-code:s-old",
  ]);
  const all = memories.search(OWNER_USER_ID, "", undefined, 100);
  expect(all.find((card) => card.source === "claude-code:s-old")?.tags).toContain("claude-code");
  expect(all.find((card) => card.source === "chat:c-gone")?.tags).toContain("scout");
  expect(all.find((card) => card.source === "bot:b-gone")).toMatchObject({
    kind: "lesson",
    text: "Ask before restarting a box.",
  });
  expect(fresh.counts()).toEqual({ chats: 4, sessions: 1, notInMemory: 0, runs: 0, lessons: 0 });

  // Again: nothing left to pay for, no lesson twice.
  expect(await fresh.start(30)).toMatchObject({ state: "finished", total: 0, cards: 0 });
  expect(calls).toHaveLength(3);
});

test("distilling everything stops at the cap and holds the quiet path off meanwhile", async () => {
  chat("c-1", "2026-11-30T10:00:00.000Z");
  chat("c-2", "2026-11-29T10:00:00.000Z");
  chat("c-3", "2026-11-28T10:00:00.000Z");
  script.push(
    cards(0.6, "The parser keeps its last line."),
    cards(0.6, "Boxes restart only at night."),
    cards(0.6, "The lexer handles tabs now."),
  );
  const running = fresh.start(1);
  expect(distiller.held).toBe(true);
  expect(() => fresh.start(1)).toThrow("Everything is being distilled already.");
  const end = await running;
  expect(end).toMatchObject({ state: "capped", done: 2, total: 3, spentUsd: 1.2 });
  expect(calls).toHaveLength(2);
  expect(distiller.held).toBe(false);
  expect(fresh.counts().notInMemory).toBe(1);
});

test("progress goes out a few times a second while it runs, and its end at once", async () => {
  for (let i = 0; i < 40; i++)
    chat(`c-${i}`, `2026-11-${String(10 + (i % 20)).padStart(2, "0")}T10:00:00.000Z`);
  const started = Date.now();
  const end = await fresh.start(30);
  const elapsed = Date.now() - started;
  expect(end).toMatchObject({ state: "finished", done: 40, total: 40 });
  expect(progress.at(-1)).toMatchObject({ state: "finished", done: 40 });
  // The first, one per quarter second at most, and the end.
  expect(progress.length).toBeLessThanOrEqual(2 + Math.ceil(elapsed / 250));
});

test("a source the model gives nothing readable for is counted and left for the next run", async () => {
  chat("c-1", "2026-11-30T10:00:00.000Z");
  script.push(scriptedAnswer("Sorry, nothing to say."));
  expect(await fresh.start(30)).toMatchObject({ state: "finished", done: 1, total: 1, skipped: 1, cards: 0 });
  expect(fresh.counts().notInMemory).toBe(1);
});

test("clearing backs up first and keeps kept bots, boxes, the gateway, pinned chats, usage and memory", async () => {
  bot("b-box", "Mitsubshi", "c-box", "klima-mhi");
  bot("b-keep", "Toshiba", "c-keep");
  bot("b-gone", "Scout", "c-gone");
  bot("b-stale", "Old box", "c-stale", "gone-device");
  db.addBotLesson("b-gone", { id: "l1", text: "Ask first.", at: "2026-11-01T00:00:00.000Z" });
  for (const id of ["c-box", "c-keep", "c-gone", "c-stale", "c-telegram", "c-plain"])
    chat(id, "2026-11-30T10:00:00.000Z");
  chat("c-pinned", "2026-11-30T10:00:00.000Z", { pinned: true });
  session("s-1", "2026-11-20T10:00:00Z");
  sync();
  const card = memories.retain(OWNER_USER_ID, "The north site has two boxes.", []);
  db.recordUsage([
    {
      id: "u1",
      at: "2026-11-30T10:00:00.000Z",
      source: "chat",
      model: MODEL,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.25,
      costIsEstimate: false,
      sessionId: "c-gone",
      botId: "b-gone",
    },
  ]);

  // The box's bot stays with its box even when it is not ticked.
  const plan = await fresh.clear(["b-keep"], true);
  expect(plan).toEqual({
    chatsDeleted: 4,
    sessionsDeleted: 1,
    chatsKept: 4,
    pinnedKept: 1,
    botsDeleted: ["Scout", "Old box"],
    botsKept: ["Mitsubshi", "Toshiba"],
  });
  expect(deleted).toEqual([]);

  const sessionChat = imports.sessionChat(OWNER_USER_ID, "s-1") ?? "no session chat";
  const report = await fresh.clear(["b-keep"], false);
  expect(report.backupPath).toBe(join(root, `backup-${stamp()}`, "vidar.db"));
  expect(existsSync(report.backupPath ?? "")).toBe(true);
  const backup = openDatabase(report.backupPath ?? "");
  expect(backup.listAllChats(OWNER_USER_ID)).toHaveLength(8);
  backup.close();

  expect(new Set(deleted)).toEqual(new Set(["c-gone", "c-stale", "c-plain", sessionChat]));
  expect(
    db
      .listAllChats(OWNER_USER_ID)
      .map((c) => c.id)
      .sort(),
  ).toEqual(["c-box", "c-keep", "c-pinned", "c-telegram"]);
  expect(db.listBots().map((r) => r.bot.name)).toEqual(["Mitsubshi", "Toshiba"]);
  expect(db.listBotLessons("b-gone")).toEqual([]);
  expect(memories.search(OWNER_USER_ID, "", undefined, 10).map((c) => c.id)).toEqual([card.id]);
  expect(db.ledgerRows("2026-01-01T00:00:00.000Z")).toMatchObject([
    { sessionId: "c-gone", botId: "b-gone", calls: 1, billedUsd: 0.25 },
  ]);
});

test("a cleared Claude Code session stays out of the next read until Claude Code writes to it again", async () => {
  session("s-1", "2026-11-20T10:00:00Z");
  sync();
  db.setUiValue("distilled:claude-code:s-1", 2);
  await fresh.clear([], false);
  expect(imports.sessions(OWNER_USER_ID)).toEqual([]);

  expect(sync()).toMatchObject({ conversations: 0, added: 0 });
  expect(db.listAllChats(OWNER_USER_ID)).toEqual([]);

  // Written to again: it comes back, and only what is new is left to distil.
  session("s-1", "2026-11-25T10:00:00Z", `Now the lexer. ${LONG}`);
  expect(sync()).toMatchObject({ conversations: 1, added: 1 });
  expect(imports.sessions(OWNER_USER_ID).map((s) => s.sessionId)).toEqual(["s-1"]);
  expect(distiller.pending("claude-code:s-1")).toBeGreaterThan(0);
  expect(distiller.pending("claude-code:s-1")).toBeLessThan(LONG.length + 100);
});

test("nothing is deleted when the backup fails", async () => {
  bot("b-gone", "Scout", "c-gone");
  chat("c-gone", "2026-11-30T10:00:00.000Z");
  // The backup folder's name is taken by a file.
  writeFileSync(join(root, `backup-${stamp()}`), "");
  await expect(fresh.clear([], false)).rejects.toThrow("The backup failed, so nothing was deleted");
  expect(deleted).toEqual([]);
  expect(db.listBots()).toHaveLength(1);
});

/** `yyyymmdd-hhmmss` of `NOW` in local time, as the backup folder is named. */
function stamp(): string {
  const at = new Date(NOW);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
}
