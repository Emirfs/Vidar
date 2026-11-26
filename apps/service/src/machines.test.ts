import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memorySecretStore } from "@cockpit/llm";
import { scriptedAnswer, toolCallBlock } from "@cockpit/llm/testing";
import { type MachineInfo, PROTOCOL_VERSION, type WorkerJoined } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { CLOSE_SILENT } from "./machines.ts";
import type { RunningService } from "./server.ts";
import { connect, type FakeModel, hello, startTestService } from "./testing.ts";

/** Short heartbeats: a silent worker is offline after three of them. */
const HEARTBEAT_MS = 40;

let dir: string;
let mainDb: ServiceDatabase;
let workerDb: ServiceDatabase;
let main: RunningService;
let worker: RunningService | undefined;
/** A folder on the "second PC". */
let workerHome: string;
const model: FakeModel = { calls: [], script: [] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-machines-"));
  model.calls.length = 0;
  model.script.length = 0;
  workerHome = join(dir, "worker");
  mkdirSync(join(dir, "main"), { recursive: true });
  mkdirSync(workerHome, { recursive: true });
  mainDb = openDatabase(":memory:");
  workerDb = openDatabase(":memory:");
  main = startTestService(mainDb, join(dir, "main"), model, {
    machines: { heartbeatMs: HEARTBEAT_MS },
  }).service;
});

