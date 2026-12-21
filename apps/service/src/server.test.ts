import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunStart } from "@vidar/engines";
import type { AssistantMessage, CallRequest } from "@vidar/llm";
import { scriptedAnswer, textBlock, toolCallBlock } from "@vidar/llm/testing";
import { type Layout, MIN_CLIENT_PROTOCOL, PROTOCOL_VERSION, type ServiceMessage } from "@vidar/protocol";
import { MIGRATIONS, openDatabase, type ServiceDatabase } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import type { RunningService } from "./server.ts";
import { SOLIDCRAFT_VERSION } from "./solidcraft.ts";
import { connect as connectTo, hello, startTestService } from "./testing.ts";
import { SAMPLE_CONVERSATION, storedZip } from "./testing-claude.ts";
import { findBrowser } from "./ui-headless.ts";

/** Removes a folder, waiting a little while something (a browser that just ended) still holds it. */
async function removeDir(path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt >= 50) throw error;
      await Bun.sleep(200);
    }
  }
}

let dir: string;
let db: ServiceDatabase;
let service: RunningService;
let ledger: Ledger;
/** Every call that reached the accounts, after the ledger's budget checks. */
let calls: CallRequest[];
/** Answers the model gives before it falls back to echoing. */
let script: AssistantMessage[];

/** A service on the test database whose ledger reads logs from `dir/claude` and `dir/omp`. */
function serve(): RunningService {
  const started = startTestService(db, dir, { calls, script });
  ledger = started.ledger;
  return started.service;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidar-service-"));
  db = openDatabase(":memory:");
  calls = [];
  script = [];
  service = serve();
});

afterEach(async () => {
  await service.stop();
  db.close();
  // A headless browser's helper processes let go of its profile a moment after it ends.
  await removeDir(dir);
});

const connect = () => connectTo(service.port);

test("hello is answered with welcome and the workspace state", async () => {
  const client = await connect();
  client.send(hello);
  expect(await client.next("welcome")).toMatchObject({
    protocolVersion: PROTOCOL_VERSION,
    status: {
      serviceVersion: "0.0.0-test",
      clients: 1,
      database: { schemaVersion: MIGRATIONS.length, workspaces: 1 },
    },
  });
  expect((await client.next("state")).state).toMatchObject({ projects: [], runs: [] });
  client.close();
});

test("a client from another protocol version is told why and disconnected", async () => {
  const client = await connect();
  client.send({ ...hello, protocolVersion: PROTOCOL_VERSION + 1 });
  expect(await client.next("error")).toMatchObject({ code: "protocol_mismatch" });
  expect(await client.closed).toBe(4001);
});

test("an older client within the protocol window gets its state; one older than the window is refused", async () => {
  const older = await connect();
  older.send({ ...hello, protocolVersion: MIN_CLIENT_PROTOCOL });
  expect(await older.next("welcome")).toMatchObject({ protocolVersion: PROTOCOL_VERSION });
  expect((await older.next("state")).state).toMatchObject({ projects: [], runs: [] });
  older.close();

  const tooOld = await connect();
  tooOld.send({ ...hello, protocolVersion: MIN_CLIENT_PROTOCOL - 1 });
  expect(await tooOld.next("error")).toMatchObject({
    code: "protocol_mismatch",
    message: `Service speaks protocol v${PROTOCOL_VERSION}, client sent v${MIN_CLIENT_PROTOCOL - 1}.`,
  });
  expect(await tooOld.closed).toBe(4001);
});

test("requests before hello and malformed frames get errors, not silence", async () => {
  const client = await connect();
  client.send({ type: "ping", id: "1" });
  expect(await client.next("error")).toMatchObject({ code: "not_greeted" });
  client.send("{not json");
  expect(await client.next("error")).toMatchObject({ code: "bad_frame" });
  client.close();
});

test("a malformed request with an id gets a failed ack for that id at once", async () => {
  const client = await connect();
  client.send(hello);
  await client.next("welcome");
  client.send({ type: "ledger_query", id: "shape", from: 42 });
  const shape = await client.next("ack", (a) => a.id === "shape");
  expect(shape.ok).toBe(false);
  expect(shape.error).toContain("ledger_query");
  expect(shape.error).toContain("from");
  client.send({ type: "no_such_request", id: "unknown" });
  expect(await client.next("ack", (a) => a.id === "unknown")).toMatchObject({
    ok: false,
    error: 'Unknown request type "no_such_request".',
  });
  // A valid request on the same socket is answered as before.
  const from = new Date(Date.now() - 3_600_000).toISOString();
  expect(await client.request({ type: "ledger_query", from })).toMatchObject({ ok: true });
  client.close();
});

test("other clients see the client count change on connect and disconnect", async () => {
  const first = await connect();
  first.send(hello);
  await first.next("status", (s) => s.status.clients === 1);

  const second = await connect();
  second.send(hello);
  await first.next("status", (s) => s.status.clients === 2);
  second.close();
  await first.next("status", (s) => s.status.clients === 1);
  first.close();
});

test("adding a folder that does not exist fails with a reason, and other spellings of a project are refused", async () => {
  const client = await connect();
  client.send(hello);
  expect(await client.request({ type: "project_add", path: join(dir, "missing") })).toMatchObject({
    ok: false,
    error: expect.stringContaining("No folder"),
  });
  expect(await client.request({ type: "project_add", path: dir })).toMatchObject({ ok: true });
  // Another spelling of the same folder: the canonical long path (tmpdir() can be an 8.3 short path such as
  // C:\Users\EMIR~1.SAR\… on Windows), in another case where the file system ignores case.
  const respelled = realpathSync.native(dir);
  const other = process.platform === "win32" ? respelled.toUpperCase() : respelled;
  expect(await client.request({ type: "project_add", path: other })).toMatchObject({
    ok: false,
    error: "This folder is already a project.",
  });
  client.close();
});

test("a run waits on its approval, finishes after it, and keeps its history", async () => {
  const client = await connect();
  client.send(hello);
  const projectId = (await client.request({ type: "project_add", path: dir })).createdId;
  const start = await client.request({
    type: "run_start",
    projectId,
    engine: "claude",
    prompt: "Say hi\nmore",
  });
  const runId = start.createdId;
  expect(start.ok).toBe(true);

  const waiting = await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  expect(waiting.state.runs[0]).toMatchObject({
    id: runId,
    title: "Say hi",
    pendingApprovals: [{ approvalId: "a1", tool: "Bash", summary: "echo hi" }],
  });

  // While the turn waits, a message joins the run's queue (a steer by default) and can be taken back.
  expect(await client.request({ type: "run_send", runId, text: "too early" })).toMatchObject({ ok: true });
  const queued = await client.next("state", (s) => (s.state.runs[0]?.queued.length ?? 0) > 0);
  expect(queued.state.runs[0]?.queued).toEqual([
    { id: expect.any(String), text: "too early", mode: "steer" },
  ]);
  const queuedId = queued.state.runs[0]?.queued[0]?.id ?? "";
  expect(await client.request({ type: "run_unqueue", runId, queuedId })).toMatchObject({ ok: true });
  expect(await client.request({ type: "run_unqueue", runId, queuedId })).toMatchObject({
    ok: false,
    error: "This message already reached the agent.",
  });
  expect(await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true })).toMatchObject({
    ok: true,
  });
  const idle = await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  expect(idle.state.runs[0]).toMatchObject({
    pendingApprovals: [],
    inputTokens: 10,
    outputTokens: 5,
    costUsd: 0.01,
    costIsEstimate: true,
    model: "fake-1",
  });
  expect(await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true })).toMatchObject({
    ok: false,
    error: "This approval was already answered, or it expired when the agent was restarted.",
  });

  client.send({ type: "run_open", runId, id: "h" });
  const history = await client.next("run_history");
  expect(history.events.map((e) => e.event.kind)).toEqual([
    "message",
    "status",
    "status",
    "approval",
    "status",
    "approval_resolved",
    "message",
    "usage",
    "status",
  ]);
  // The run works in the folder's canonical spelling; tmpdir() can be an 8.3 short path on Windows.
  expect(history.events[6]?.event).toEqual({
    kind: "message",
    role: "assistant",
    text: `ok in ${realpathSync.native(dir)}`,
  });
  client.close();
});

test("a run's id is the service's own, never the request's id", async () => {
  const first = await connect();
  first.send(hello);
  const one = await first.request({ type: "run_start", engine: "claude", prompt: "One" });
  // Another connection (the app after a restart) counts its request ids from 1 again.
  const second = await connect();
  second.send(hello);
  const two = await second.request({ type: "run_start", engine: "claude", prompt: "Two" });
  expect(one).toMatchObject({ ok: true });
  expect(two).toMatchObject({ ok: true });
  expect(one.createdId).not.toBe(one.id);
  expect(two.createdId).not.toBe(one.createdId);
  first.close();
  second.close();
});

test("a run's question is answered once, and its checkpoint is undone only when the turn is over", async () => {
  const client = await connect();
  client.send(hello);
  const runId = (await client.request({ type: "run_start", engine: "vidar", prompt: "Pick" })).createdId;
  const waiting = await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  expect(waiting.state.runs[0]?.pendingQuestions).toEqual([
    { questionId: "q1", question: "Which one?", options: ["A", "B"], allowText: false },
  ]);

  expect(await client.request({ type: "run_undo", runId, checkpointId: "cp1" })).toMatchObject({
    ok: false,
    error: "Changes can be undone only once the agent has finished its turn.",
  });
  expect(
    await client.request({ type: "run_reply_question", runId, questionId: "q1", answer: "B" }),
  ).toMatchObject({ ok: true });
  const idle = await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  expect(idle.state.runs[0]?.pendingQuestions).toEqual([]);
  expect(
    await client.request({ type: "run_reply_question", runId, questionId: "q1", answer: "A" }),
  ).toMatchObject({
    ok: false,
    error: "This question was already answered, or it expired when the agent was restarted.",
  });

  expect(await client.request({ type: "run_undo", runId, checkpointId: "cp1" })).toMatchObject({ ok: true });
  expect((await client.next("run_event", (e) => e.event.kind === "checkpoint_undone")).event).toEqual({
    kind: "checkpoint_undone",
    checkpointId: "cp1",
  });
  expect(await client.request({ type: "run_undo", runId, checkpointId: "cp1" })).toMatchObject({
    ok: false,
    error: "These changes were already undone, or the agent was restarted since and no longer holds them.",
  });

  // Engines without checkpoints say so instead of failing silently.
  const other = (await client.request({ type: "run_start", engine: "claude", prompt: "Hi" })).createdId;
  await client.next("state", (s) => s.state.runs.find((r) => r.id === other)?.status === "waiting");
  await client.request({ type: "run_answer", runId: other, approvalId: "a1", allow: true });
  await client.next("state", (s) => s.state.runs.find((r) => r.id === other)?.status === "idle");
  expect(await client.request({ type: "run_undo", runId: other, checkpointId: "cp1" })).toMatchObject({
    ok: false,
    error: "This engine keeps no checkpoints.",
  });
  client.close();
});

