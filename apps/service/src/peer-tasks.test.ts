import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { memorySecretStore } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import type { WorkspaceState } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, type FakeModel, hello, startTestService } from "./testing.ts";

// Two Vidar services on this computer stand in for two computers: "main" and the worker "Lab PC" joined to it.

let dir: string;
let mainDb: ServiceDatabase;
let workerDb: ServiceDatabase;
let main: RunningService;
let worker: RunningService | undefined;
let workerHome: string;
let mainFolder: string;
const model: FakeModel = { calls: [], script: [] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidar-peer-tasks-"));
  model.calls.length = 0;
  model.script.length = 0;
  model.offered = [
    { ref: "fake/echo-1", provider: "fake", id: "echo-1", name: "Echo", thinkingLevels: ["low", "high"] },
  ];
  workerHome = join(dir, "worker");
  mainFolder = join(dir, "main");
  mkdirSync(mainFolder, { recursive: true });
  mkdirSync(workerHome, { recursive: true });
  mainDb = openDatabase(":memory:");
  workerDb = openDatabase(":memory:");
  main = startTestService(mainDb, mainFolder, model, {
    machines: { heartbeatMs: 40 },
    vidarEngine: true,
  }).service;
});

afterEach(async () => {
  await worker?.stop();
  worker = undefined;
  await main.stop();
  mainDb.close();
  workerDb.close();
  rmSync(dir, { recursive: true, force: true });
  delete model.offered;
});

type Client = Awaited<ReturnType<typeof connect>>;

/** The main computer with remote access on, and "Lab PC" joined to it as a worker. */
async function twoComputers() {
  const local = await connect(main.port);
  local.send(hello);
  await local.next("state");
  await local.request({ type: "remote_set", enabled: true, host: "127.0.0.1", port: 0 });
  const port = (await local.next("state", (s) => s.state.remote.listening !== undefined)).state.remote
    .listening;
  expect(await local.request({ type: "worker_pair" })).toMatchObject({ ok: true });
  const code =
    (await local.next("state", (s) => s.state.machines.pairing !== undefined)).state.machines.pairing?.code ??
    "";
  worker = startTestService(workerDb, workerHome, model, { secrets: memorySecretStore() }).service;
  const second = await connect(worker.port);
  second.send(hello);
  await second.next("state");
  await second.request({ type: "worker_join", url: `http://127.0.0.1:${port}`, code, name: "Lab PC" });
  await second.next("state", (s) => s.state.worker.state === "online");
  const machineId = (
    await local.next("state", (s) =>
      s.state.machines.list.some((m) => m.online && (m.info?.models?.length ?? 0) > 0),
    )
  ).state.machines.list[0]?.id as string;
  return { local, second, machineId };
}

/** The chat whose agent the test drives; other model calls (a task's own run) are not its. */
let driven = "";
/** The driven agent's model call that read back tool call `id`'s result, if it happened. */
const callAfter = (id: string) =>
  model.calls.findLast(
    (c) =>
      c.sessionId === driven && JSON.stringify(c.context.messages.at(-1)).includes(`"toolCallId":"${id}"`),
  );
let lastId = "";
/** What the driven agent read back from its last tool call. */
const lastToolResult = () => JSON.stringify(callAfter(lastId)?.context.messages.at(-1));

async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A state sent now, to a new client of `service`: other waits may have taken earlier ones off a queue. */
async function fresh(service: RunningService | undefined, where: (s: { state: WorkspaceState }) => boolean) {
  const client = await connect((service as RunningService).port);
  client.send(hello);
  try {
    return (await client.next("state", where as never)).state;
  } finally {
    client.close();
  }
}

/**
 * One tool call in a chat: refused before approval, or approved (`allow`) and run. Returns the approval's
 * summary when one was asked.
 */
