import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { OWNER_USER_ID } from "@vidar/protocol";
import { ChatImports } from "./chat-imports.ts";
import { frontMatter, promptText, readClaudeCode, readSession } from "./claude-code-import.ts";
import { ClaudeCodeSync } from "./claude-code-sync.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Memories } from "./memory.ts";

const MODEL = "anthropic/claude-sonnet-5-5";
let root: string;
let work: string;
let db: ServiceDatabase;
let memories: Memories;
let imports: ChatImports;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vidar-claude-code-"));
  work = join(root, "work");
  mkdirSync(work);
  db = openDatabase(":memory:");
  memories = new Memories(db, () => {});
  imports = new ChatImports(
    db,
    db.imports,
    () => {},
    () => new Date("2026-12-01T12:00:00Z"),
  );
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const lines = (...entries: object[]) => entries.map((entry) => JSON.stringify(entry)).join("\n");

/** A session in the shape Claude Code writes: one entry per block, chained by `parentUuid`. */
function session(cwd: string) {
  return lines(
    { type: "custom-title", customTitle: "Fix the parser", sessionId: "s1" },
    {
      type: "user",
      uuid: "u1",
      parentUuid: null,
      timestamp: "2026-11-20T10:00:00Z",
      cwd,
      message: {
        role: "user",
        content: "<system-reminder>context</system-reminder>The parser drops the last line.",
      },
    },
    {
      type: "assistant",
      uuid: "a1",
      parentUuid: "u1",
      timestamp: "2026-11-20T10:00:05Z",
      message: { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "x" }] },
    },
    {
      type: "assistant",
      uuid: "a2",
      parentUuid: "a1",
      timestamp: "2026-11-20T10:00:06Z",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "parse.ts" } }],
      },
    },
    {
      type: "user",
      uuid: "u2",
      parentUuid: "a2",
      timestamp: "2026-11-20T10:00:07Z",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "1 line" }] },
    },
    // A subagent's traffic and Claude Code's own notes stay out.
    {
      type: "user",
      uuid: "side",
      parentUuid: "u2",
      isSidechain: true,
      timestamp: "2026-11-20T10:00:08Z",
      message: { role: "user", content: "subagent prompt" },
    },
    {
      type: "user",
      uuid: "meta",
      parentUuid: "u2",
      isMeta: true,
      timestamp: "2026-11-20T10:00:08Z",
      message: { role: "user", content: "Caveat: generated" },
    },
    {
      type: "assistant",
      uuid: "a3",
      parentUuid: "meta",
      timestamp: "2026-11-20T10:00:09Z",
      message: { role: "assistant", content: [{ type: "text", text: "Found it: the loop stops early." }] },
    },
    {
      type: "assistant",
      uuid: "a4",
      parentUuid: "a3",
      timestamp: "2026-11-20T10:00:10Z",
      message: { role: "assistant", content: [{ type: "text", text: "Fixed." }] },
    },
    // An edited prompt: the branch Claude Code shows ends at the newest entry, so this one is left out.
    {
      type: "user",
      uuid: "old",
      parentUuid: "a4",
      timestamp: "2026-11-20T10:01:00Z",
      message: { role: "user", content: "an abandoned prompt" },
    },
    {
      type: "user",
      uuid: "u3",
      parentUuid: "a4",
      timestamp: "2026-11-20T10:02:00Z",
      message: {
        role: "user",
        content: "<command-name>/review</command-name><command-args>parse.ts</command-args>",
      },
    },
  );
}

test("a prompt loses what Claude Code added; a slash command reads as typed", () => {
  expect(promptText("<system-reminder>x</system-reminder>\nHello")).toBe("Hello");
  expect(promptText("<command-message>clear</command-message><command-name>/clear</command-name>")).toBe(
    "/clear",
  );
  expect(promptText("<local-command-stdout>done</local-command-stdout>")).toBe("");
});

test("a session keeps the shown branch: prompts, answers, tool calls and their results", () => {
  const read = readSession("s1", session(work));
  expect(read?.title).toBe("Fix the parser");
  expect(read?.cwd).toBe(work);
  expect(read?.toolCalls).toBe(1);
  expect(read?.createdAt).toBe("2026-11-20T10:00:00.000Z");
  expect(read?.updatedAt).toBe("2026-11-20T10:02:00.000Z");
  expect(read?.messages.map((m) => (m.event ? m.event.kind : `${m.role}: ${m.text}`))).toEqual([
    "user: The parser drops the last line.",
    "tool_call",
    "tool_result",
    "assistant: Found it: the loop stops early.",
    "assistant: Fixed.",
    "user: /review parse.ts",
  ]);
});