test("a provider login is relayed: the page link, a question, the answer, then the new account", async () => {
  const client = await connect();
  client.send(hello);
  const ack = await client.request({ type: "account_login", provider: "anthropic", label: "Personal" });
  const loginId = ack.createdId;
  expect(ack.ok).toBe(true);

  expect((await client.next("login_event", (m) => m.loginId === loginId)).event).toEqual({
    kind: "auth_url",
    url: "https://example.com/authorize",
  });
  const question = (await client.next("login_event", (m) => m.event.kind === "prompt")).event;
  expect(question).toMatchObject({ kind: "prompt", input: "manual_code", message: "Paste the code" });
  const promptId = question.kind === "prompt" ? question.promptId : "";

  expect(await client.request({ type: "login_answer", loginId, promptId, value: "good" })).toMatchObject({
    ok: true,
  });
  expect(await client.next("login_done")).toMatchObject({ loginId, ok: true, accountId: "acc-1" });
  const state = await client.next("state", (s) => s.state.accounts.length === 1);
  expect(state.state.accounts[0]).toMatchObject({ label: "Personal", kind: "oauth" });

  expect(await client.request({ type: "login_answer", loginId, promptId, value: "late" })).toMatchObject({
    ok: false,
  });
  client.close();
});

test("a login the user cancels ends with a cancelled result", async () => {
  const client = await connect();
  client.send(hello);
  const loginId = (await client.request({ type: "account_login", provider: "anthropic", label: "x" }))
    .createdId;
  await client.next("login_event", (m) => m.event.kind === "prompt");
  await client.request({ type: "login_cancel", loginId });
  expect(await client.next("login_done")).toMatchObject({ loginId, ok: false, error: "Login cancelled." });
  client.close();
});

test("runs that were on a turn when the service died come back as interrupted; runs at rest stay", () => {
  const path = join(dir, "vidar.db");
  const first = openDatabase(path);
  const now = new Date().toISOString();
  const row = {
    cwd: dir,
    engine: "claude" as const,
    ownerUserId: "owner",
    title: "t",
    createdAt: now,
    updatedAt: now,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
    forward: true,
  };
  first.insertRun({ ...row, id: "r", status: "working" });
  first.insertRun({ ...row, id: "rested", status: "idle" });
  first.close();

  const reopened = openDatabase(path);
  expect(reopened.interruptLiveRuns(new Date().toISOString())).toEqual(["r"]);
  expect(reopened.getRun("r")?.status).toBe("interrupted");
  expect(reopened.getRun("rested")?.status).toBe("idle");
  expect(reopened.listEvents("r").at(-1)?.event).toMatchObject({ kind: "status", status: "interrupted" });
  reopened.close();
});

test("Stop leaves an idle run as it is and ends only a turn; either way the run takes the next message", async () => {
  const client = await connect();
  client.send(hello);
  const runId = (await client.request({ type: "run_start", engine: "claude", prompt: "Hi" })).createdId;
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
  await client.next("state", (s) => s.state.runs[0]?.status === "idle");

  expect(await client.request({ type: "run_stop", runId })).toMatchObject({ ok: true });
  client.send({ type: "run_open", runId, id: "h" });
  expect((await client.next("run_history")).events.at(-1)?.event).toEqual({ kind: "status", status: "idle" });

  expect(await client.request({ type: "run_send", runId, text: "Again" })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.runs[0]?.pendingApprovals[0]?.approvalId === "a2");
  expect(await client.request({ type: "run_stop", runId })).toMatchObject({ ok: true });
  const stopped = await client.next("state", (s) => s.state.runs[0]?.status === "cancelled");
  expect(stopped.state.runs[0]?.pendingApprovals).toEqual([]);

  // The stopped turn's engine is gone; the next message resumes the run with a new one.
  expect(await client.request({ type: "run_send", runId, text: "Once more" })).toMatchObject({ ok: true });
  const resumed = await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  expect(resumed.state.runs[0]?.pendingApprovals).toEqual([
    { approvalId: "a3", tool: "Bash", summary: "echo hi" },
  ]);
  client.close();
});

test("after a restart a message resumes the run with its engine session, and the open approval expired", async () => {
  const starts: RunStart[] = [];
  await service.stop();
  service = startTestService(db, dir, { calls, script }, { starts }).service;
  let client = await connect();
  client.send(hello);
  const runId = (await client.request({ type: "run_start", engine: "claude", prompt: "Hi" })).createdId;
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  client.close();

  // The service stops while the run waits on its approval.
  await service.stop();
  service = startTestService(db, dir, { calls, script }, { starts }).service;
  client = await connect();
  client.send(hello);
  const restarted = await client.next("state");
  expect(restarted.state.runs[0]).toMatchObject({ id: runId, status: "interrupted", pendingApprovals: [] });
  expect(await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true })).toMatchObject({
    ok: false,
  });

  expect(await client.request({ type: "run_send", runId, text: "Go on" })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  expect(starts).toHaveLength(2);
  expect(starts[1]).toMatchObject({
    runId,
    prompt: "Go on",
    resume: { session: `session-${runId}`, transcript: [{ role: "user", text: "Hi" }], turns: 1 },
  });
  expect(await client.request({ type: "run_answer", runId, approvalId: "a2", allow: true })).toMatchObject({
    ok: true,
  });
  await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  client.close();
});

test("a run from before runs could be resumed (status done, no session) takes a follow-up", async () => {
  const starts: RunStart[] = [];
  await service.stop();
  const now = new Date().toISOString();
  db.insertRun({
    id: "old",
    cwd: dir,
    engine: "claude",
    ownerUserId: "owner",
    title: "Old one",
    status: "done",
    model: "claude-old",
    createdAt: now,
    updatedAt: now,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
    forward: false,
  });
  db.appendEvent("old", { seq: 1, at: now, event: { kind: "message", role: "user", text: "Fix it" } });
  db.appendEvent("old", { seq: 2, at: now, event: { kind: "message", role: "assistant", text: "Fixed." } });
  db.appendEvent("old", { seq: 3, at: now, event: { kind: "status", status: "done" } });
  service = startTestService(db, dir, { calls, script }, { starts }).service;
  const client = await connect();
  client.send(hello);

  expect(await client.request({ type: "run_send", runId: "old", text: "And the tests?" })).toMatchObject({
    ok: true,
  });
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  expect(starts[0]).toMatchObject({
    runId: "old",
    prompt: "And the tests?",
    model: "claude-old",
    resume: {
      context: [],
      transcript: [
        { role: "user", text: "Fix it" },
        { role: "assistant", text: "Fixed." },
      ],
      turns: 1,
    },
  });
  expect(starts[0]?.resume?.session).toBeUndefined();
  client.send({ type: "run_open", runId: "old", id: "h" });
  const events = (await client.next("run_history")).events;
  expect(events[3]).toMatchObject({
    seq: 4,
    event: { kind: "message", role: "user", text: "And the tests?" },
  });
  client.close();
});