async function call(
  client: Client,
  chatId: string,
  name: string,
  input: Record<string, unknown>,
  id: string,
  allow?: boolean,
): Promise<string | undefined> {
  driven = chatId;
  lastId = id;
  model.script.push(scriptedAnswer(toolCallBlock(name, input as never, { id })));
  await client.request({ type: "chat_send", chatId, text: `call ${id}` });
  const asking = (s: { state: { chats: { id: string; pendingApprovals: { approvalId: string }[] }[] } }) =>
    s.state.chats.some((c) => c.id === chatId && c.pendingApprovals.some((a) => a.approvalId === id));
  await until(() => callAfter(id) !== undefined || client.holds("state", asking), `tool call ${id}`);
  let summary: string | undefined;
  if (callAfter(id) === undefined) {
    const state = (await client.next("state", asking)).state;
    summary = state.chats.find((c) => c.id === chatId)?.pendingApprovals[0]?.summary;
    await client.request({ type: "chat_answer", chatId, approvalId: id, allow: allow ?? true });
    await until(() => callAfter(id) !== undefined, `result of ${id}`);
  }
  // The turn ends with the model's answer to the result.
  await until(
    () => client.holds("state", (s) => s.state.chats.some((c) => c.id === chatId && c.status === "idle")),
    `chat idle after ${id}`,
  );
  await Bun.sleep(20);
  return summary;
}

async function newChat(client: Client, cwd: string): Promise<string> {
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", cwd, text: "Hello" }))
    .createdId as string;
  await client.next("state", (s) => s.state.chats.find((c) => c.id === chatId)?.status === "idle");
  return chatId;
}

test("a worker's agent starts a task on the main computer only where it may, with a model the main computer has", async () => {
  const { local, second, machineId } = await twoComputers();
  const projectId = (await local.request({ type: "project_add", path: mainFolder })).createdId as string;
  const folder = (await local.next("state", (s) => s.state.projects.length === 1)).state.projects[0]
    ?.path as string;
  // Consulting is opened; tasks are not.
  await local.request({ type: "machine_consult_set", machineId, projectIds: [projectId] });
  await second.next("state", (s) => (s.state.worker.consultable?.length ?? 0) === 1);
  const chatId = await newChat(second, workerHome);
  const start = {
    peer: "main",
    folder,
    engine: "vidar",
    model: "echo-1",
    title: "Count files",
    prompt: "Count the files.",
  };

  expect(await call(second, chatId, "peer_task_start", start, "s1")).toBeUndefined();
  expect(lastToolResult()).toContain("does not let this computer start tasks there");
  expect(lastToolResult()).toContain("consulting its folders is a separate permission");

  // The owner opens the project for tasks: the worker learns the folder and what runs there.
  expect(await local.request({ type: "machine_task_set", machineId, projectIds: [projectId] })).toMatchObject(
    {
      ok: true,
    },
  );
  const view = (await second.next("state", (s) => (s.state.worker.taskable?.length ?? 0) === 1)).state.worker;
  expect(view.mainEngines?.map((e) => e.id)).toContain("vidar");
  expect(view.mainModels?.map((m) => m.ref)).toEqual(["fake/echo-1"]);

  // Checked before anything starts: Vidar's engine needs a model; Claude Code takes no provider/model.
  const { model: _model, ...noModel } = start;
  expect(await call(second, chatId, "peer_task_start", noModel, "s2")).toBeUndefined();
  expect(lastToolResult()).toContain("needs a model");
  expect(lastToolResult()).toContain("fake/echo-1");
  expect(
    await call(second, chatId, "peer_task_start", { ...start, engine: "claude", model: "fake/echo-1" }, "s3"),
  ).toBeUndefined();
  expect(lastToolResult()).toContain("is a Vidar model reference, not a Claude Code model");
  expect(await call(second, chatId, "peer_task_start", { ...start, model: "nope-9" }, "s4")).toBeUndefined();
  expect(lastToolResult()).toContain('has no model \\"nope-9\\"');
  expect(mainDb.listTasks()).toEqual([]);

  // The short name resolves to the one model it names there; yolo is capped to this chat's mode.
  const summary = await call(second, chatId, "peer_task_start", { ...start, approvals: "yolo" }, "s5");
  expect(summary).toContain("with vidar fake/echo-1, approvals always-ask (asked yolo, capped");
  const [task] = mainDb.listTasks();
  expect(task?.task).toMatchObject({
    engine: "vidar",
    model: "fake/echo-1",
    origin: { machine: "Lab PC", machineId, agent: `chat:${chatId}` },
  });
  expect(task?.task.machineId).toBeUndefined();
  expect(lastToolResult()).toContain(`Task ${task?.task.id}`);
  expect(lastToolResult()).toContain(`From Lab PC (chat:${chatId}) to ${hostname()}`);

  // The worker's app shows the task it handed over, kept up to date by the main computer.
  const handed = (await fresh(worker, (s) => (s.state.worker.tasks?.length ?? 0) === 1)).worker.tasks;
  expect(handed?.[0]).toMatchObject({ taskId: task?.task.id, source: "Lab PC", target: hostname() });
  await call(second, chatId, "peer_task_status", { task: task?.task.id }, "s6");
  expect(lastToolResult()).toContain("Engine vidar, model fake/echo-1, approvals always-ask");

  // The main computer's own agents cannot follow a task a worker handed over, nor the other way round.
  const mainChat = await newChat(local, mainFolder);
  await call(local, mainChat, "peer_task_status", { task: task?.task.id }, "m1");
  expect(lastToolResult()).toContain("was handed over from here");
});