test("a compaction does not cut the turns before it", () => {
  const read = readSession(
    "s2",
    lines(
      {
        type: "user",
        uuid: "u1",
        parentUuid: null,
        timestamp: "2026-11-20T10:00:00Z",
        message: { role: "user", content: "first" },
      },
      {
        type: "system",
        subtype: "compact_boundary",
        uuid: "c",
        parentUuid: null,
        logicalParentUuid: "u1",
        timestamp: "2026-11-20T11:00:00Z",
      },
      {
        type: "user",
        uuid: "sum",
        parentUuid: "c",
        isCompactSummary: true,
        timestamp: "2026-11-20T11:00:01Z",
        message: { role: "user", content: "summary" },
      },
      {
        type: "user",
        uuid: "u2",
        parentUuid: "sum",
        timestamp: "2026-11-20T11:00:02Z",
        message: { role: "user", content: "second" },
      },
    ),
  );
  expect(read?.messages.map((m) => m.text)).toEqual(["first", "second"]);
  // No name given: the first prompt is the title.
  expect(read?.title).toBe("first");
});

test("a session without a message is not a conversation", () => {
  expect(readSession("s3", lines({ type: "custom-title", customTitle: "x" }))).toBeUndefined();
});

test("front matter: quoted values with escapes, nested metadata keys", () => {
  const { fields, body } = frontMatter(
    '---\nname: my-fact\ndescription: "Says \\"hi\\""\nmetadata:\n  type: feedback\n---\n\nThe body.\n',
  );
  expect(fields).toMatchObject({ name: "my-fact", description: 'Says "hi"', type: "feedback" });
  expect(body).toBe("The body.");
});

