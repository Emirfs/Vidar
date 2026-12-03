import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunEvent, RunStatus, Task, TaskView } from "@vidar/protocol";
import { BotManager, LESSONS_IN_PROMPT } from "./bots.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { NewInboxItem } from "./inbox.ts";

let dir: string;
let db: ServiceDatabase;
let bots: BotManager;
let chatCount: number;
let created: { title: string; cwd?: string; model: string; forward?: boolean }[];
let sent: { chatId: string; text: string; model?: string; cwd?: string; approvals?: string }[];
let recorded: { chatId: string; event: RunEvent }[];
let statuses: Map<string, RunStatus>;
let tasks: Map<string, Task>;
let inbox: NewInboxItem[];

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function card(fields: Partial<Task> = {}): Task {
  return {
    id: crypto.randomUUID(),
    title: "Check the north site",
    description: "Two boxes reconnect often.",
    engine: "vidar",
    model: "fake/echo-1",
    status: "backlog",
    priority: "normal",
    labels: [],
    ...fields,
  };
}

/** Saves a card the way the board does: the bots hear every save. */
function saveCard(task: Task): void {
  const before = tasks.get(task.id);
  tasks.set(task.id, task);
  bots.cardChanged(task, before);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidar-bots-"));
  db = openDatabase(":memory:");
  chatCount = 0;
  created = [];
  sent = [];
  recorded = [];
  statuses = new Map();
  tasks = new Map();
  inbox = [];
  bots = new BotManager({
    db,
    dataDir: dir,
    chats: {
      create: (params) => {
        created.push(params);
        return `chat-${++chatCount}`;
      },
      send: async (params) => {
        sent.push({
          chatId: params.chatId,
          text: params.text,
          ...(params.model === undefined ? {} : { model: params.model }),
          ...(params.cwd === undefined ? {} : { cwd: params.cwd }),
          ...(params.controls ? { approvals: params.controls.approvals } : {}),
        });
        // The chat starts its turn: the bot is busy until the test ends it.
        statuses.set(params.chatId, "working");
        bots.chatStatus(params.chatId, "working");
      },
      record: (chatId, event) => recorded.push({ chatId, event }),
      statusOf: (chatId) => statuses.get(chatId),
      exists: () => true,
    },
    tasks: {
      views: () =>
        [...tasks.values()].map(
          (task): TaskView => ({
            task,
            createdAt: "2026-11-27T00:00:00.000Z",
            updatedAt: "2026-11-27T00:00:00.000Z",
            ownerUserId: "owner",
            runs: [],
            costUsd: 0,
            costIsEstimate: false,
          }),
        ),
      set: (task) => saveCard(task),
      move: (taskId, status) => saveCard({ ...(tasks.get(taskId) as Task), status }),
      isJira: () => false,
    },
    inbox: { add: (item) => inbox.push(item) },
    quotaOf: () => undefined,
    changed: () => {},
  });
  bots.start();
});