test("an idle run's engine is released after a while and the next message resumes it", async () => {
  const starts: RunStart[] = [];
  await service.stop();
  service = startTestService(db, dir, { calls, script }, { starts, runs: { releaseAfterMs: 20 } }).service;
  const client = await connect();
  client.send(hello);
  const runId = (await client.request({ type: "run_start", engine: "claude", prompt: "Hi" })).createdId;
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
  await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  // A real wait: the release timer runs inside the service, which shows no sign of it over the socket.
  await Bun.sleep(60);

  expect(await client.request({ type: "run_send", runId, text: "Next" })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  expect(starts.map((start) => start.resume?.session)).toEqual([undefined, `session-${runId}`]);
  // Released, not ended: no status of its own was recorded for it.
  client.send({ type: "run_open", runId, id: "h" });
  const statuses = (await client.next("run_history")).events.flatMap((e) =>
    e.event.kind === "status" ? [e.event.status] : [],
  );
  expect(statuses).toEqual(["starting", "working", "waiting", "idle", "starting", "working", "waiting"]);
  client.close();
});

test("a released Vidar run wakes at rest to be compacted or cleared, and goes on from there", async () => {
  await service.stop();
  service = startTestService(
    db,
    dir,
    { calls, script },
    { vidarEngine: true, runs: { releaseAfterMs: 20 } },
  ).service;
  const client = await connect();
  client.send(hello);
  const runId = (
    await client.request({ type: "run_start", engine: "vidar", model: "fake/echo-1", prompt: "one" })
  ).createdId as string;
  await client.next("run_event", (e) => e.event.kind === "message" && e.event.text === "echo: one (1)");
  await client.request({ type: "run_send", runId, text: "two" });
  await client.next("run_event", (e) => e.event.kind === "message" && e.event.text === "echo: two (3)");
  await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  // A real wait: the release timer runs inside the service.
  await Bun.sleep(60);

  expect(await client.request({ type: "run_compact", runId })).toMatchObject({ ok: true });
  expect((await client.next("run_event", (e) => e.event.kind === "compacted")).event).toMatchObject({
    messages: 2,
    requested: true,
  });
  await client.request({ type: "run_send", runId, text: "three" });
  // The summary joined to "two", its answer, and "three".
  await client.next("run_event", (e) => e.event.kind === "message" && e.event.text === "echo: three (3)");
  await client.next("state", (s) => s.state.runs[0]?.status === "idle");
  await Bun.sleep(60);

  expect(await client.request({ type: "run_clear", runId })).toMatchObject({ ok: true });
  expect(
    (await client.next("run_event", (e) => e.event.kind === "compacted" && e.event.cleared === true)).event,
  ).toMatchObject({ messages: 4 });
  await client.request({ type: "run_send", runId, text: "four" });
  await client.next("run_event", (e) => e.event.kind === "message" && e.event.text === "echo: four (1)");

  const claude = (await client.request({ type: "run_start", engine: "claude", prompt: "Hi" }))
    .createdId as string;
  expect(await client.request({ type: "run_clear", runId: claude })).toMatchObject({
    ok: false,
    error: "Only Vidar's own agent on this computer can be cleared.",
  });
  client.close();
});

test("a run starts without a project, in the home folder by default, and joins a project added later", async () => {
  const client = await connect();
  client.send(hello);
  const home = realpathSync.native(dir);

  expect(
    await client.request({ type: "run_start", engine: "claude", prompt: "x", cwd: join(dir, "missing") }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("No folder") });

  const runId = (await client.request({ type: "run_start", engine: "claude", prompt: "Anywhere" })).createdId;
  const started = await client.next("state", (s) => s.state.runs[0]?.id === runId);
  expect(started.state.runs[0]?.cwd).toBe(home);
  expect(started.state.runs[0]?.projectId).toBeUndefined();
  expect(started.state.homeDir).toBe(dir);
  expect(started.state.recentFolders).toEqual([home]);

  // The engine really worked in that folder.
  await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
  expect(
    (await client.next("run_event", (e) => e.event.kind === "message" && e.event.role === "assistant")).event,
  ).toEqual({ kind: "message", role: "assistant", text: `ok in ${home}` });

  // A project is a saved folder: adding one groups runs already in it; removing it leaves them alone.
  const projectId = (await client.request({ type: "project_add", path: dir })).createdId;
  expect((await client.next("state", (s) => s.state.projects.length === 1)).state.runs[0]?.projectId).toBe(
    projectId,
  );
  expect(await client.request({ type: "project_remove", projectId })).toMatchObject({ ok: true });
  const after = await client.next("state", (s) => s.state.projects.length === 0);
  expect(after.state.runs[0]).toMatchObject({ id: runId, cwd: home });
  expect(after.state.runs[0]?.projectId).toBeUndefined();
  client.close();
});

test("the owner's plan reminders are in the state, change from the app, and shape the next chat's first turn", async () => {
  const client = await connect();
  client.send(hello);
  expect((await client.next("state")).state.planReminders).toEqual({
    enabled: false,
    max: 3,
    firstPlan: false,
  });
  expect(
    await client.request({ type: "plan_reminders_set", enabled: true, max: 2, firstPlan: true }),
  ).toMatchObject({ ok: true });
  const changed = await client.next("state", (s) => s.state.planReminders?.enabled === true);
  expect(changed.state.planReminders).toEqual({ enabled: true, max: 2, firstPlan: true });
  expect(db.getUiValue("plan_reminders")).toEqual({ enabled: true, max: 2, firstPlan: true });
  // A chat's agent reads them at its turn: the first message must start with a plan.
  await client.request({ type: "chat_create", model: "fake/echo-1", text: "Add a login page." });
  await client.next("chat_message", (m) => m.message.role === "assistant");
  // Asked in the message alone: a forced tool_choice would rewrite the message cache (ADR 0062).
  expect(String(calls.at(-1)?.context.messages.at(-1)?.content)).toContain("You MUST call todo first");
  expect(calls.at(-1)?.context.toolChoice).toBeUndefined();
  client.close();
});

test("the owner's gates are in the state, change from the app, and hold the next chat's agent", async () => {
  const client = await connect();
  client.send(hello);
  const off = { checks: false, readFirst: false, proof: false, review: false };
  expect((await client.next("state")).state.gates).toEqual(off);
  const on = { checks: true, readFirst: true, proof: true, review: false };
  expect(await client.request({ type: "gates_set", ...on })).toMatchObject({ ok: true });
  const changed = await client.next("state", (s) => s.state.gates?.checks === true);
  expect(changed.state.gates).toEqual(on);
  expect(db.getUiValue("gates")).toEqual(on);
  // A chat's agent reads them at its next check: a plan step without a check is refused.
  script.push(
    scriptedAnswer(toolCallBlock("todo", { items: [{ text: "Add a login page" }] })),
    scriptedAnswer("Planned."),
  );
  await client.request({ type: "chat_create", model: "fake/echo-1", text: "Add a login page." });
  await client.next("chat_message", (m) => m.message.role === "assistant");
  const refused = calls.at(-1)?.context.messages.at(-1);
  expect(refused?.role).toBe("toolResult");
  expect(JSON.stringify(refused)).toContain("has no check");
  client.close();
});

test("the owner's command rules are in the state, change from the app, and deny the next chat's command", async () => {
  const client = await connect();
  client.send(hello);
  expect((await client.next("state")).state.commandRules).toEqual([]);
  const rules = [
    { pattern: "echo *", effect: "deny" },
    { pattern: "echo *", effect: "deny" },
  ];
  expect(await client.request({ type: "command_rules_set", rules })).toMatchObject({ ok: true });
  const changed = await client.next("state", (s) => (s.state.commandRules?.length ?? 0) > 0);
  // The same rule twice is kept once.
  expect(changed.state.commandRules).toEqual([{ pattern: "echo *", effect: "deny" }]);
  expect(db.getUiValue("command_rules")).toEqual([{ pattern: "echo *", effect: "deny" }]);
  script.push(scriptedAnswer(toolCallBlock("shell", { command: "echo hi" })), scriptedAnswer("Refused."));
  await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    text: "Say hi.",
    controls: { approvals: "yolo" },
  });
  await client.next("chat_message", (m) => m.message.role === "assistant");
  const refused = calls.at(-1)?.context.messages.at(-1);
  expect(JSON.stringify(refused)).toContain("Your rule denies `echo *`");
  expect(await client.request({ type: "command_rules_set", rules: [] })).toMatchObject({ ok: true });
  client.close();
});

test("approving a chat's proposed plan sends the app's words in the mode picked", async () => {
  const client = await connect();
  client.send(hello);
  await client.next("state");
  script.push(scriptedAnswer("Here is my plan."), scriptedAnswer("Building it."));
  const created = await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    text: "Plan a login page.",
    controls: { approvals: "plan" },
  });
  const chatId = created.createdId as string;
  await client.next("chat_message", (m) => m.message.role === "assistant");
  expect(
    await client.request({ type: "chat_plan_approve", chatId, approvals: "write", text: "Plan onaylandı." }),
  ).toMatchObject({
    ok: true,
  });
  await client.next(
    "chat_message",
    (m) => m.message.role === "assistant" && m.message.text === "Building it.",
  );
  expect(calls.at(-1)?.context.messages.at(-1)?.content).toContain("Plan onaylandı.");
  // The mode is told in front of the message that changed it; the system prompt stays (ADR 0062).
  expect(calls.at(-1)?.context.messages.at(-1)?.content).not.toContain("The user chose plan mode");
  expect(calls.at(-2)?.context.messages.at(-1)?.content).toContain("The user chose plan mode");
  expect(calls.at(-1)?.context.systemPrompt).toBe(calls.at(-2)?.context.systemPrompt as string);
  expect(
    await client.request({ type: "chat_plan_approve", chatId: "gone", approvals: "yolo" }),
  ).toMatchObject({
    ok: false,
  });
  client.close();
});

test("a chat answers, continues with its whole history, survives reopening, and can be renamed and deleted", async () => {
  const client = await connect();
  client.send(hello);
  expect(await client.request({ type: "chat_create", model: "not a ref", text: "hi" })).toMatchObject({
    ok: false,
  });
  const created = await client.request({ type: "chat_create", model: "fake/echo-1", text: "Hello\nmore" });
  const chatId = created.createdId;
  expect(created.ok).toBe(true);

  // Seq 2 is the hidden row of what the agent was told of its surroundings (ADR 0062).
  expect((await client.next("chat_message", (m) => m.message.role === "assistant")).message).toMatchObject({
    seq: 3,
    text: "echo: Hello\nmore (1)",
    model: "fake/echo-1",
  });
  const idle = await client.next("state", (s) => s.state.chats[0]?.status === "idle");
  expect(idle.state.chats[0]).toMatchObject({
    id: chatId,
    title: "Hello",
    inputTokens: 10,
    costUsd: 0.01,
    lastAnswer: { text: "echo: Hello more (1)" },
  });
  // The turn is over: Home shows the answer, not a turn.
  expect(idle.state.chats[0]?.turn).toBeUndefined();

  expect(await client.request({ type: "chat_send", chatId, text: "again" })).toMatchObject({ ok: true });
  // The second call carried the first question, its answer and the new message.
  expect((await client.next("chat_message", (m) => m.message.seq === 5)).message.text).toBe(
    "echo: again (3)",
  );

  client.send({ type: "chat_open", chatId, id: "h" });
  const history = await client.next("chat_history");
  expect(history.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
  expect(history.draft).toBeUndefined();
  expect(history.messages[1]).not.toHaveProperty("payload");

  expect(await client.request({ type: "chat_rename", chatId, title: "  Greeting  " })).toMatchObject({
    ok: true,
  });
  await client.next("state", (s) => s.state.chats[0]?.title === "Greeting");

  expect(await client.request({ type: "chat_delete", chatId })).toMatchObject({ ok: true });
  expect(await client.next("chat_deleted")).toMatchObject({ chatId });
  await client.next("state", (s) => s.state.chats.length === 0);
  expect(await client.request({ type: "chat_send", chatId, text: "gone" })).toMatchObject({
    ok: false,
    error: "This chat no longer exists.",
  });
  client.close();
});

test("a chat message carries images and text files to the model, and the stored message names them", async () => {
  const client = await connect();
  client.send(hello);
  const pixel = Buffer.from("not really a png").toString("base64");
  const created = await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    text: "What is on the screen?",
    attachments: [{ kind: "image", name: "ekran.png", mimeType: "image/png", data: pixel }],
  });
  const chatId = created.createdId as string;
  const first = await client.next("chat_message", (m) => m.message.role === "user");
  expect(first.message.attachments).toEqual([{ kind: "image", name: "ekran.png" }]);
  await client.next("state", (s) => s.state.chats[0]?.status === "idle");
  expect(calls.at(-1)?.context.messages.at(-1)?.content).toEqual([
    // The first message opens with the context reminder (ADR 0062).
    { type: "text", text: expect.stringContaining("</system-reminder>\n\nWhat is on the screen?") },
    { type: "text", text: "[image: ekran.png]" },
    { type: "image", data: pixel, mimeType: "image/png" },
  ]);

  expect(
    await client.request({
      type: "chat_send",
      chatId,
      text: "Compare with the log.",
      attachments: [{ kind: "text", name: "seri-log.txt", text: "I (120) wifi: connected" }],
    }),
  ).toMatchObject({ ok: true });
  await client.next("chat_message", (m) => m.message.text.startsWith("echo: Compare"));
  expect(calls.at(-1)?.context.messages.at(-1)?.content).toEqual([
    // The chat still has no topic: the reminder asks for one again.
    { type: "text", text: expect.stringContaining("</system-reminder>\n\nCompare with the log.") },
    { type: "text", text: '<file name="seri-log.txt">\nI (120) wifi: connected\n</file>' },
  ]);

  // A picture alone needs no words; a message with neither is refused.
  expect(
    await client.request({
      type: "chat_send",
      chatId,
      text: "",
      attachments: [{ kind: "image", name: "router.png", mimeType: "image/png", data: pixel }],
    }),
  ).toMatchObject({ ok: true });
  await client.next("chat_message", (m) => m.message.text.startsWith("echo: [image: router.png]"));
  expect(calls.at(-1)?.context.messages.at(-1)?.content).toEqual([
    { type: "text", text: expect.stringMatching(/^<system-reminder>\n[\s\S]*<\/system-reminder>$/) },
    { type: "text", text: "[image: router.png]" },
    { type: "image", data: pixel, mimeType: "image/png" },
  ]);
  expect(await client.request({ type: "chat_send", chatId, text: " " })).toMatchObject({
    ok: false,
    error: "Write a message or attach something.",
  });

  // Reopened, the messages still name what they carried; the content stays with the model's copy.
  client.send({ type: "chat_open", chatId, id: "h" });
  const history = await client.next("chat_history");
  expect(history.messages.filter((m) => m.role === "user").map((m) => m.attachments)).toEqual([
    [{ kind: "image", name: "ekran.png" }],
    [{ kind: "text", name: "seri-log.txt" }],
    [{ kind: "image", name: "router.png" }],
  ]);
  client.close();
});

