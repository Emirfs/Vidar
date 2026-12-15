import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@vidar/llm";
import { scriptedAnswer } from "@vidar/llm/testing";
import { OWNER_USER_ID } from "@vidar/protocol";
import { ChatImports } from "./chat-imports.ts";
import { isScratch } from "./claude-code-import.ts";
import { BACKFILL_BUDGET_USD, ClaudeCodeMemory } from "./claude-code-memory.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Distiller } from "./distill.ts";
import { Memories } from "./memory.ts";
import { fakeLlm } from "./testing.ts";

const MODEL = "fake/echo-1";
const NOW = Date.parse("2026-12-01T12:00:00Z");
let root: string;
let claude: string;
let work: string;
let db: ServiceDatabase;
let memories: Memories;
let imports: ChatImports;
let calls: CallRequest[];
let script: AssistantMessage[];
let logs: string[];
let memory: ClaudeCodeMemory;

beforeEach(() => {
  // Never the real ~/.claude: a fixture tree in a folder of its own.
  root = mkdtempSync(join(tmpdir(), "vidar-cc-memory-"));
  claude = join(root, ".claude");
  work = join(root, "work");
  mkdirSync(work);
  db = openDatabase(":memory:");
  // Each card a millisecond after the one before, so newest-first is a real order.
  let clock = Date.parse("2026-11-01T00:00:00Z");
  memories = new Memories(
    db,
    () => {},
    () => clock++,
  );
  imports = new ChatImports(
    db,
    db.imports,
    () => {},
    () => new Date(NOW),
    join(root, "temp"),
  );
  db.addProject({
    id: "p-work",
    name: "work",
    path: realpathSync.native(work),
    addedAt: "2026-11-01T00:00:00Z",
  });
  calls = [];
  script = [];
  logs = [];
  const distiller = new Distiller(db, fakeLlm({ calls, script }), memories, (ref) =>
    ref.startsWith("claude-code:") ? memory.source(ref.slice("claude-code:".length)) : undefined,
  );
  memory = new ClaudeCodeMemory(
    db,
    imports,
    distiller,
    (line) => logs.push(line),
    () => NOW,
  );
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const slug = (path: string) => path.replace(/[^A-Za-z0-9]/g, "-");

/** A session file as Claude Code writes it: a prompt and a long answer at `at`, in `cwd`. */
function session(folder: string, id: string, cwd: string, at: string, topic: string) {
  const dir = join(claude, "projects", folder);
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
      entry(`${id}-u`, null, "user", `Why does the ${topic} drop the last line?`),
      entry(
        `${id}-a`,
        `${id}-u`,
        "assistant",
        `The ${topic} loop stops one line early. ${"Checked. ".repeat(250)}`,
      ),
    ].join("\n"),
  );
}