afterEach(() => {
  bots.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Ends the bot's turn in its chat, as the chat manager reports it. */
function endTurn(chatId: string): void {
  statuses.set(chatId, "idle");
  bots.chatStatus(chatId, "idle");
}

test("a new bot starts off, in its own folder, with its own chat", () => {
  const id = bots.create({
    name: "Support",
    handle: "support",
    role: "custom",
    job: "Answer questions about the boxes.",
    instructions: "",
    model: "fake/echo-1",
  });
  const view = bots.view(id);
  expect(view).toMatchObject({ enabled: false, state: "off", chatId: "chat-1", cards: 0 });
  expect(view.workspace).toBe(join(dir, "bots", "support"));
  expect(existsSync(view.workspace)).toBe(true);
  expect(created).toEqual([
    { model: "fake/echo-1", cwd: view.workspace, title: "🤖 Support", forward: false },
  ]);
  expect(() =>
    bots.create({
      name: "Other",
      handle: "support",
      role: "custom",
      job: "x",
      instructions: "",
      model: "fake/echo-1",
    }),
  ).toThrow("@support is taken");
});

test("the field operations team is a lead with four bots that report to it, all off", () => {
  const leadId = bots.createTeam("fake/echo-1");
  const list = bots.list();
  expect(list.map((b) => b.handle)).toEqual(["lead", "tech", "infra", "engineer", "fieldops"]);
  expect(list[0]?.id).toBe(leadId);
  expect(list.slice(1).every((b) => b.leadId === leadId)).toBe(true);
  expect(list.every((b) => !b.enabled)).toBe(true);
  expect(bots.context(leadId)).toContain("@tech");
  expect(bots.context(list[1]?.id as string)).toContain("Your lead is Operations lead (@lead)");
  expect(() => bots.createTeam("fake/echo-1")).toThrow("exist already");
  // Leading in a circle is refused.
  expect(() => bots.set({ botId: leadId, leadId: list[1]?.id as string })).toThrow("circle");
});

test("a card reaching To do wakes the bot it is handed to; an off bot takes it once turned on", async () => {
  const id = bots.create({
    name: "Tech",
    handle: "tech",
    role: "technician",
    job: "Fix boxes.",
    instructions: "",
    model: "fake/echo-1",
  });
  const task = card({ botId: id });
  saveCard(task);
  saveCard({ ...task, status: "todo" });
  await flush();
  // Off: nothing is sent.
  expect(sent).toEqual([]);

  bots.set({ botId: id, enabled: true });
  await flush();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    chatId: "chat-1",
    approvals: "yolo",
    model: "fake/echo-1",
    cwd: join(dir, "bots", "tech"),
  });
  expect(sent[0]?.text).toContain("[Card handed over] Card");
  expect(sent[0]?.text).toContain("Check the north site");
  expect(recorded[0]?.event).toMatchObject({ kind: "wake", trigger: "card" });
  expect(bots.view(id)).toMatchObject({ state: "thinking", lastTrigger: "card", cards: 1 });

  // Saved again in To do without a change of hands: no second wake.
  saveCard({ ...(tasks.get(task.id) as Task), priority: "high" });
  endTurn("chat-1");
  await flush();
  expect(sent).toHaveLength(1);
});

test("a bot moves its card, writes notes on it, hands it on, and Review reaches the inbox", async () => {
  const tech = bots.create({
    name: "Tech",
    handle: "tech",
    role: "technician",
    job: "x",
    instructions: "",
    model: "fake/echo-1",
  });
  const fieldops = bots.create({
    name: "Field ops",
    handle: "fieldops",
    role: "field_ops",
    job: "y",
    instructions: "",
    model: "fake/echo-1",
  });
  bots.set({ botId: fieldops, enabled: true });
  const task = card({ botId: tech, status: "todo" });
  tasks.set(task.id, task);

  expect(() => bots.updateCard(fieldops, { cardId: task.id, status: "in_progress" })).toThrow(
    "not handed to you",
  );
  expect(
    bots.updateCard(tech, { cardId: task.id, status: "in_progress", note: "Box 2 restarts every hour." }),
  ).toBe('Card "Check the north site": note added, moved to in_progress.');
  expect(tasks.get(task.id)?.description).toMatch(
    /\*\*@tech · \d{4}-\d\d-\d\d \d\d:\d\d:\*\* Box 2 restarts every hour\.$/,
  );

  // Handed on: the other bot owns it in To do and wakes.
  bots.updateCard(tech, { cardId: task.id, handTo: "@fieldops", note: "Needs a visit." });
  await flush();
  expect(tasks.get(task.id)).toMatchObject({ botId: fieldops, status: "todo" });
  expect(sent.at(-1)?.chatId).toBe(bots.view(fieldops).chatId as string);

  bots.updateCard(fieldops, { cardId: task.id, status: "review", note: "Visit booked for Monday." });
  expect(inbox).toEqual([
    {
      kind: "task",
      tone: "ok",
      title: 'Field ops finished "Check the north site"',
      detail: "Visit booked for Monday.",
      taskId: task.id,
    },
  ]);
  bots.updateCard(fieldops, { cardId: task.id, handTo: "user" });
  expect(tasks.get(task.id)?.botId).toBeUndefined();
});

