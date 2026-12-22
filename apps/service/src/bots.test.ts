import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunEvent, RunStatus, Task, TaskView } from "@vidar/protocol";
import { MAX_ATTEMPTS, retryDelay } from "./agent-waker.ts";
import { BotManager, LESSONS_IN_PROMPT } from "./bots.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { NewInboxItem } from "./inbox.ts";
import type { CheckResult, RunCheck } from "./wake-check.ts";

let dir: string;
let db: ServiceDatabase;
let bots: BotManager;
let chatCount: number;
let created: { title: string; cwd?: string; model: string; forward?: boolean }[];
let modelSets: { chatId: string; model: string; accountId: string }[] = [];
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
  bots = makeBots();
  bots.start();
});

/** A bot manager over the test's fakes; `extra` sets the turn gate and the retry wait. */
function makeBots(extra: { maxTurns?: number; retryBaseMs?: number; runCheck?: RunCheck } = {}): BotManager {
  return new BotManager({
    ...extra,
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
      setModel: (chatId, model, accountId) => modelSets.push({ chatId, model, accountId }),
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
}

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
  expect(created).toEqual([{ model: "fake/echo-1", cwd: view.workspace, title: "Support", forward: false }]);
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

test("a bot with a check command is woken only when the command prints something new", async () => {
  const results: CheckResult[] = [
    { quiet: true, failed: false, text: "NONE" },
    { quiet: false, failed: false, text: 'NEW 1\n{"key":"pr:acme/firmware#2@abc"}' },
    { quiet: false, failed: true, text: "The check command ended with exit code 1.\ngh: not logged in" },
    { quiet: false, failed: true, text: "The check command ended with exit code 1.\ngh: not logged in" },
    { quiet: true, failed: false, text: "" },
  ];
  const ran: string[] = [];
  bots.stop();
  bots = makeBots({
    runCheck: async (check, cwd) => {
      ran.push(`${check.command} in ${cwd}`);
      return results.shift() as CheckResult;
    },
  });
  bots.start();
  const id = bots.create({
    name: "Reviewer",
    handle: "reviewer",
    role: "custom",
    job: "Review pull requests.",
    instructions: "",
    model: "fake/echo-1",
  });
  expect(() => bots.set({ botId: id, check: { command: "python check.py", quiet: "(" } })).toThrow(
    "not a regular expression",
  );
  bots.set({ botId: id, check: { command: "python check.py", quiet: "^NONE" } });
  const { chatId, workspace } = bots.view(id);

  // Off: its check command does not even run.
  await bots.check(id);
  expect(ran).toEqual([]);

  bots.set({ botId: id, enabled: true });
  await bots.check(id);
  expect(ran).toEqual([`python check.py in ${workspace}`]);
  expect(sent).toEqual([]);
  expect(bots.view(id).quietAt).toBeDefined();

  await bots.check(id);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.text).toContain("[Periodic check] Your check command found something.");
  expect(sent[0]?.text).toContain('Its check (`python check.py`) printed:\nNEW 1\n{"key"');
  endTurn(chatId as string);
  await flush();

  // A failing command wakes it with the failure, once for the same failure in a row.
  await bots.check(id);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.text).toContain("gh: not logged in");
  endTurn(chatId as string);
  await flush();
  await bots.check(id);
  await bots.check(id);
  expect(ran).toHaveLength(5);
  expect(sent).toHaveLength(2);

  // Without a command every periodic check wakes it, as before.
  bots.set({ botId: id, check: null });
  await bots.check(id);
  expect(sent).toHaveLength(3);
  expect(sent[2]?.text).toContain("[Periodic check] Look over your job");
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

test("a bot's new model or account reaches its chat at once, before any wake", async () => {
  modelSets = [];
  const id = bots.create({
    name: "Lead",
    handle: "lead",
    role: "lead",
    job: "x",
    instructions: "",
    model: "fake/echo-1",
  });
  const chatId = bots.chatOf(id);
  bots.set({ botId: id, model: "fake/echo-2", accountId: "acct-2" });
  expect(modelSets).toEqual([{ chatId, model: "fake/echo-2", accountId: "acct-2" }]);
  // Back to the provider's rotation is a change too; the same model again is not.
  bots.set({ botId: id, accountId: "" });
  bots.set({ botId: id, model: "fake/echo-2", name: "Lead 2" });
  expect(modelSets.at(-1)).toEqual({ chatId, model: "fake/echo-2", accountId: "" });
  expect(modelSets).toHaveLength(2);
});

// Not flooding the accounts (ADR 0037).

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The chat reports an error, as the chat manager does when a model call fails. */
function chatError(chatId: string, text: string): void {
  bots.chatMessage(chatId, { seq: 0, at: new Date().toISOString(), role: "error", text });
}

function makeBot(handle: string, extra: { goal?: string } = {}): string {
  const id = bots.create({
    name: handle,
    handle,
    role: "custom",
    job: "x",
    instructions: "",
    model: "fake/echo-1",
  });
  bots.set({ botId: id, enabled: true, ...extra });
  return id;
}

test("a turn that stops on an error waits, then goes on where it stopped instead of taking the next goal step", async () => {
  bots.stop();
  bots = makeBots({ retryBaseMs: 20 });
  bots.start();
  const id = makeBot("reviewer", { goal: "Review the open pull requests." });
  await flush();
  expect(sent).toHaveLength(1);
  chatError("chat-1", "503 Service Unavailable overloaded_error");
  endTurn("chat-1");
  await flush();
  // No goal step two seconds later: it waits for the retry.
  expect(sent).toHaveLength(1);
  expect(bots.view(id)).toMatchObject({
    state: "retrying",
    failure: { kind: "provider", attempts: 1, gaveUp: false },
  });
  await wait(40);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.text).toContain("[Going on after an error] Your last turn stopped on an error (provider)");
  expect(sent[1]?.text).toContain("Go on from where you stopped");
  expect(recorded.at(-1)?.event).toMatchObject({ kind: "wake", trigger: "retry" });
  // A turn that ends well clears the failure.
  endTurn("chat-1");
  await flush();
  expect(bots.view(id).failure).toBeUndefined();
});

test("an answer after an error means the turn went on: no retry", async () => {
  const id = makeBot("support");
  await bots.phone(id, "Hello");
  chatError("chat-1", "The summary for compaction came back empty; the conversation goes on uncompacted.");
  bots.chatMessage("chat-1", { seq: 0, at: new Date().toISOString(), role: "assistant", text: "Hello!" });
  endTurn("chat-1");
  await flush();
  expect(bots.view(id)).toMatchObject({ state: "listening" });
  expect(bots.view(id).failure).toBeUndefined();
});

test("after too many failed turns, or a login error, a bot stops trying and the owner hears of it", async () => {
  bots.stop();
  bots = makeBots({ retryBaseMs: 1 });
  bots.start();
  const id = makeBot("mail");
  await bots.phone(id, "Sort my mail.");
  for (let n = 1; n <= MAX_ATTEMPTS + 1; n++) {
    chatError("chat-1", "529 overloaded_error");
    endTurn("chat-1");
    await wait(n === MAX_ATTEMPTS + 1 ? 5 : 60);
  }
  expect(bots.view(id)).toMatchObject({ state: "stuck", failure: { kind: "provider", gaveUp: true } });
  expect(inbox.at(-1)).toMatchObject({ kind: "task", tone: "failed", chatId: "chat-1" });
  const before = sent.length;
  // Its own initiative holds; the user's Retry starts it again.
  saveCard(card({ botId: id, status: "todo" }));
  await flush();
  expect(sent).toHaveLength(before);
  await bots.retry(id);
  expect(sent).toHaveLength(before + 1);
  expect(sent.at(-1)?.text).toContain("Check the north site");
  expect(bots.view(id).failure).toBeUndefined();

  // A login error is not retried at all.
  chatError("chat-1", "401 Unauthorized: OAuth refresh failed");
  endTurn("chat-1");
  await flush();
  expect(bots.view(id)).toMatchObject({ state: "stuck", failure: { kind: "auth", attempts: 1 } });
  await expect(bots.retry(makeBot("other"))).rejects.toThrow("nothing to retry");
});

test("only so many bots work at once on their own; someone asking never waits", async () => {
  bots.stop();
  bots = makeBots({ maxTurns: 1 });
  bots.start();
  const a = makeBot("alpha");
  const b = makeBot("beta");
  const c = makeBot("gamma");
  saveCard(card({ botId: a, status: "todo", title: "First" }));
  await flush();
  saveCard(card({ botId: b, status: "todo", title: "Second" }));
  await flush();
  expect(sent.map((s) => s.chatId)).toEqual(["chat-1"]);
  expect(bots.view(b)).toMatchObject({ state: "queued", queuePosition: 1, pending: 1 });

  // The user writes to the third bot: it goes at once.
  await bots.phone(c, "Status?");
  expect(sent.map((s) => s.chatId)).toEqual(["chat-1", "chat-3"]);

  endTurn("chat-3");
  await flush();
  // Two were working; one ended, but alpha still works: beta waits.
  expect(sent).toHaveLength(2);
  endTurn("chat-1");
  await flush();
  expect(sent.map((s) => s.chatId)).toEqual(["chat-1", "chat-3", "chat-2"]);
  expect(sent.at(-1)?.text).toContain("Second");
  expect(bots.view(b).queuePosition).toBeUndefined();
});

test("a bot's turn shows what woke it, what it does and how far its plan is", async () => {
  const id = makeBot("planner");
  await bots.phone(id, "Plan it.");
  const at = new Date().toISOString();
  bots.chatMessage("chat-1", {
    seq: 0,
    at,
    role: "event",
    text: "",
    event: {
      kind: "todo",
      items: [
        { text: "Read", status: "done" },
        { text: "Write", status: "in_progress" },
        { text: "Check", status: "pending" },
      ],
    },
  });
  bots.chatMessage("chat-1", {
    seq: 0,
    at,
    role: "event",
    text: "",
    event: { kind: "tool_call", callId: "1", name: "write", input: {}, step: "Write" },
  });
  expect(bots.view(id)).toMatchObject({
    state: "acting",
    turn: { trigger: "phone", doing: "write · Write", plan: { done: 1, total: 3, current: "Write" } },
  });
  endTurn("chat-1");
  await flush();
  expect(bots.view(id).turn).toBeUndefined();
  expect(bots.view(id).typicalTurnMs).toBeGreaterThanOrEqual(0);
});

test("a limit's retry waits for the earliest account to free up", () => {
  const now = Date.parse("2026-12-03T12:00:00.000Z");
  const message =
    'No anthropic account could take this request. Tried: "Personal" is limited, free in ~10 min (2026-12-03T12:10:00.000Z); "work" is limited, free in ~30 min (2026-12-03T12:30:00.000Z). The earliest frees up: "Personal", free in ~10 min (2026-12-03T12:10:00.000Z).';
  expect(retryDelay("limit", message, 1, now)).toBe(10 * 60_000 + 30_000);
  expect(retryDelay("limit", "429 Too Many Requests [the server asked to wait 30s]", 1, now)).toBe(60_000);
  expect(retryDelay("limit", "429 Too Many Requests", 1, now)).toBe(5 * 60_000);
  expect(retryDelay("provider", "503", 3, now)).toBe(4 * 60_000);
  expect(retryDelay("timeout", "timed out", 20, now)).toBe(30 * 60_000);
});