afterEach(async () => {
  await worker?.stop();
  worker = undefined;
  await main.stop();
  mainDb.close();
  workerDb.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The main computer's app with remote access on, and the address workers join through. */
async function mainOn() {
  const local = await connect(main.port);
  local.send(hello);
  await local.next("state");
  await local.request({ type: "remote_set", enabled: true, host: "127.0.0.1", port: 0 });
  const listening = (await local.next("state", (s) => s.state.remote.listening !== undefined)).state.remote
    .listening;
  return { local, base: `http://127.0.0.1:${listening}` };
}

/** Opens a worker code on the main computer and returns it. */
async function workerCode(local: Awaited<ReturnType<typeof connect>>) {
  expect(await local.request({ type: "worker_pair" })).toMatchObject({ ok: true });
  const { pairing } = (await local.next("state", (s) => s.state.machines.pairing !== undefined)).state
    .machines;
  return { code: pairing?.code ?? "", command: pairing?.command ?? "" };
}

/**
 * A second cockpit service that joins the main one, as `bun run cockpit worker join` makes it do. Its
 * credential store is `secrets`, so a test can start it again with the same token.
 */
async function joinWorker(
  local: Awaited<ReturnType<typeof connect>>,
  base: string,
  secrets = memorySecretStore(),
) {
  const { code, command } = await workerCode(local);
  worker = startTestService(workerDb, workerHome, model, { secrets }).service;
  const second = await connect(worker.port);
  second.send(hello);
  await second.next("state");
  expect(await second.request({ type: "worker_join", url: base, code, name: "Lab PC" })).toMatchObject({
    ok: true,
  });
  const workerView = (await second.next("state", (s) => s.state.worker.state === "online")).state.worker;
  // Online, with its engines checked (they are reported again with every heartbeat).
  const machine = (
    await local.next("state", (s) =>
      s.state.machines.list.some((m) => m.online && m.info?.engines.some((e) => e.id === "claude" && e.ok)),
    )
  ).state.machines.list[0];
  return { second, machineId: machine?.id ?? "", machine, workerView, code, command };
}

test("a second PC joins with a one-time code, says what it offers and keeps a heartbeat", async () => {
  const { local, base } = await mainOn();
  const { second, machine, workerView, code, command } = await joinWorker(local, base);
  expect(command).toBe(`bun run cockpit worker join ${base} ${code}`);
  expect(machine).toMatchObject({ name: "Lab PC", online: true, info: { homeDir: workerHome } });
  expect(workerView).toMatchObject({ state: "online", url: base, name: "Lab PC" });
  // The code is spent, and only a hash of the worker's token is kept.
  expect(mainDb.listWorkers()).toEqual([
    expect.objectContaining({ name: "Lab PC", tokenHash: expect.any(String) }),
  ]);
  const again = await fetch(`${base}/worker/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name: "Another" }),
  });
  expect(again.status).toBe(401);

  // A project added on the second PC reaches the main computer with the next heartbeat.
  expect(await second.request({ type: "project_add", path: workerHome })).toMatchObject({ ok: true });
  const offered = (
    await local.next("state", (s) => (s.state.machines.list[0]?.info?.projects.length ?? 0) === 1)
  ).state.machines.list[0]?.info?.projects;
  expect(offered).toEqual([{ name: "worker", path: expect.stringContaining("worker") }]);
});

test("a run on the second PC streams back, and an approval answered here goes there", async () => {
  const { local, base } = await mainOn();
  const { second, machineId } = await joinWorker(local, base);

  const runId = (
    await local.request({
      type: "run_start",
      engine: "claude",
      prompt: "Build it",
      cwd: workerHome,
      machineId,
    })
  ).createdId as string;
  const approval = await local.next("run_event", (m) => m.runId === runId && m.event.kind === "approval");
  expect(approval.event).toMatchObject({ kind: "approval", approvalId: "a1", tool: "Bash" });
  const summary = (
    await local.next("state", (s) => s.state.runs.some((r) => r.id === runId && r.status === "waiting"))
  ).state.runs.find((r) => r.id === runId);
  expect(summary).toMatchObject({ machineId, cwd: workerHome, pendingApprovals: [{ approvalId: "a1" }] });
  // The second PC shows the run too: it is a run there as well.
  const there = (await second.next("state", (s) => s.state.runs.length === 1)).state.runs[0];
  // Under the same id, so the main service can resume it there later.
  expect(there).toMatchObject({ id: runId, title: "Build it", status: "waiting" });

  expect(await local.request({ type: "run_answer", runId, approvalId: "a1", allow: true })).toMatchObject({
    ok: true,
  });
  await local.next(
    "run_event",
    (m) => m.runId === runId && m.event.kind === "status" && m.event.status === "idle",
  );
  await second.next("state", (s) => s.state.runs[0]?.status === "idle");

  local.send({ type: "run_open", id: "h", runId });
  const history = (await local.next("run_history", (m) => m.runId === runId)).events.map((e) => e.event);
  // The prompt is recorded once, here; everything after it came from the second PC.
  expect(history.filter((e) => e.kind === "message" && e.role === "user")).toHaveLength(1);
  // The worker runs in the folder's canonical spelling; tmpdir() can be an 8.3 short path on Windows.
  expect(history).toContainEqual({
    kind: "message",
    role: "assistant",
    text: `ok in ${realpathSync.native(workerHome)}`,
  });
  expect(history).toContainEqual({ kind: "approval_resolved", approvalId: "a1", allowed: true });
  const done = (
    await local.next("state", (s) =>
      s.state.runs.some((r) => r.id === runId && r.status === "idle" && r.costUsd > 0),
    )
  ).state.runs.find((r) => r.id === runId);
  expect(done).toMatchObject({ status: "idle", costUsd: 0.01, costIsEstimate: true });

  // A task can name the machine too.
  const task = {
    id: "t1",
    title: "Lint",
    description: "",
    engine: "claude",
    cwd: workerHome,
    machineId,
    status: "todo",
    priority: "normal",
    labels: [],
  };
  expect(await local.request({ type: "task_set", task })).toMatchObject({ ok: true });
  const taskRun = (await local.request({ type: "task_start", taskId: "t1" })).createdId as string;
  await local.next("run_event", (m) => m.runId === taskRun && m.event.kind === "approval");
  await second.next("state", (s) => s.state.runs.length === 2);
});

test("a run on a second PC that goes offline is interrupted; a message waits for the PC, then resumes there", async () => {
  const { local, base } = await mainOn();
  const secrets = memorySecretStore();
  const { machineId } = await joinWorker(local, base, secrets);
  const runId = (await local.request({ type: "run_start", engine: "claude", prompt: "Wait", machineId }))
    .createdId as string;
  await local.next("run_event", (m) => m.runId === runId && m.event.kind === "approval");

  await worker?.stop();
  worker = undefined;
  const ended = await local.next(
    "run_event",
    (m) => m.runId === runId && m.event.kind === "status" && m.event.status === "interrupted",
  );
  expect(ended.event).toMatchObject({ detail: "Lab PC went offline." });
  const offline = (await local.next("state", (s) => s.state.machines.list[0]?.online === false)).state;
  expect(offline.runs.find((r) => r.id === runId)).toMatchObject({
    status: "interrupted",
    pendingApprovals: [],
  });
  expect(
    await local.request({ type: "run_start", engine: "claude", prompt: "Again", machineId }),
  ).toMatchObject({
    ok: false,
    error: "Lab PC is offline.",
  });
  // A message to the run is refused, not lost: the run lives on the machine that is offline.
  expect(await local.request({ type: "run_send", runId, text: "Still there?" })).toMatchObject({
    ok: false,
    error: "Lab PC is offline. This conversation goes on there once it is back.",
  });

  // The second PC comes back with its token; the next message resumes the run there.
  worker = startTestService(workerDb, workerHome, model, { secrets }).service;
  await local.next("state", (s) => s.state.machines.list[0]?.online === true);
  expect(await local.request({ type: "run_send", runId, text: "Go on" })).toMatchObject({ ok: true });
  const resumed = await local.next("run_event", (m) => m.runId === runId && m.event.kind === "approval");
  expect(resumed.event).toMatchObject({ approvalId: "a2" });
  // The second PC went on with its own stored run under the same id.
  expect(
    workerDb.listEvents(runId).flatMap((e) => (e.event.kind === "message" ? [e.event.text] : [])),
  ).toEqual(["Wait", "Go on"]);
});

test("a worker that stops sending heartbeats is offline; worker and device tokens open only their own door", async () => {
  const { local, base } = await mainOn();
  const { code } = await workerCode(local);
  const joined = (await (
    await fetch(`${base}/worker/join`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, name: "Silent PC" }),
    })
  ).json()) as WorkerJoined;
  expect(joined.token).toMatch(/^cpw_/);

  // A worker token opens no device door, and the worker door needs a worker token.
  expect((await fetch(`${base}/ws`, { headers: { authorization: `Bearer ${joined.token}` } })).status).toBe(
    401,
  );
  expect((await fetch(`${base}/worker`, { headers: { authorization: "Bearer cpw_made-up" } })).status).toBe(
    401,
  );
  expect(
    (await fetch(`${base}/worker`, { headers: { cookie: `cockpit_device=${joined.token}` } })).status,
  ).toBe(401);

  // A hand-made worker that says hello and then nothing more.
  const socket = new WebSocket(`${base.replace("http", "ws")}/worker`, {
    headers: { authorization: `Bearer ${joined.token}` },
  });
  const closed = Promise.withResolvers<number>();
  socket.addEventListener("close", (event) => closed.resolve(event.code));
  const opened = Promise.withResolvers<void>();
  socket.addEventListener("open", () => opened.resolve());
  await opened.promise;
  const info: MachineInfo = {
    version: "test",
    engines: [{ id: "claude", label: "Fake", ok: true }],
    homeDir: workerHome,
    projects: [],
    recentFolders: [],
  };
  socket.send(JSON.stringify({ type: "hello", protocolVersion: PROTOCOL_VERSION, info }));
  await local.next("state", (s) => s.state.machines.list[0]?.online === true);

  // It cannot report events of runs it was not given.
  const localRun = (
    await local.request({ type: "run_start", engine: "claude", prompt: "Mine", cwd: join(dir, "main") })
  ).createdId as string;
  await local.next("run_event", (m) => m.runId === localRun && m.event.kind === "approval");
  socket.send(
    JSON.stringify({ type: "run_event", runId: localRun, event: { kind: "status", status: "done" } }),
  );

  expect(await closed.promise).toBe(CLOSE_SILENT);
  const offline = (await local.next("state", (s) => s.state.machines.list[0]?.online === false)).state;
  expect(offline.runs.find((r) => r.id === localRun)?.status).toBe("waiting");
});

test("removing a worker ends its token and tells the second PC", async () => {
  const { local, base } = await mainOn();
  const { second, machineId } = await joinWorker(local, base);
  expect(await local.request({ type: "worker_remove", workerId: machineId })).toMatchObject({ ok: true });
  const view = (await second.next("state", (s) => s.state.worker.state === "error")).state.worker;
  expect(view.error).toContain("removed this computer");
  expect((await local.next("state", (s) => s.state.machines.list.length === 0)).state.machines.list).toEqual(
    [],
  );
  expect(mainDb.listWorkers()).toEqual([]);

  expect(await second.request({ type: "worker_leave" })).toMatchObject({ ok: true });
  expect((await second.next("state", (s) => s.state.worker.state === "off")).state.worker).toEqual({
    state: "off",
  });
});

/** The model calls of answering sessions (consultations.ts), told apart by their session id. */
const consultCalls = () => model.calls.filter((call) => call.sessionId.startsWith("consult:"));

test("a chat here consults a worker's project: the approved question alone crosses, the answer comes back", async () => {
  const { local, base } = await mainOn();
  const { second } = await joinWorker(local, base);
  writeFileSync(join(workerHome, "notes.txt"), "The lab port is 7071.\n");
  expect(await second.request({ type: "project_add", path: workerHome })).toMatchObject({ ok: true });
  const folder = (
    await local.next("state", (s) => (s.state.machines.list[0]?.info?.projects.length ?? 0) === 1)
  ).state.machines.list[0]?.info?.projects[0]?.path as string;

  const question = "Which port does the lab use?";
  model.script.push(
    scriptedAnswer(toolCallBlock("consult_peer", { peer: "Lab PC", folder, question }, { id: "c1" })),
    // The worker's answering session reads, then answers with the fake model's echo.
    scriptedAnswer(toolCallBlock("read", { path: "notes.txt" }, { id: "r1" })),
  );
  const chatId = (
    await local.request({
      type: "chat_create",
      model: "fake/echo-1",
      cwd: join(dir, "main"),
      text: "Private plan: ask the lab PC which port it uses",
    })
  ).createdId as string;
  const waiting = (await local.next("state", (s) => s.state.chats[0]?.status === "waiting")).state.chats[0];
  expect(waiting?.pendingApprovals).toEqual([
    expect.objectContaining({
      approvalId: "c1",
      tool: "consult_peer",
      summary: expect.stringContaining(question),
    }),
  ]);
  // Nothing crossed before the approval.
  expect(consultCalls()).toEqual([]);
  expect(await local.request({ type: "chat_answer", chatId, approvalId: "c1", allow: true })).toMatchObject({
    ok: true,
  });
  await local.next("state", (s) => s.state.chats[0]?.status === "idle");

  const [first, last] = [consultCalls()[0], consultCalls().at(-1)];
  expect(first?.context.systemPrompt).toContain("answering one question");
  expect(first?.context.tools?.map((tool) => tool.name).sort()).toEqual(["ast_grep", "glob", "grep", "read"]);
  expect(first?.context.messages).toEqual([expect.objectContaining({ role: "user", content: question })]);
  // The answering session saw the file, never the asking chat.
  expect(JSON.stringify(last?.context.messages)).toContain("The lab port is 7071.");
  expect(JSON.stringify(consultCalls())).not.toContain("Private plan");
  const answered = model.calls.at(-1);
  expect(answered?.sessionId).toBe(chatId);
  expect(JSON.stringify(answered?.context.messages)).toContain("Answer from Lab PC");
  // The worker's ledger files the answer under consultations, on the worker's own accounts.
  const day = new Date().toLocaleDateString("sv");
  expect(workerDb.ledgerRows(day, day)).toEqual([expect.objectContaining({ source: "consult", calls: 1 })]);
});

test("a worker consults the main computer only in the projects its owner opened, until they are closed", async () => {
  const mainFolder = join(dir, "main");
  const { local, base } = await mainOn();
  const projectId = (await local.request({ type: "project_add", path: mainFolder })).createdId as string;
  const path = (await local.next("state", (s) => s.state.projects.length === 1)).state.projects[0]
    ?.path as string;
  const { second, machineId } = await joinWorker(local, base);
  const ask = toolCallBlock(
    "consult_peer",
    { peer: "main", folder: path, question: "What is here?" },
    { id: "w1" },
  );

  // Not opened: refused on this side before anyone is asked.
  model.script.push(scriptedAnswer(ask));
  const chatId = (
    await second.request({ type: "chat_create", model: "fake/echo-1", cwd: workerHome, text: "Ask main" })
  ).createdId as string;
  await second.next("state", (s) => s.state.chats[0]?.status === "idle");
  expect(JSON.stringify(model.calls.at(-1)?.context.messages)).toContain("does not let you consult");
  expect(consultCalls()).toEqual([]);

  // Opened by the main computer's owner: the worker learns it and may ask.
  expect(
    await local.request({ type: "machine_consult_set", machineId, projectIds: [projectId] }),
  ).toMatchObject({
    ok: true,
  });
  expect(
    (await second.next("state", (s) => (s.state.worker.consultable?.length ?? 0) === 1)).state.worker
      .consultable,
  ).toEqual([{ name: "main", path }]);
  model.script.push(scriptedAnswer(ask));
  await second.request({ type: "chat_send", chatId, text: "Ask main again" });
  await second.next("state", (s) => s.state.chats[0]?.status === "waiting");
  await second.request({ type: "chat_answer", chatId, approvalId: "w1", allow: true });
  await second.next("state", (s) => s.state.chats[0]?.status === "idle" && consultCalls().length === 1);
  expect(JSON.stringify(model.calls.at(-1)?.context.messages)).toContain("Answer from Main computer");
  const day = new Date().toLocaleDateString("sv");
  expect(mainDb.ledgerRows(day, day).filter((row) => row.source === "consult")).toEqual([
    expect.objectContaining({ calls: 1, userId: "owner" }),
  ]);

  // Closed again: the worker is told at once.
  await local.request({ type: "machine_consult_set", machineId, projectIds: [] });
  expect(
    (await second.next("state", (s) => s.state.worker.consultable?.length === 0)).state.worker.consultable,
  ).toEqual([]);
});