test("a chat keeps its prompt cache warm for the minutes the user set, and the setting is stored", async () => {
  const client = await connect();
  client.send(hello);
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", text: "one" }))
    .createdId as string;
  await client.next("state", (s) => s.state.chats[0]?.status === "idle");
  expect(await client.request({ type: "chat_keep_warm", chatId, minutes: 60 })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.chats[0]?.keepWarmMinutes === 60);
  expect(await client.request({ type: "chat_keep_warm", chatId, minutes: 0 })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.chats[0]?.keepWarmMinutes === 0);
  client.close();
});

test("a pinned chat says so in the state until it is unpinned", async () => {
  const client = await connect();
  client.send(hello);
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", text: "one" }))
    .createdId as string;
  await client.next("state", (s) => s.state.chats[0]?.status === "idle");
  expect(await client.request({ type: "chat_pin", chatId, pinned: true })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.chats[0]?.pinned === true);
  expect(await client.request({ type: "chat_pin", chatId, pinned: false })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.chats[0] !== undefined && s.state.chats[0].pinned === undefined);
  client.close();
});

test("a chat compacts and clears its agent's context on request, and its messages stay visible", async () => {
  const client = await connect();
  client.send(hello);
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", text: "one" }))
    .createdId as string;
  // Every model call reads 10 input tokens: the chat's total tells how many calls are done.
  const idleAfter = (calls: number) =>
    client.next(
      "state",
      (s) => s.state.chats[0]?.status === "idle" && s.state.chats[0]?.inputTokens === calls * 10,
    );
  await idleAfter(1);
  // One small exchange: there is nothing before the latest message to summarise.
  expect(await client.request({ type: "chat_compact", chatId })).toMatchObject({
    ok: false,
    error: expect.stringContaining("not enough conversation"),
  });

  await client.request({ type: "chat_send", chatId, text: "two" });
  await idleAfter(2);
  expect(await client.request({ type: "chat_compact", chatId })).toMatchObject({ ok: true });
  const compacted = await client.next("chat_message", (m) => m.message.event?.kind === "compacted");
  expect(compacted.message.event).toMatchObject({ messages: 2, requested: true });
  // The summary names nothing the checks question, so it stands without a second call.
  await idleAfter(3);
  await client.request({ type: "chat_send", chatId, text: "three" });
  // The model read the summary joined to "two", its answer, and "three".
  expect(
    (await client.next("chat_message", (m) => m.message.text.startsWith("echo: three"))).message.text,
  ).toBe("echo: three (3)");
  await idleAfter(4);

  expect(await client.request({ type: "chat_clear", chatId })).toMatchObject({ ok: true });
  const cleared = await client.next("chat_message", (m) => m.message.event?.kind === "compacted");
  expect(cleared.message.event).toMatchObject({ cleared: true, messages: 4 });
  await client.request({ type: "chat_send", chatId, text: "four" });
  expect(
    (await client.next("chat_message", (m) => m.message.text.startsWith("echo: four"))).message.text,
  ).toBe("echo: four (1)");
  await idleAfter(5);

  // The user's plan becomes the agent's: the chat shows it as a todo event.
  expect(
    await client.request({
      type: "chat_plan_set",
      chatId,
      items: [{ text: "Check the board", status: "in_progress" }],
    }),
  ).toMatchObject({ ok: true });
  const plan = await client.next("chat_message", (m) => m.message.event?.kind === "todo");
  expect(plan.message.event).toMatchObject({ items: [{ text: "Check the board", status: "in_progress" }] });

  client.send({ type: "chat_open", chatId, id: "h" });
  const history = await client.next("chat_history");
  expect(history.messages.filter((m) => m.role === "user").map((m) => m.text)).toEqual([
    "one",
    "two",
    "three",
    "four",
  ]);
  client.close();
});

test("the field operations team is set up off, and a card handed to its lead wakes it in its own chat", async () => {
  const client = await connect();
  client.send(hello);
  const created = await client.request({ type: "bot_team_create", team: "field_ops", model: "fake/echo-1" });
  expect(created.ok).toBe(true);
  const leadId = created.createdId as string;
  const listed = await client.next("state", (s) => s.state.bots.length === 5);
  expect(listed.state.bots.map((b) => `${b.handle}:${b.state}`)).toEqual([
    "lead:off",
    "tech:off",
    "infra:off",
    "engineer:off",
    "fieldops:off",
  ]);
  const leadChat = listed.state.bots[0]?.chatId as string;
  expect(listed.state.agentGraph.nodes.filter((n) => n.kind === "bot")).toHaveLength(5);
  expect(listed.state.agentGraph.edges.filter((e) => e.kind === "team")).toHaveLength(4);

  expect(await client.request({ type: "bot_set", botId: leadId, enabled: true })).toMatchObject({ ok: true });
  const taskId = crypto.randomUUID();
  await client.request({
    type: "task_set",
    task: {
      id: taskId,
      title: "Look at the north site",
      description: "",
      engine: "vidar",
      model: "fake/echo-1",
      status: "todo",
      priority: "normal",
      labels: [],
      botId: leadId,
    },
  });
  const woke = await client.next(
    "chat_message",
    (m) => m.chatId === leadChat && m.message.role === "event" && m.message.event?.kind === "wake",
  );
  expect(woke.message.event).toMatchObject({ kind: "wake", trigger: "card" });
  const answer = await client.next(
    "chat_message",
    (m) => m.chatId === leadChat && m.message.role === "assistant",
  );
  expect(answer.message.text).toContain("Look at the north site");
  // The lead works in its own chat, not as a run of the card.
  const board = await client.next("state", (s) => s.state.tasks.some((t) => t.task.id === taskId));
  expect(board.state.tasks.find((t) => t.task.id === taskId)?.runs).toEqual([]);
  // Only the owner sets up bots.
  expect(await client.request({ type: "bot_remove", botId: "nope" })).toMatchObject({ ok: false });
  client.close();
});

test("the field: a site, a maintenance window, and an incident handed to a bot that wakes it", async () => {
  const client = await connect();
  client.send(hello);
  const siteId = (
    await client.request({
      type: "site_save",
      site: { name: "North plant", customer: "ACME", address: "", contact: "", notes: "" },
    })
  ).createdId as string;
  expect(
    await client.request({
      type: "maintenance_start",
      target: { kind: "site", id: siteId },
      hours: 1,
      reason: "filter change",
    }),
  ).toMatchObject({ ok: true });
  const leadId = (await client.request({ type: "bot_team_create", team: "field_ops", model: "fake/echo-1" }))
    .createdId as string;
  await client.request({ type: "bot_set", botId: leadId, enabled: true });
  const opened = await client.request({
    type: "incident_open",
    title: "Customer says the AC is warm",
    severity: "warning",
    siteId,
    botId: leadId,
  });
  expect(opened.ok).toBe(true);
  const state = await client.next("state", (s) => s.state.field.incidents.length === 1);
  expect(state.state.field).toMatchObject({
    sites: [{ id: siteId, name: "North plant" }],
    maintenance: [{ title: "North plant", reason: "filter change", by: "you" }],
    incidents: [{ title: "Customer says the AC is warm", botId: leadId, status: "open" }],
  });
  expect(
    state.state.inbox.some((item) => item.kind === "incident" && item.incidentId === opened.createdId),
  ).toBe(true);
  const leadChat = state.state.bots.find((b) => b.id === leadId)?.chatId;
  const woke = await client.next(
    "chat_message",
    (m) => m.chatId === leadChat && m.message.role === "event" && m.message.event?.kind === "wake",
  );
  expect(woke.message.event).toMatchObject({ kind: "wake", trigger: "finding" });
  client.close();
});

test("reports and reach: a report made on request reaches the inbox, and the settings start off", async () => {
  const client = await connect();
  client.send(hello);
  const first = await client.next("state");
  expect(first.state.reach.settings).toMatchObject({
    morningReport: false,
    quietHours: false,
    escalate: false,
  });
  const reportId = (await client.request({ type: "report_make", kind: "morning" })).createdId as string;
  const state = await client.next("state", (s) => s.state.reach.reports.some((r) => r.id === reportId));
  // No lead bot on: the service's own words go out at once.
  expect(state.state.reach.reports[0]).toMatchObject({ id: reportId, kind: "morning", by: "vidar" });
  expect(state.state.reach.reports[0]?.deliveredAt).toBeDefined();
  expect(state.state.inbox.some((i) => i.kind === "report" && i.reportId === reportId)).toBe(true);
  expect(await client.request({ type: "reach_settings_set", settings: { quietHours: true } })).toMatchObject({
    ok: true,
  });
  expect(await client.request({ type: "incident_ack", incidentId: "nope" })).toMatchObject({ ok: false });
  client.close();
});

test("field operations: a work order on the board, stock below its minimum, a customer notice approved", async () => {
  const client = await connect();
  client.send(hello);
  const workOrderId = (
    await client.request({
      type: "work_order_save",
      order: { kind: "visit", title: "Swap the box", symptom: "Offline", steps: "1. Swap it", parts: [] },
    })
  ).createdId as string;
  expect(
    await client.request({
      type: "stock_save",
      item: { name: "Spare box", kind: "box", quantity: 0, minimum: 1, location: "", notes: "" },
    }),
  ).toMatchObject({ ok: true });
  const state = await client.next("state", (s) => s.state.field.ops.stock.length === 1);
  const order = state.state.field.ops.workOrders.find((o) => o.id === workOrderId);
  expect(order).toMatchObject({ title: "Swap the box", status: "open" });
  expect(
    state.state.tasks.some((t) => t.task.id === order?.taskId && t.task.title === "Work order: Swap the box"),
  ).toBe(true);
  expect(state.state.field.incidents.some((i) => i.rule === "stock_low" && i.status === "open")).toBe(true);
  expect(
    await client.request({ type: "work_order_report", workOrderId, status: "done", result: "Swapped it." }),
  ).toMatchObject({ ok: true });
  // A notice the owner did not see is not marked sent.
  expect(await client.request({ type: "notice_decide", noticeId: "nope", status: "approved" })).toMatchObject(
    {
      ok: false,
    },
  );
  const done = await client.next(
    "state",
    (s) => s.state.field.ops.workOrders.find((o) => o.id === workOrderId)?.status === "done",
  );
  expect(done.state.field.ops.workOrders.find((o) => o.id === workOrderId)?.result).toBe("Swapped it.");
  client.close();
});