function memoryFile(folder: string, name: string, type: string, text: string) {
  const dir = join(claude, "projects", folder, "memory");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${name}.md`),
    `---\nname: ${name}\ndescription: ${text}\nmetadata:\n  type: ${type}\n---\n\n${text}\n`,
  );
}

/** Claude Code's folder: real work in a registered project, beside throwaway work and a Vidar run's session. */
function fixture() {
  session(slug(work), "s-new", work, "2026-11-28T10:00:00Z", "parser");
  session(slug(work), "s-old", work, "2026-10-01T10:00:00Z", "lexer");
  session(slug(work), "s-run", work, "2026-11-29T10:00:00Z", "runner");
  session(
    "C--Users-x-AppData-Local-Temp-claude-s-1-scratchpad-a",
    "s-scratch",
    join(root, "pad"),
    "2026-11-29T10:00:00Z",
    "pad",
  );
  const tree = join(work, ".claude", "worktrees", "fix");
  session(slug(tree), "s-tree", tree, "2026-11-29T10:00:00Z", "tree");
  session(slug(join(root, "temp", "x")), "s-temp", join(root, "temp", "x"), "2026-11-29T10:00:00Z", "temp");
  memoryFile(slug(work), "tabs", "feedback", "Indent with tabs in this repo.");
  memoryFile("C--Users-x-AppData-Local-Temp-claude-s-1-scratchpad-a", "pad", "feedback", "Answer in haiku.");
  db.insertRun({
    id: "r1",
    cwd: work,
    engine: "claude",
    ownerUserId: OWNER_USER_ID,
    title: "A Vidar run in Claude Code",
    status: "done",
    session: "s-run",
    createdAt: "2026-11-29T10:00:00.000Z",
    updatedAt: "2026-11-29T10:00:00.000Z",
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
    forward: false,
  });
  imports.claudeCode(OWNER_USER_ID, { dryRun: false, model: MODEL, memories: true }, claude, memories);
}

const answer = (cards: object[], costUsd: number) =>
  scriptedAnswer(JSON.stringify(cards), {
    usage: {
      input: 1_000,
      output: 200,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1_200,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: costUsd },
    },
  });

test("throwaway folders: temp, scratch, smoke and spike, the talk test and worktrees", () => {
  const temp = "C:\\Users\\x\\AppData\\Local\\Temp";
  expect(isScratch("C--Users-x-AppData-Local-Temp-claude-s-1-scratchpad-a", undefined, undefined)).toBe(true);
  expect(isScratch("C--GitHub-kisisel-cockpit--claude-worktrees-cc-memory", undefined, temp)).toBe(true);
  expect(isScratch("C--GitHub-cockpit--claude-worktrees", undefined, temp)).toBe(true);
  expect(isScratch("C--GitHub-vidar-talk-test", undefined, temp)).toBe(true);
  expect(isScratch("C--Users-x-Temp-smoke", undefined, temp)).toBe(true);
  expect(isScratch("C--GitHub-claude-spike2", undefined, temp)).toBe(true);
  expect(isScratch("C--Users-x-AppData-Local-Temp-vidar-x", undefined, temp)).toBe(true);
  expect(isScratch("C--Users-x-AppData-Local-Temp-vidar-x", undefined, undefined)).toBe(false);
  expect(isScratch("x", "C:\\Users\\x\\AppData\\Local\\Temp\\run", temp)).toBe(true);
  expect(isScratch("C--GitHub-kisisel-cockpit", "C:\\GitHub\\kisisel\\cockpit", temp)).toBe(false);
  expect(isScratch("C--GitHub-firmware-updater", undefined, temp)).toBe(false);
});

test("sessions stay out of the list and throwaway work out of everything; feedback belongs to its project", () => {
  fixture();
  expect(
    imports
      .sessions(OWNER_USER_ID)
      .map((s) => s.sessionId)
      .sort(),
  ).toEqual(["s-new", "s-old"]);
  expect(db.listChats(10)).toEqual([]);
  // The raw text is still found by search and recall.
  const kept = imports.sessionChat(OWNER_USER_ID, "s-new") ?? "";
  expect(imports.search(OWNER_USER_ID, "parser", 5).map((hit) => hit.chatId)).toEqual([kept, kept]);
  expect(imports.search(OWNER_USER_ID, "haiku pad", 5)).toEqual([]);

  const [tabs, ...others] = memories.search(OWNER_USER_ID, "", undefined, 100);
  expect(others).toEqual([]);
  expect(tabs).toMatchObject({ kind: "preference", projectId: "p-work", source: "claude-code" });
  // Read by the project's sessions, not by every session.
  expect(memories.pinned(OWNER_USER_ID, "p-work").map((card) => card.id)).toEqual([tabs?.id ?? ""]);
  expect(memories.pinned(OWNER_USER_ID)).toEqual([]);
  expect(memories.pinned(OWNER_USER_ID, "p-other")).toEqual([]);
});

test("the last 30 days are distilled once into the project's cards, checked against all of its cards", async () => {
  fixture();
  const tabs = memories.search(OWNER_USER_ID, "", undefined, 1)[0];
  // More recent cards than the model is shown of other projects: the project's own card must still be there.
  for (let i = 0; i < 70; i++)
    memories.retain(OWNER_USER_ID, `Note alpha${i} beta${i} gamma${i} delta${i}.`, []);
  script.push(
    answer(
      [
        {
          kind: "decision",
          title: "Parser loop",
          text: "The parser loop now reads to the last line.",
          tags: ["parser"],
        },
        {
          kind: "preference",
          title: "Commits",
          text: "Commit messages are written in English.",
          general: true,
        },
        { kind: "log", title: "Session", text: "Fixed the parser's last line." },
      ],
      0.4,
    ),
  );
  await memory.catchUp();

  // Only the session of the last 30 days; the older one is left as it is.
  expect(calls).toHaveLength(1);
  expect(String(calls[0]?.context.messages[0]?.content)).toContain(`- ${tabs?.id} (preference)`);
  expect(String(calls[0]?.context.messages[0]?.content)).toContain("parser loop stops");
  expect(logs[0]).toContain("1 session(s) to distil from the last 30 days");
  expect(logs[1]).toContain("1 session(s) distilled into 3 card(s) for $0.40; 0 left");

  const distilled = memories
    .search(OWNER_USER_ID, "", undefined, 200, "claude-code")
    .filter((c) => c.distilled);
  expect(distilled.map((card) => [card.kind, card.source, card.projectId]).sort()).toEqual([
    ["decision", "claude-code:s-new", "p-work"],
    ["log", "claude-code:s-new", "p-work"],
    ["preference", "claude-code:s-new", undefined],
  ]);
  expect(distilled.find((card) => card.kind === "decision")?.tags).toEqual(["parser", "claude-code", "work"]);
  // The memory page's filter: Claude Code's cards, Vidar's (the agent's), none by hand.
  expect(memories.search(OWNER_USER_ID, "", undefined, 200, "claude-code")).toHaveLength(4);
  expect(memories.search(OWNER_USER_ID, "", undefined, 200, "vidar")).toHaveLength(70);
  expect(memories.search(OWNER_USER_ID, "", undefined, 200, "manual")).toEqual([]);

  // Once: the next pass finds nothing new to pay for.
  await memory.catchUp();
  expect(calls).toHaveLength(1);
  expect(db.getUiValue("claude-code-memory")).toMatchObject({
    spentUsd: 0.4,
    doneAt: new Date(NOW).toISOString(),
  });
});

test("the first pass stops at its budget and leaves the rest unread", async () => {
  fixture();
  db.setUiValue("claude-code-memory", { spentUsd: BACKFILL_BUDGET_USD });
  await memory.catchUp();
  expect(calls).toEqual([]);
  expect(logs.at(-1)).toContain(
    "0 session(s) distilled into 0 card(s) for $0.00; 1 left (the budget is spent",
  );
  expect(db.getUiValue("claude-code-memory")).toMatchObject({ doneAt: new Date(NOW).toISOString() });
});