/** Claude Code's folder with one project: a session and two memory files beside the index. */
function claudeFolder() {
  const folder = join(root, ".claude", "projects", work.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(join(folder, "memory"), { recursive: true });
  mkdirSync(join(folder, "s1"), { recursive: true });
  writeFileSync(join(folder, "s1.jsonl"), session(work));
  // A subagent's session in the session's own folder is not read.
  writeFileSync(join(folder, "s1", "agent.jsonl"), session(work));
  writeFileSync(join(folder, "memory", "MEMORY.md"), "- [Fact](fact.md) — index line\n");
  writeFileSync(
    join(folder, "memory", "tabs.md"),
    "---\nname: tabs\ndescription: Indent with tabs in this repo\nmetadata:\n  type: feedback\n---\n\nAlways tabs.\n**Why:** the linter.\n",
  );
  writeFileSync(
    join(folder, "memory", "release.md"),
    "---\nname: release\ndescription: Release is on hold\nmetadata:\n  type: project\n---\n\nRelease waits for the security review.\n",
  );
  return folder;
}

test("the folder reads sessions and memory files, not the index or subagents", () => {
  claudeFolder();
  const data = readClaudeCode(join(root, ".claude"));
  expect(data.sessions.map((s) => s.externalId)).toEqual(["s1"]);
  expect(data.memories.map((m) => [m.title, m.kind, m.tags]).sort()).toEqual([
    ["Indent with tabs in this repo", "preference", ["claude-code", "work"]],
    ["Release is on hold", "project", ["claude-code", "work"]],
  ]);
  expect(readClaudeCode(join(root, "missing"))).toMatchObject({ sessions: [], memories: [] });
});

test("an import keeps sessions as unlisted chats in their folder and cards from memory files, once", () => {
  const folder = claudeFolder();
  const claude = join(root, ".claude");
  const counted = imports.claudeCode(OWNER_USER_ID, { dryRun: true, model: MODEL }, claude, memories);
  expect(counted).toMatchObject({
    conversations: 1,
    added: 1,
    messages: 4,
    toolCalls: 1,
    folders: 1,
    memories: 2,
    memoriesChanged: 2,
  });
  expect(imports.sessions(OWNER_USER_ID)).toEqual([]);

  imports.claudeCode(OWNER_USER_ID, { dryRun: false, model: MODEL, memories: true }, claude, memories);
  // Kept for search and memory, not listed with the conversations (ADR 0047).
  expect(db.listChats(10)).toEqual([]);
  const chat = db.getChat(imports.sessionChat(OWNER_USER_ID, "s1") ?? "");
  expect(chat).toMatchObject({ title: "Fix the parser", model: MODEL, forward: false });
  expect(chat?.cwd).toBe(realpathSync.native(work));
  expect(imports.imported(chat?.id ?? "")).toMatchObject({ source: "claude-code" });
  expect(imports.search(OWNER_USER_ID, "loop stops", 5)[0]?.chatId).toBe(chat?.id);
  const cards = memories.views(OWNER_USER_ID);
  expect(cards.map((card) => card.source)).toEqual(["claude-code", "claude-code"]);
  // No registered project holds the folder: the guidance is a lesson, not read by every session.
  expect(cards.find((card) => card.kind === "lesson")?.text).toBe("Always tabs. **Why:** the linter.");

  // A second read finds nothing new.
  expect(imports.claudeCode(OWNER_USER_ID, { dryRun: true, model: MODEL }, claude, memories)).toMatchObject({
    added: 0,
    unchanged: 1,
    memoriesChanged: 0,
  });

  // A changed memory file replaces the card it made.
  const path = join(folder, "memory", "release.md");
  writeFileSync(
    path,
    "---\ndescription: Release is on\n---\n\nThe security review passed; release may go out.\n",
  );
  const later = new Date(Date.now() + 60_000);
  utimesSync(path, later, later);
  imports.claudeCode(OWNER_USER_ID, { dryRun: false, model: MODEL, memories: true }, claude, memories);
  const live = memories.views(OWNER_USER_ID).filter((card) => !card.supersededBy);
  expect(live.map((card) => card.text).sort()).toEqual([
    "Always tabs. **Why:** the linter.",
    "The security review passed; release may go out.",
  ]);

  // Deleting the chat forgets the session; the next read brings it back.
  db.deleteChat(chat?.id ?? "");
  expect(imports.claudeCode(OWNER_USER_ID, { dryRun: true, model: MODEL }, claude, memories)).toMatchObject({
    added: 1,
  });
});

test("a session followed live gains only its new messages, shown as they come", () => {
  const folder = claudeFolder();
  const claude = join(root, ".claude");
  const shown: string[] = [];
  imports.onMessage = (_chatId, message) => shown.push(`${message.seq} ${message.role}: ${message.text}`);
  const sync = new ClaudeCodeSync(db, imports, memories, claude, () => {});
  sync.set({ on: true, model: MODEL, memories: true });
  sync.scan();
  const chat = db.getChat(imports.sessionChat(OWNER_USER_ID, "s1") ?? "");
  expect(db.listChatMessages(chat?.id ?? "")).toHaveLength(6);
  expect(memories.views(OWNER_USER_ID)).toHaveLength(2);

  // Claude Code answers the slash command: one line more in the session file.
  const path = join(folder, "s1.jsonl");
  const more = JSON.stringify({
    type: "assistant",
    uuid: "a5",
    parentUuid: "u3",
    timestamp: "2026-11-20T10:03:00Z",
    message: { role: "assistant", content: [{ type: "text", text: "The review found nothing." }] },
  });
  writeFileSync(path, `${session(work)}\n${more}`);
  sync.fileChanged(`${basename(folder)}/s1.jsonl`);
  expect(shown).toEqual(["7 assistant: The review found nothing."]);
  expect(imports.sessions(OWNER_USER_ID)).toHaveLength(1);
  expect(db.getChat(chat?.id ?? "")?.updatedAt).toBe("2026-11-20T10:03:00.000Z");
  // Nothing new: nothing written.
  sync.fileChanged(`${basename(folder)}/s1.jsonl`);
  expect(shown).toHaveLength(1);
  sync.stop();
});

test("the switch is off until the owner turns it on, and refuses a model it cannot use", () => {
  claudeFolder();
  const sync = new ClaudeCodeSync(db, imports, memories, join(root, ".claude"), () => {});
  expect(sync.settings()).toEqual({ on: false, model: "", memories: true });
  sync.scan();
  expect(imports.sessions(OWNER_USER_ID)).toEqual([]);
  expect(() => sync.set({ on: true, model: "nonsense", memories: true })).toThrow();
  expect(sync.settings().on).toBe(false);
});

test("the watcher reads a session file a moment after Claude Code writes it", async () => {
  const folder = claudeFolder();
  const sync = new ClaudeCodeSync(db, imports, memories, join(root, ".claude"), () => {});
  sync.set({ on: true, model: MODEL, memories: false });
  await Bun.sleep(100);
  expect(imports.sessions(OWNER_USER_ID)).toHaveLength(1);
  const shown: string[] = [];
  imports.onMessage = (_chatId, message) => shown.push(message.text);
  const more = JSON.stringify({
    type: "user",
    uuid: "u4",
    parentUuid: "u3",
    timestamp: "2026-11-20T10:04:00Z",
    message: { role: "user", content: "Ship it." },
  });
  writeFileSync(join(folder, "s1.jsonl"), `${session(work)}\n${more}`);
  for (let waited = 0; shown.length === 0 && waited < 5_000; waited += 100) await Bun.sleep(100);
  expect(shown).toEqual(["Ship it."]);
  sync.stop();
});