test("a chat notes when a limit moved its answer to another account or model", async () => {
  const reason = 'All "Fake" accounts hit their limits; switched to fake/fallback-1.';
  const ownDb = openDatabase(":memory:");
  const own = startTestService(ownDb, dir, { calls: [], script: [], fallbacks: [reason] }).service;
  try {
    const client = await connectTo(own.port);
    client.send(hello);
    expect(await client.request({ type: "chat_create", model: "fake/echo-1", text: "hi" })).toMatchObject({
      ok: true,
    });
    expect((await client.next("chat_message", (m) => m.message.role === "note")).message.text).toBe(reason);
    await client.next("chat_message", (m) => m.message.role === "assistant");
    client.close();
  } finally {
    await own.stop();
    ownDb.close();
  }
});

test("a chat's agent moves itself to another folder with cd, and the chat keeps that folder", async () => {
  const start = join(dir, "cd-start");
  const target = join(dir, "cd-target");
  mkdirSync(start);
  mkdirSync(target);
  writeFileSync(join(target, "far.txt"), "far away\n");
  script.push(
    scriptedAnswer(toolCallBlock("cd", { path: target }, { id: "c1" })),
    scriptedAnswer(toolCallBlock("read", { path: "far.txt" }, { id: "r1" })),
    scriptedAnswer("It says far away."),
  );
  const client = await connect();
  client.send(hello);
  const { createdId } = await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    cwd: start,
    text: "Read far.txt in the other folder",
  });
  const moved = await client.next(
    "state",
    (s) => s.state.chats.find((chat) => chat.id === createdId)?.status === "idle",
  );
  expect(moved.state.chats.find((chat) => chat.id === createdId)?.cwd).toBe(realpathSync.native(target));
  client.send({ type: "chat_open", chatId: createdId, id: "h" });
  const history = await client.next("chat_history");
  const result = history.messages.find(
    (m) => m.role === "event" && m.event?.kind === "tool_result" && m.event.callId === "r1",
  );
  expect(result?.event).toMatchObject({ ok: true });
  client.close();
});

test("a chat's agent reads freely, writes after approval, undoes the turn, and replays its tool calls after a restart", async () => {
  const folder = join(dir, "work");
  mkdirSync(folder);
  writeFileSync(join(folder, "note.txt"), "alpha\n");
  script.push(
    scriptedAnswer([textBlock("Reading it."), toolCallBlock("read", { path: "note.txt" }, { id: "r1" })]),
    scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "alpha\n" }, { id: "w1" })),
    scriptedAnswer("Wrote out.txt."),
  );
  const client = await connect();
  client.send(hello);
  const created = await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    cwd: folder,
    text: "Copy note.txt to out.txt",
  });
  const chatId = created.createdId;

  // The read needed nobody; the write waits for the user, shown in the chat list too.
  const waiting = (await client.next("state", (s) => s.state.chats[0]?.status === "waiting")).state.chats[0];
  expect(waiting).toMatchObject({
    id: chatId,
    cwd: realpathSync.native(folder),
    pendingApprovals: [{ approvalId: "w1", tool: "write" }],
  });
  expect(existsSync(join(folder, "out.txt"))).toBe(false);
  expect(await client.request({ type: "chat_answer", chatId, approvalId: "w1", allow: true })).toMatchObject({
    ok: true,
  });
  const idle = await client.next("state", (s) => s.state.chats[0]?.status === "idle");
  expect(readFileSync(join(folder, "out.txt"), "utf8")).toBe("alpha\n");
  const [checkpointId] = idle.state.chats[0]?.undoable ?? [];
  expect(checkpointId).toBeDefined();

  // Clients get the agent's work as events; what only the model needs stays in the service.
  client.send({ type: "chat_open", chatId, id: "h" });
  const history = await client.next("chat_history");
  expect(history.messages.map((m) => (m.role === "event" ? m.event?.kind : m.role))).toEqual([
    "user",
    "assistant",
    "tool_call",
    "tool_result",
    "assistant",
    "tool_call",
    "approval",
    "approval_resolved",
    "tool_result",
    "assistant",
    "checkpoint",
  ]);
  expect(history.messages.every((m) => !("payload" in m))).toBe(true);

  // Undo puts the folder back, and the next message tells the model so.
  expect(await client.request({ type: "chat_undo", chatId, checkpointId })).toMatchObject({ ok: true });
  expect(existsSync(join(folder, "out.txt"))).toBe(false);
  await client.request({ type: "chat_send", chatId, text: "Again?" });
  await client.next(
    "chat_message",
    (m) => m.message.role === "assistant" && m.message.text.startsWith("echo"),
  );
  const told = calls.at(-1)?.context.messages.at(-1)?.content;
  expect(told).toContain("undid");
  expect(told).toContain("Again?");
  client.close();

  // After a restart the agent continues from the stored conversation, tool calls and results included.
  await service.stop();
  service = serve();
  const later = await connect();
  later.send(hello);
  expect((await later.next("state")).state.chats[0]).toMatchObject({ status: "idle", undoable: [] });
  await later.request({ type: "chat_send", chatId, text: "Thanks" });
  await later.next("chat_message", (m) => m.message.role === "assistant");
  const replayed = calls.at(-1)?.context.messages ?? [];
  expect(replayed.map((m) => m.role)).toEqual([
    "user",
    "assistant",
    "toolResult",
    "assistant",
    "toolResult",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(replayed[2]).toMatchObject({ toolCallId: "r1", isError: false });
  expect(replayed[6]?.content).toContain("undid");
  expect(replayed[0]?.content).toContain(`Working directory: ${realpathSync.native(folder)}`);
  later.close();
});

test("a chat's checkpoint is still undoable after a restart, and the shell's changes are in it", async () => {
  const folder = join(dir, "kept");
  mkdirSync(folder);
  writeFileSync(join(folder, "note.txt"), "alpha\n");
  const shell =
    process.platform === "win32" ? "Set-Content -Path made.txt -Value made" : "echo made > made.txt";
  script.push(
    scriptedAnswer(toolCallBlock("write", { path: "out.txt", content: "alpha\n" }, { id: "w1" })),
    scriptedAnswer("Wrote out.txt."),
    scriptedAnswer(toolCallBlock("shell", { command: shell }, { id: "s1" })),
    scriptedAnswer("Made it."),
  );
  // This test's service writes checkpoints to disk; the others keep them in memory.
  const withSnapshots = () => startTestService(db, dir, { calls, script }, { snapshots: true }).service;
  await service.stop();
  service = withSnapshots();
  const client = await connect();
  client.send(hello);
  const created = await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    cwd: folder,
    text: "Copy note.txt to out.txt",
    controls: { approvals: "yolo" },
  });
  const chatId = created.createdId as string;
  const first = await client.next(
    "state",
    (s) => (s.state.chats.find((c) => c.id === chatId)?.undoable.length ?? 0) > 0,
  );
  const [written] = first.state.chats.find((c) => c.id === chatId)?.undoable ?? [];
  // The folder's first picture is taken in the background; the next turn's checkpoint sees the shell.
  const repos = join(dir, "data", "snapshots", "repos");
  const pictured = () =>
    existsSync(repos) && readdirSync(repos).some((repo) => existsSync(join(repos, repo, "index")));
  for (let tries = 0; !pictured(); tries++) {
    if (tries > 400) throw new Error("the folder was never pictured");
    await Bun.sleep(25);
  }
  await Bun.sleep(100);
  await client.request({ type: "chat_send", chatId, text: "Make made.txt", controls: { approvals: "yolo" } });
  const second = await client.next(
    "state",
    (s) => (s.state.chats.find((c) => c.id === chatId)?.undoable.length ?? 0) > 1,
  );
  const [, made] = second.state.chats.find((c) => c.id === chatId)?.undoable ?? [];
  expect(existsSync(join(folder, "made.txt"))).toBe(true);
  client.close();

  await service.stop();
  service = withSnapshots();
  const later = await connect();
  later.send(hello);
  // No agent runs for the chat yet; its checkpoints come from disk.
  expect((await later.next("state")).state.chats.find((c) => c.id === chatId)?.undoable).toEqual([
    written as string,
    made as string,
  ]);
  expect(await later.request({ type: "chat_undo", chatId, checkpointId: written as string })).toMatchObject({
    ok: true,
  });
  expect(existsSync(join(folder, "made.txt"))).toBe(false);
  expect(existsSync(join(folder, "out.txt"))).toBe(false);
  expect(readFileSync(join(folder, "note.txt"), "utf8")).toBe("alpha\n");
  later.close();
}, 30_000);

test("a chat forks at an answer or before a message of yours, and the fork's agent goes on from there", async () => {
  script.push(
    scriptedAnswer("First answer."),
    scriptedAnswer("Second answer."),
    scriptedAnswer("Fork answer."),
  );
  const client = await connect();
  client.send(hello);
  const created = await client.request({ type: "chat_create", model: "fake/echo-1", text: "First question" });
  const chatId = created.createdId as string;
  await client.next("chat_message", (m) => m.message.text === "First answer.");
  await client.request({ type: "chat_send", chatId, text: "Second question" });
  await client.next("chat_message", (m) => m.message.text === "Second answer.");
  client.send({ type: "chat_open", chatId, id: "h" });
  const history = (await client.next("chat_history")).messages;
  const firstAnswer = history.find((m) => m.text === "First answer.")?.seq as number;
  const second = history.find((m) => m.text === "Second question")?.seq as number;

  // At your own message: everything before it; the client puts the message itself in the new box.
  const before = await client.request({ type: "chat_fork", chatId, seq: second });
  expect(before).toMatchObject({ ok: true });
  const beforeId = before.createdId as string;
  client.send({ type: "chat_open", chatId: beforeId, id: "h2" });
  const copied = (await client.next("chat_history", (h) => h.chatId === beforeId)).messages;
  expect(copied.filter((m) => m.role !== "event").map((m) => m.text)).toEqual([
    "First question",
    "First answer.",
  ]);

  // At an answer: up to and including it; the fork's agent hears the conversation up to there.
  const atAnswer = await client.request({ type: "chat_fork", chatId, seq: firstAnswer });
  const forkId = atAnswer.createdId as string;
  const state = await client.next("state", (s) => s.state.chats.some((c) => c.id === forkId));
  expect(state.state.chats.find((c) => c.id === forkId)).toMatchObject({
    forkedFrom: { chatId, seq: firstAnswer },
    title: expect.stringContaining("(fork)"),
  });
  await client.request({ type: "chat_send", chatId: forkId, text: "Another way" });
  await client.next("chat_message", (m) => m.chatId === forkId && m.message.text === "Fork answer.");
  const seen =
    calls.at(-1)?.context.messages.map((m) => (typeof m.content === "string" ? m.content : "")) ?? [];
  expect(seen.join("\n")).toContain("First question");
  expect(seen.join("\n")).not.toContain("Second question");

  // The chat forked from is untouched, and only a message can be a fork's point.
  client.send({ type: "chat_open", chatId, id: "h3" });
  expect((await client.next("chat_history", (h) => h.chatId === chatId)).messages).toHaveLength(
    history.length,
  );
  expect(await client.request({ type: "chat_fork", chatId, seq: 9_999 })).toMatchObject({ ok: false });
  client.close();
});