test("what the user teaches and the recipes a bot saves shape its prompt", () => {
  const id = bots.create({
    name: "Tech",
    handle: "tech",
    role: "technician",
    job: "x",
    instructions: "",
    model: "fake/echo-1",
  });
  const lesson = bots.learn(id, "Call the user before restarting a box at a hospital site.");
  const file = bots.saveSkill(id, {
    name: "restart-offline-box",
    description: 'When a box is "offline" for more than 10 minutes.',
    steps: "1. device_status\n2. device_command RESTART",
  });
  expect(readFileSync(file, "utf8")).toContain("name: restart-offline-box");
  bots.skillUsed(id, "restart-offline-box", true);
  bots.skillUsed(id, "restart-offline-box", false);

  const view = bots.view(id);
  expect(view.lessons).toEqual([lesson]);
  expect(view.skills).toEqual([
    {
      name: "restart-offline-box",
      description: "When a box is 'offline' for more than 10 minutes.",
      uses: 2,
      successes: 1,
    },
  ]);
  const context = bots.context(id);
  expect(context).toContain("- Call the user before restarting a box at a hospital site.");
  expect(context).toContain(
    "restart-offline-box: When a box is 'offline' for more than 10 minutes. (used 2 times, worked 1)",
  );

  bots.forgetLesson(id, lesson.id);
  expect(bots.view(id).lessons).toEqual([]);
});

test("a message from the phone reaches a bot that is off, and waits while it works", async () => {
  const id = bots.create({
    name: "Lead",
    handle: "lead",
    role: "lead",
    job: "x",
    instructions: "",
    model: "fake/echo-1",
  });
  expect(bots.byHandle("@LEAD")?.id).toBe(id);
  await bots.phone(id, "How are the boxes?");
  expect(sent.map((s) => s.text)).toEqual(["[Message from your phone] How are the boxes?"]);
  await bots.message(id, "[Message from Tech] Box 2 is back.");
  expect(sent).toHaveLength(1);
  expect(bots.view(id).pending).toBe(1);
  endTurn("chat-1");
  await flush();
  expect(sent.at(-1)?.text).toBe("[Message] [Message from Tech] Box 2 is back.");
});

test("removing a bot lets its cards and its team go", () => {
  const leadId = bots.createTeam("fake/echo-1");
  const tech = bots.byHandle("tech")?.id as string;
  const task = card({ botId: leadId, status: "todo" });
  tasks.set(task.id, task);
  bots.remove(leadId);
  expect(bots.byHandle("lead")).toBeUndefined();
  expect(bots.view(tech).leadId).toBeUndefined();
  expect(tasks.get(task.id)?.botId).toBeUndefined();
  expect(db.listBots()).toHaveLength(4);
});

test("a bot's prompt keeps the newest lessons; every lesson stays in LESSONS.md (ADR 0035)", () => {
  const id = bots.create({
    name: "Lessons",
    handle: "lessons",
    role: "technician",
    job: "x",
    instructions: "",
    model: "fake/echo-1",
  });
  for (let n = 1; n <= LESSONS_IN_PROMPT + 5; n++) bots.learn(id, `Lesson number ${n}.`);
  const context = bots.context(id);
  // Lessons learned in one millisecond have no fixed order, so count them.
  expect(context.match(/^- Lesson number \d+\.$/gm)).toHaveLength(LESSONS_IN_PROMPT);
  expect(context).toContain("…and 5 older lessons in LESSONS.md");
  const workspace = bots.view(id).workspace;
  const file = readFileSync(join(workspace, "LESSONS.md"), "utf8");
  expect(file).toContain("Lesson number 1.");
  expect(file).toContain(`Lesson number ${LESSONS_IN_PROMPT + 5}.`);
});

test("a model picked in a bot's chat is the one its next wakes use", async () => {
  const id = bots.create({
    name: "Lead",
    handle: "lead",
    role: "lead",
    job: "x",
    instructions: "",
    model: "fake/echo-1",
  });
  bots.followChatModel("chat-1", "fake/echo-2", "acct-2");
  expect(bots.botOfChat("chat-1")).toMatchObject({ model: "fake/echo-2", accountId: "acct-2" });
  await bots.phone(id, "How are the boxes?");
  expect(sent.at(-1)?.model).toBe("fake/echo-2");
  // A chat that is no bot's, or a send without a model, changes nothing.
  bots.followChatModel("chat-9", "fake/echo-3", undefined);
  bots.followChatModel("chat-1", undefined, undefined);
  expect(bots.botOfChat("chat-1")?.model).toBe("fake/echo-2");
});