test("an agent hands a task to a worker, follows it, writes to it and stops it by its id; never twice", async () => {
  const { local } = await twoComputers();
  const chatId = await newChat(local, mainFolder);
  const start = {
    peer: "lab pc",
    folder: workerHome,
    engine: "claude",
    title: "Lint",
    prompt: "Lint the code.",
  };

  await call(local, chatId, "peer_list", {}, "l1");
  expect(lastToolResult()).toContain('\\"allowed\\":true');
  expect(lastToolResult()).toContain("Claude Code, the CLI");

  expect(
    await call(local, chatId, "peer_task_start", { ...start, model: "anthropic/claude-opus" }, "c0"),
  ).toBeUndefined();
  expect(lastToolResult()).toContain('Use engine \\"vidar\\" for it');

  const summary = await call(local, chatId, "peer_task_start", { ...start, approvals: "write" }, "c1");
  expect(summary).toContain("Start a task on Lab PC");
  expect(summary).toContain("approvals always-ask (asked write, capped");
  const task = mainDb.listTasks()[0]?.task;
  expect(task).toMatchObject({ engine: "claude", origin: { machine: hostname(), agent: `chat:${chatId}` } });
  expect(task?.machineId).toBeDefined();
  // It runs on the worker (the fake Claude Code asks for one approval there) and shows in both apps.
  await fresh(main, (s) =>
    s.state.runs.some((r) => r.machineId === task?.machineId && r.status === "waiting"),
  );
  await fresh(worker, (s) => s.state.runs.some((r) => r.status === "waiting"));

  // Started again while it works: the running task comes back, no second run.
  await call(local, chatId, "peer_task_start", start, "c2");
  expect(lastToolResult()).toContain("already working: not started twice");
  expect(mainDb.listTasks()).toHaveLength(1);
  expect(mainDb.listTaskRuns()).toHaveLength(1);

  // Followed by its id: what it waits for, where.
  expect(await call(local, chatId, "peer_task_status", { task: task?.id }, "c3")).toBeUndefined();
  expect(lastToolResult()).toContain("(waiting)");
  expect(lastToolResult()).toContain("Waiting for the user on Lab PC: echo hi");

  // A follow-up and a stop go to that task's run.
  await call(local, chatId, "peer_task_send", { task: task?.id, text: "Also the tests." }, "c4");
  await call(local, chatId, "peer_task_stop", { task: task?.id }, "c5");
  await fresh(main, (s) =>
    s.state.runs.some((r) => r.machineId === task?.machineId && r.status === "cancelled"),
  );
  await call(local, chatId, "peer_task_status", { task: "made-up" }, "c6");
  expect(lastToolResult()).toContain("No task made-up was handed over from here");
});