test("the tab and pane layout is shared with every window, kept across restarts, and refused when malformed", async () => {
  const first = await connect();
  first.send(hello);
  const second = await connect();
  second.send(hello);
  expect((await first.next("state")).state.layout).toBeUndefined();

  const layout: Layout = {
    tabs: [
      {
        id: "t1",
        focus: "p2",
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.4,
          a: { kind: "pane", id: "p1", view: { page: "new" } },
          b: { kind: "pane", id: "p2", view: { page: "board" } },
        },
      },
    ],
  };
  expect(await first.request({ type: "layout_set", layout })).toMatchObject({ ok: true });
  expect((await second.next("state", (s) => s.state.layout !== undefined)).state.layout).toEqual(layout);

  // A ratio outside 0.1–0.9 is rejected before it reaches the database.
  const broken: unknown = JSON.parse(JSON.stringify(layout).replace('"ratio":0.4', '"ratio":2'));
  first.send({ type: "layout_set", id: "bad", layout: broken });
  expect(await first.next("ack", (a) => a.id === "bad")).toMatchObject({ ok: false });
  first.close();
  second.close();

  // The next service on the same database serves it to new windows.
  await service.stop();
  service = serve();
  const later = await connect();
  later.send(hello);
  expect((await later.next("state")).state.layout).toEqual(layout);
  later.close();
});

test("the reader gets a document's text at its canonical path and its images as data URLs, and nothing else", async () => {
  const client = await connect();
  client.send(hello);
  const docs = join(dir, "Docs");
  mkdirSync(docs);
  writeFileSync(join(docs, "guide.md"), "\uFEFF# Guide\n\n![logo](logo.png)\n");
  writeFileSync(join(docs, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(docs, "notes.txt"), "not an image");

  // Another spelling of the path (dot segments, a short name for the temp folder) still names one document.
  const ack = await client.request({ type: "doc_read", path: `${docs}/./../Docs/guide.md` });
  expect(ack).toMatchObject({
    ok: true,
    doc: { path: realpathSync.native(join(docs, "guide.md")), text: "# Guide\n\n![logo](logo.png)\n" },
  });
  expect(Date.parse(ack.doc?.mtime ?? "")).toBeGreaterThan(0);

  expect(await client.request({ type: "doc_asset", path: join(docs, "logo.png") })).toMatchObject({
    ok: true,
    dataUrl: "data:image/png;base64,iVBORw==",
  });
  expect(await client.request({ type: "doc_asset", path: join(docs, "notes.txt") })).toMatchObject({
    ok: false,
    error: "Only png, jpg, gif, svg and webp images can be shown.",
  });
  expect(await client.request({ type: "doc_read", path: docs })).toMatchObject({
    ok: false,
    error: `${docs} is not a file.`,
  });
  expect(await client.request({ type: "doc_read", path: join(docs, "missing.md") })).toMatchObject({
    ok: false,
    error: `No file at ${join(docs, "missing.md")}.`,
  });
  client.close();
});

test("chat calls are counted in the ledger, and full budgets block or fall back", async () => {
  const client = await connect();
  client.send(hello);
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", text: "one" }))
    .createdId as string;
  await client.next("state", (s) => s.state.spendToday.billedUsd > 0);

  client.send({ type: "ledger_query", id: "q", from: hourAgo });
  const { report } = await client.next("ledger_report");
  expect(report.rows).toEqual([
    expect.objectContaining({
      source: "chat",
      provider: "fake",
      model: "echo-1",
      sessionId: chatId,
      calls: 1,
      inputTokens: 10,
      billedUsd: 0.01,
    }),
  ]);
  expect(Date.parse(report.rows[0]?.hour ?? "")).toBeGreaterThanOrEqual(Date.parse(report.from));
  expect(report.sessions).toEqual([{ id: chatId, kind: "chat", title: "one" }]);
  // Calls before the asked hour are left out.
  client.send({ type: "ledger_query", id: "q2", from: new Date(Date.now() + 3_600_000).toISOString() });
  expect((await client.next("ledger_report")).report.rows).toEqual([]);

  // A budget of one cent for the provider is used up: the next call is refused before any account is tried.
  const budget = { id: "b1", scope: { kind: "provider", provider: "fake" }, dailyUsd: 0.01, action: "block" };
  expect(await client.request({ type: "budget_set", budget })).toMatchObject({ ok: true });
  expect((await client.next("state", (s) => s.state.budgets.length === 1)).state.budgets[0]).toMatchObject({
    spentUsd: 0.01,
    state: "reached",
  });
  await client.request({ type: "chat_send", chatId, text: "two" });
  expect((await client.next("chat_message", (m) => m.message.role === "error")).message.text).toContain(
    "daily budget for fake is used up",
  );

  // As a fallback budget the call goes to the other model instead.
  await client.request({
    type: "budget_set",
    budget: { ...budget, action: "fallback", fallbackModel: "other/echo-2" },
  });
  await client.request({ type: "chat_send", chatId, text: "three" });
  await client.next(
    "chat_message",
    (m) => m.message.role === "assistant" && m.message.text.startsWith("echo: three"),
  );
  expect(calls.at(-1)?.model).toBe("other/echo-2");

  expect(await client.request({ type: "budget_remove", budgetId: "b1" })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.budgets.length === 0);
  client.close();
});

test("Claude Code and omp logs are read into the ledger once, however often they are read", async () => {
  const claude = join(dir, "claude", "C--work");
  const omp = join(dir, "omp", "--C--work--");
  mkdirSync(claude, { recursive: true });
  mkdirSync(omp, { recursive: true });
  const at = new Date().toISOString();
  const claudeCall = JSON.stringify({
    type: "assistant",
    timestamp: at,
    cwd: "C:\\work",
    requestId: "r1",
    message: { id: "m1", model: "claude-x", usage: { input_tokens: 100, output_tokens: 20 } },
  });
  writeFileSync(join(claude, "s.jsonl"), `${claudeCall}\n${claudeCall}\n`);
  writeFileSync(
    join(omp, "s.jsonl"),
    `${JSON.stringify({ type: "session", id: "s9", cwd: "C:\\work" })}\n${JSON.stringify({
      type: "message",
      id: "e1",
      timestamp: at,
      message: {
        role: "assistant",
        provider: "openai",
        model: "gpt-x",
        usage: { input: 7, output: 3, cost: { total: 0.25 } },
      },
    })}\n`,
  );
  await ledger.importLogs();
  await ledger.importLogs();

  const client = await connect();
  client.send(hello);
  client.send({ type: "ledger_query", id: "q", from: new Date(Date.now() - 3_600_000).toISOString() });
  const { report } = await client.next("ledger_report");
  expect(
    report.rows.map((r) => [
      r.source,
      r.model,
      r.cwd,
      r.calls,
      r.inputTokens,
      r.estimatedUsd,
      r.unpricedCalls,
    ]),
  ).toEqual([
    ["omp", "gpt-x", "C:\\work", 1, 7, 0.25, 0],
    ["claude-code", "claude-x", "C:\\work", 1, 100, 0, 1],
  ]);
  expect(report.importedAt).toBeDefined();
  client.close();
});

test("a chat message sent while the agent waits steers the turn and is stored where the agent read it", async () => {
  const folder = join(dir, "work");
  mkdirSync(folder);
  script.push(
    scriptedAnswer([
      toolCallBlock("write", { path: "one.txt", content: "one\n" }, { id: "w1" }),
      toolCallBlock("write", { path: "two.txt", content: "two\n" }, { id: "w2" }),
    ]),
    scriptedAnswer("Stopping after one."),
  );
  const client = await connect();
  client.send(hello);
  const chatId = (
    await client.request({ type: "chat_create", model: "fake/echo-1", cwd: folder, text: "Write both" })
  ).createdId;
  await client.next("state", (s) => s.state.chats[0]?.status === "waiting");

  expect(await client.request({ type: "chat_send", chatId: chatId ?? "", text: "Only one." })).toMatchObject({
    ok: true,
  });
  const queued = await client.next("state", (s) => (s.state.chats[0]?.queued.length ?? 0) > 0);
  expect(queued.state.chats[0]?.queued).toEqual([
    { id: expect.any(String), text: "Only one.", mode: "steer" },
  ]);
  await client.request({ type: "chat_answer", chatId: chatId ?? "", approvalId: "w1", allow: true });
  const idle = await client.next("state", (s) => s.state.chats[0]?.status === "idle");
  expect(idle.state.chats[0]?.queued).toEqual([]);

  expect(existsSync(join(folder, "one.txt"))).toBe(true);
  expect(existsSync(join(folder, "two.txt"))).toBe(false);
  expect(calls[1]?.context.messages.at(-1)).toMatchObject({ role: "user", content: "Only one." });
  client.send({ type: "chat_open", chatId: chatId ?? "", id: "h" });
  const history = await client.next("chat_history");
  expect(history.messages.map((m) => (m.role === "event" ? m.event?.kind : m.role))).toEqual([
    "user",
    "assistant",
    "tool_call",
    "approval",
    "approval_resolved",
    "tool_result",
    "tool_call",
    "tool_result",
    "user",
    "assistant",
    "checkpoint",
  ]);
  client.close();
});

test("an artifact the agent makes is listed, and its page previews in an isolated document", async () => {
  script.push(
    scriptedAnswer([
      textBlock("Here it is."),
      toolCallBlock(
        "artifact",
        { id: "hello-page", title: "Hello page", type: "html", content: "<h1>Hello</h1><script>1</script>" },
        { id: "a1" },
      ),
    ]),
    scriptedAnswer("Shown on the right."),
  );
  const client = await connect();
  client.send(hello);
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", text: "Make a page" }))
    .createdId;
  const event = await client.next("chat_message", (m) => m.message.event?.kind === "artifact");
  expect(event.message.event).toMatchObject({ kind: "artifact", artifactId: "hello-page", type: "html" });
  await client.next("chat_message", (m) => m.message.text === "Shown on the right.");

  const listed = await client.request({ type: "artifact_list" });
  expect(listed.artifacts).toEqual([
    expect.objectContaining({
      artifactId: "hello-page",
      title: "Hello page",
      versions: 1,
      conversation: { kind: "chat", id: chatId, title: "Make a page" },
    }),
  ]);

  const preview = await client.request({ type: "artifact_preview", html: "<h1>Hello</h1>" });
  const page = await fetch(`http://127.0.0.1:${service.port}/artifacts/${preview.createdId}`);
  expect(page.status).toBe(200);
  expect(await page.text()).toBe("<h1>Hello</h1>");
  const policy = page.headers.get("content-security-policy") ?? "";
  // Scripts run in an opaque origin that reaches nothing: no Vidar, no network but the script CDNs.
  expect(policy).toContain("sandbox allow-scripts");
  expect(policy).not.toContain("allow-same-origin");
  expect(policy).toContain("connect-src 'none'");
  expect(policy).toContain("frame-ancestors tauri://localhost");
  expect((await fetch(`http://127.0.0.1:${service.port}/artifacts/${"0".repeat(32)}`)).status).toBe(404);
  client.close();
});

test("a Claude export becomes the caller's chats: marked, searchable, recalled and continued", async () => {
  script.push(scriptedAnswer("60 seconds it is."));
  const client = await connect();
  client.send(hello);
  const zip = storedZip({ "conversations.json": JSON.stringify([SAMPLE_CONVERSATION]) });
  const uploadId = crypto.randomUUID();
  const data = Buffer.from(zip).toString("base64");
  expect((await client.request({ type: "import_upload", uploadId, offset: 0, data })).ok).toBe(true);
  const counted = await client.request({
    type: "claude_import",
    uploadId,
    dryRun: true,
    model: "fake/echo-1",
  });
  expect(counted.claudeImport).toMatchObject({ conversations: 1, added: 1, messages: 4 });
  const done = await client.request({ type: "claude_import", uploadId, dryRun: false, model: "fake/echo-1" });
  expect(done.claudeImport?.added).toBe(1);

  const state = await client.next("state", (m) => m.state.chats.length === 1);
  const chat = state.state.chats[0];
  expect(chat).toMatchObject({
    title: "ESP32 MQTT reconnect",
    forward: false,
    imported: { source: "claude" },
  });
  const chatId = chat?.id ?? "";
  client.send({ type: "chat_open", id: "o1", chatId });
  const history = await client.next("chat_history");
  expect(history.chat?.imported?.source).toBe("claude");
  expect(history.messages.filter((m) => m.role === "assistant")).toHaveLength(2);

  const search = await client.request({ type: "chat_search", query: "keepalive" });
  expect(search.chatHits?.map((hit) => hit.chatId)).toEqual([chatId, chatId]);

  // Continued in Vidar, with what was said in Claude recalled.
  await client.request({ type: "chat_send", chatId, text: "/recall keepalive" });
  await client.next("chat_message", (m) => m.message.text === "60 seconds it is.");
  const sent = calls.at(-1)?.context.messages ?? [];
  expect(JSON.stringify(sent.at(-1))).toContain("Imported chat: ESP32 MQTT reconnect");
  // Claude's earlier turns reached the model as plain history.
  expect(JSON.stringify(sent)).toContain("The keepalive is too long.");
  client.close();
});

test("Claude Code's memory files on this computer become the owner's cards; its sessions are found, not listed", async () => {
  const folder = join(dir, ".claude", "projects", "project");
  mkdirSync(join(folder, "memory"), { recursive: true });
  const entry = (uuid: string, parentUuid: string | null, role: "user" | "assistant", text: string) =>
    JSON.stringify({
      type: role,
      uuid,
      parentUuid,
      cwd: dir,
      timestamp: "2026-11-20T10:00:00Z",
      message: { role, content: role === "user" ? text : [{ type: "text", text }] },
    });
  writeFileSync(
    join(folder, "s1.jsonl"),
    [
      entry("u1", null, "user", "Why does the relay click?"),
      entry("a1", "u1", "assistant", "GPIO4 floats."),
    ].join("\n"),
  );
  writeFileSync(
    join(folder, "memory", "relay.md"),
    "---\ndescription: Relay pin\n---\n\nThe relay is on GPIO4.\n",
  );
  const before = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    const client = await connect();
    client.send(hello);
    const counted = await client.request({ type: "claude_code_import", dryRun: true, model: "fake/echo-1" });
    expect(counted.claudeCodeImport).toMatchObject({ conversations: 1, added: 1, messages: 2, memories: 1 });
    const done = await client.request({
      type: "claude_code_import",
      dryRun: false,
      model: "fake/echo-1",
      memories: true,
    });
    expect(done.claudeCodeImport?.added).toBe(1);
    const state = await client.next("state", (m) => m.state.memories.length === 1);
    expect(state.state.chats).toEqual([]);
    expect(state.state.memories[0]).toMatchObject({ text: "The relay is on GPIO4.", source: "claude-code" });
    // The session's text stays searchable, and its chat opens from a hit.
    const search = await client.request({ type: "chat_search", query: "relay click" });
    const chatId = search.chatHits?.[0]?.chatId ?? "";
    client.send({ type: "chat_open", id: "o1", chatId });
    const history = await client.next("chat_history");
    expect(history.chat).toMatchObject({
      title: "Why does the relay click?",
      imported: { source: "claude-code" },
      forward: false,
    });
    client.close();
  } finally {
    if (before !== undefined) process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test("notes are the caller's own, saved by revision, pinned and deleted", async () => {
  const client = await connect();
  client.send(hello);
  const created = await client.request({ type: "note_save", revision: 0, title: " ", text: "first" });
  const note = created.note;
  if (!note) throw new Error("no note");
  expect(note).toMatchObject({ title: "Untitled", text: "first", revision: 1 });
  const saved = await client.request({
    type: "note_save",
    noteId: note.id,
    revision: 1,
    title: "Plan",
    text: "second",
  });
  expect(saved.note).toMatchObject({ revision: 2, title: "Plan" });
  expect((await client.request({ type: "note_search", query: "SECOND" })).noteHits).toEqual([
    { noteId: note.id, snippet: "second", mark: [0, 6] },
  ]);
  // A save from an older revision is refused with the newer note, never written over it.
  const stale = await client.request({
    type: "note_save",
    noteId: note.id,
    revision: 1,
    title: "x",
    text: "y",
  });
  expect(stale).toMatchObject({ ok: true, noteConflict: true, note: { revision: 2, text: "second" } });
  expect(await client.request({ type: "note_pin", noteId: note.id, pinned: true })).toMatchObject({
    ok: true,
  });
  expect((await client.request({ type: "note_list" })).notes).toEqual([
    expect.objectContaining({ id: note.id, pinned: true, excerpt: "second" }),
  ]);
  expect(await client.request({ type: "note_delete", noteId: note.id })).toMatchObject({ ok: true });
  expect(await client.request({ type: "note_read", noteId: note.id })).toMatchObject({ ok: false });
  client.close();
});

test("the agent draws in the CAD pane of the window that holds the design, and each change is a revision", async () => {
  // SolidCraft counts as downloaded: the pane is played by this test's client.
  const web = join(dir, "data", "solidcraft", `web-${SOLIDCRAFT_VERSION}`);
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, ".vidar-verified"), SOLIDCRAFT_VERSION);
  await service.stop();
  service = serve();
  script.push(
    scriptedAnswer(toolCallBlock("cad_design", { action: "new", name: "Sensor box" }, { id: "n1" })),
    scriptedAnswer(
      toolCallBlock(
        "cad_execute",
        { command: "solid.box", params: { length: 60, width: 40, height: 20 }, step: "Body" },
        { id: "x1" },
      ),
    ),
    scriptedAnswer("Drawn."),
  );
  const client = await connect();
  client.send(hello);
  const pane: { calls: unknown[]; text: string } = { calls: [], text: "" };
  // The window: it opens the pane when the agent says so, attaches the design and answers each call.
  client.onMessage((message) => void answer(message));
  const answer = async (message: ServiceMessage) => {
    if (message.type === "chat_message" && message.message.event?.kind === "design") {
      await client.request({ type: "cad_attach", designId: message.message.event.designId });
    }
    if (message.type !== "cad_call") return;
    pane.calls.push(message.call);
    if (message.call.op === "save") {
      const saved = await client.request({
        type: "design_save",
        designId: message.designId,
        baseRevision: 0,
        text: '{"format":"solidcraft/75","features":[{"id":1}]}',
        source: "agent",
        summary: message.call.summary,
      });
      client.send({
        type: "cad_result",
        id: "r",
        callId: message.callId,
        ok: true,
        result: { saved: true, revision: saved.design?.revision },
      });
    } else
      client.send({ type: "cad_result", id: "r", callId: message.callId, ok: true, result: { feature: 1 } });
  };
  const { createdId } = await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    text: "Draw a box",
    controls: { approvals: "yolo" },
  });
  const done = await client.next(
    "state",
    (s) =>
      s.state.chats.find((chat) => chat.id === createdId)?.status === "idle" && s.state.designs.length > 0,
  );
  const design = done.state.designs[0];
  expect(design).toMatchObject({ name: "Sensor box", chatId: createdId, revision: 1, sharing: "private" });
  expect(pane.calls).toEqual([
    { op: "execute", command: "solid.box", params: { length: 60, width: 40, height: 20 }, summary: "Body" },
    { op: "save", summary: "Body" },
  ]);
  const read = await client.request({ type: "design_read", designId: design?.id ?? "" });
  expect(read.design?.revisions[0]).toMatchObject({ source: "agent", summary: "Body" });
  client.close();
});

test("a fix request sends the design's open comments to its chat, or to a new chat bound to it", async () => {
  const client = await connect();
  client.send(hello);
  const { createdId: designId } = await client.request({ type: "design_create", name: "Lid" });
  expect(
    await client.request({
      type: "design_comment_add",
      designId,
      anchor: { point: [1, 2, 3], body: "Lid", face: 2 },
      text: "Make this wall thicker",
    }),
  ).toMatchObject({ ok: true });
  expect(
    (await client.next("state", (s) => s.state.designs[0]?.openComments === 1)).state.designs[0],
  ).toMatchObject({
    openComments: 1,
  });
  // Made by hand, so no chat yet: one is made with the model asked for and bound to the design.
  const fixed = await client.request({ type: "design_fix", designId, model: "fake/echo-1" });
  expect(fixed).toMatchObject({ ok: true });
  const state = await client.next("state", (s) => s.state.designs[0]?.chatId === fixed.createdId);
  expect(state.state.chats.find((chat) => chat.id === fixed.createdId)?.title).toBe("Design: Lid");
  const first = await client.next(
    "chat_message",
    (m) => m.chatId === fixed.createdId && m.message.role === "user",
  );
  expect(first.message.text).toContain('"Make this wall thicker" (at (1, 2, 3) mm, on body "Lid", face 2)');
  // The next request goes to the same chat.
  const again = await client.request({ type: "design_fix", designId });
  expect(again.createdId).toBe(fixed.createdId);
  const resolved = await client.request({ type: "design_comments_list", designId });
  const commentId = resolved.designComments?.[0]?.id ?? "";
  await client.request({ type: "design_comment_resolve", commentId, resolved: true, note: "Done" });
  expect(await client.request({ type: "design_fix", designId })).toMatchObject({
    ok: false,
    error: "There is no open comment to fix.",
  });
  client.close();
});

test("the agent uses a page in the preview pane of the window that holds it, and resolves UI pins", async () => {
  script.push(
    scriptedAnswer(toolCallBlock("ui_open", { url: "localhost:5173/settings" }, { id: "o1" })),
    scriptedAnswer(toolCallBlock("ui_click", { ref: "e2", label: "Save the form" }, { id: "c1" })),
    scriptedAnswer(toolCallBlock("ui_pins", { action: "list" }, { id: "p1" })),
    scriptedAnswer(
      toolCallBlock(
        "ui_pins",
        { action: "resolve", numbers: [1, 7], note: "Save is primary now" },
        { id: "p2" },
      ),
    ),
    scriptedAnswer("Done."),
  );
  const client = await connect();
  client.send(hello);
  const pane: unknown[] = [];
  // The window: it opens the pane when the agent says so, attaches the conversation and answers each call.
  client.onMessage((message) => void answer(message));
  const answer = async (message: ServiceMessage) => {
    if (message.type === "chat_message" && message.message.event?.kind === "preview") {
      await client.request({ type: "ui_attach", conversation: `chat:${message.chatId}` });
    }
    if (message.type !== "ui_call") return;
    pane.push(message.call);
    const result =
      message.call.op === "snapshot"
        ? {
            url: "http://localhost:5173/settings",
            title: "Settings",
            outline: '# Settings\n[e1] textbox "Name"\n[e2] button "Save"',
          }
        : message.call.op === "open"
          ? { url: "http://localhost:5173/settings", title: "Settings" }
          : { errors: ["TypeError: x is undefined"] };
    client.send({ type: "ui_result", id: "r", callId: message.callId, ok: true, result });
  };
  const { createdId: chatId } = await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    text: "Look at the settings page",
    controls: { approvals: "yolo" },
  });
  const conversation = `chat:${chatId}`;
  // The owner pinned a note before the agent got to it.
  const element = {
    selector: "main > button",
    tag: "button",
    classes: ["btn"],
    text: "Save",
    rect: { x: 1, y: 2, width: 60, height: 30 },
    viewport: { width: 800, height: 600 },
    url: "http://127.0.0.1:5555/settings",
  };
  const added = await client.request({
    type: "ui_pin_add",
    conversation,
    note: "Make Save primary",
    page: "http://localhost:5173/settings",
    element,
  });
  expect(added.ok).toBe(true);
  await client.next(
    "state",
    (s) => s.state.chats.find((chat) => chat.id === chatId)?.status === "idle" && calls.length >= 5,
  );
  expect(pane).toEqual([
    { op: "open", url: "http://localhost:5173/settings", label: "Open http://localhost:5173/settings" },
    { op: "snapshot" },
    { op: "click", ref: "e2", label: "Save the form" },
    { op: "snapshot" },
  ]);
  const seen = JSON.stringify(calls.map((call) => call.context.messages));
  expect(seen).toContain('[e2] button \\"Save\\"');
  expect(seen).toContain("Console errors since the last step");
  expect(seen).toContain('Pin 1 [open]: \\"Make Save primary\\"');
  expect(seen).toContain("Resolved 1. No pin numbered 7 in this conversation.");
  const pins = await client.request({ type: "ui_pin_list", conversation });
  expect(pins.uiPins).toEqual([
    expect.objectContaining({ n: 1, status: "resolved", resolution: "Save is primary now" }),
  ]);
  client.close();
});

test("UI pins are sent to their conversation as one message and cleared when done", async () => {
  const client = await connect();
  client.send(hello);
  const { createdId: chatId } = await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    text: "Hi",
  });
  const conversation = `chat:${chatId}`;
  const element = {
    selector: "#title",
    tag: "h1",
    id: "title",
    classes: [],
    text: "Welcome",
    rect: { x: 0, y: 0, width: 300, height: 40 },
    viewport: { width: 800, height: 600 },
    url: "http://127.0.0.1:5555/",
  };
  expect(
    (
      await client.request({
        type: "ui_pin_add",
        conversation,
        note: "Roomier",
        page: "http://localhost:3000/",
        element,
        tweaks: [
          { property: "padding", from: "8px", to: "16px" },
          { property: "text", from: "Welcome", to: "Hello there" },
        ],
        before: "data:image/jpeg;base64,AAAA",
      })
    ).ok,
  ).toBe(true);
  for (const note of ["Bigger", "Warmer colour"])
    expect(
      (
        await client.request({
          type: "ui_pin_add",
          conversation,
          note,
          page: "http://localhost:3000/",
          element,
        })
      ).ok,
    ).toBe(true);
  const changed = client.next(
    "ui_pins",
    (m) => m.conversation === conversation && m.pins.every((p) => p.status === "sent"),
  );
  expect(await client.request({ type: "ui_pin_send", conversation })).toMatchObject({ ok: true });
  const sentPins = (await changed).pins;
  expect(sentPins.map((p) => p.n)).toEqual([1, 2, 3]);
  expect(sentPins[0]).toMatchObject({ before: "data:image/jpeg;base64,AAAA" });
  expect(sentPins[0]?.tweaks).toHaveLength(2);
  const sent = (
    await client.next(
      "chat_message",
      (m) => m.chatId === chatId && m.message.role === "user" && m.message.text.startsWith("Change"),
    )
  ).message.text;
  expect(sent).toContain("Change the interface at http://localhost:3000/");
  expect(sent).toContain('Pin 3: "Warmer colour"\n   - element: h1#title, selector `#title`');
  expect(sent).toContain(
    '   - wanted (tried in the preview): padding 8px → 16px; text "Welcome" → "Hello there"',
  );
  // Nothing left to send; a pin of a conversation that does not exist is refused.
  expect(await client.request({ type: "ui_pin_send", conversation })).toMatchObject({ ok: false });
  expect(await client.request({ type: "ui_pin_list", conversation: "chat:nope" })).toMatchObject({
    ok: false,
  });
  client.close();
});

test.skipIf(!findBrowser())(
  "a screenshot the window cannot take is taken beside it, and the model sees the picture",
  async () => {
    const site = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response("<!doctype html><title>Home</title><h1 style='color:red'>Home</h1>", {
          headers: { "content-type": "text/html" },
        }),
    });
    try {
      const home = `http://127.0.0.1:${site.port}/`;
      const client = await connect();
      client.send(hello);
      const { createdId: chatId } = await client.request({
        type: "chat_create",
        model: "fake/echo-1",
        text: "Hi",
      });
      await client.next("state", (s) => s.state.chats.find((chat) => chat.id === chatId)?.status === "idle");
      script.push(
        scriptedAnswer(toolCallBlock("ui_screenshot", { maxWidth: 400 }, { id: "s1" })),
        scriptedAnswer("Red heading."),
      );
      // A pane in a browser (not the desktop app) holds the page and cannot picture it.
      client.onMessage((message) => {
        if (message.type !== "ui_call") return;
        client.send({
          type: "ui_result",
          id: "r",
          callId: message.callId,
          ok: true,
          result: { fallback: true, url: home, width: 600, height: 300 },
        });
      });
      await client.request({ type: "ui_attach", conversation: `chat:${chatId}` });
      expect(await client.request({ type: "chat_send", chatId, text: "How does it look?" })).toMatchObject({
        ok: true,
      });
      await client.next("chat_message", (m) => m.chatId === chatId && m.message.text === "Red heading.");
      const sent = JSON.stringify(calls.at(-1)?.context.messages);
      expect(sent).toContain("image/png");
      expect(sent).toContain("separate browser at the same address");
      client.close();
    } finally {
      site.stop(true);
    }
  },
  60_000,
);

test.skipIf(!findBrowser())(
  "with no window open the agent works on the page in a headless browser",
  async () => {
    const site = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response("<!doctype html><title>Shop</title><h1>Shop</h1><button>Buy</button>", {
          headers: { "content-type": "text/html" },
        }),
    });
    try {
      script.push(
        scriptedAnswer(toolCallBlock("ui_open", { url: `http://127.0.0.1:${site.port}/` }, { id: "o1" })),
        scriptedAnswer("Seen."),
      );
      const client = await connect();
      client.send(hello);
      const { createdId: chatId } = await client.request({
        type: "chat_create",
        model: "fake/echo-1",
        text: "Look at the shop",
      });
      // The window goes away; the agent is left to work without one.
      client.close();
      const deadline = Date.now() + 40_000;
      while (calls.length < 2 && Date.now() < deadline) await Bun.sleep(100);
      const seen = JSON.stringify(calls.at(-1)?.context.messages);
      expect(seen).toContain('[e1] button \\"Buy\\"');
      expect(seen).toContain(`Page: http://127.0.0.1:${site.port}/ — Shop`);
      expect(chatId).toBeString();
    } finally {
      site.stop(true);
    }
  },
  60_000,
);

test("a chat's agent works the app in its owner's name: reads unasked, changes after approval, never its own end", async () => {
  const client = await connect();
  client.send(hello);
  const other = await client.request({ type: "chat_create", model: "fake/echo-1", text: "hi" });
  await client.next("state", (s) => s.state.chats.find((c) => c.id === other.createdId)?.status === "idle");

  script.push(
    scriptedAnswer(toolCallBlock("vidar_read", { section: "chats" }, { id: "r1" })),
    scriptedAnswer(
      toolCallBlock(
        "vidar_do",
        { request: { type: "chat_rename", chatId: String(other.createdId), title: "Renamed by Vidar" } },
        { id: "d1" },
      ),
    ),
    scriptedAnswer(
      toolCallBlock("vidar_do", { request: { type: "account_add_key", provider: "x" } }, { id: "n1" }),
    ),
    scriptedAnswer("Done."),
  );
  const { createdId: chatId } = await client.request({
    type: "chat_create",
    model: "fake/echo-1",
    text: "Rename my other chat",
  });

  const waiting = await client.next(
    "state",
    (s) => s.state.chats.find((c) => c.id === chatId)?.status === "waiting",
  );
  expect(waiting.state.chats.find((c) => c.id === chatId)?.pendingApprovals).toMatchObject([
    { approvalId: "d1", tool: "vidar_do" },
  ]);
  expect(await client.request({ type: "chat_answer", chatId, approvalId: "d1", allow: true })).toMatchObject({
    ok: true,
  });
  const idle = await client.next(
    "state",
    (s) => s.state.chats.find((c) => c.id === chatId)?.status === "idle",
  );
  expect(idle.state.chats.find((c) => c.id === other.createdId)?.title).toBe("Renamed by Vidar");

  client.send({ type: "chat_open", chatId, id: "h" });
  const history = await client.next("chat_history", (h) => h.chatId === chatId);
  const result = (callId: string) =>
    history.messages.find(
      (m) => m.role === "event" && m.event?.kind === "tool_result" && m.event.callId === callId,
    )?.event as { ok: boolean; output: string } | undefined;
  expect(result("r1")).toMatchObject({ ok: true, output: expect.stringContaining(String(other.createdId)) });
  expect(result("d1")).toMatchObject({ ok: true, output: expect.stringContaining("Done: chat_rename") });
  expect(result("n1")).toMatchObject({ ok: false, output: expect.stringContaining("sign-ins") });
  client.close();
});
