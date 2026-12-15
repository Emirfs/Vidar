import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, CallRequest } from "@vidar/llm";
import type { Schedule, Task } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

let dir: string;
let db: ServiceDatabase;
let service: RunningService;
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };

const serve = () => startTestService(db, dir, model).service;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidar-tasks-"));
  // A file, not memory: one test restarts the service on the same database.
  db = openDatabase(join(dir, "vidar.db"));
  model.calls = [];
  model.script = [];
  service = serve();
});

afterEach(async () => {
  await service.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const fixLogin: Task = {
  id: "t1",
  title: "Fix the login",
  description: "The button does nothing on Safari.",
  engine: "claude",
  status: "todo",
  priority: "high",
  labels: ["bug"],
};

test("starting a task runs its engine in its folder, and the end of the turn puts it in Review with the result in the inbox", async () => {
  const folder = join(dir, "app");
  mkdirSync(folder);
  const client = await connect(service.port);
  client.send(hello);
  expect(
    await client.request({ type: "task_set", task: { ...fixLogin, cwd: join(dir, "missing") } }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("No folder") });
  expect(await client.request({ type: "task_set", task: { ...fixLogin, cwd: folder } })).toMatchObject({
    ok: true,
  });

  const start = await client.request({ type: "task_start", taskId: "t1" });
  expect(start.ok).toBe(true);
  const runId = start.createdId;
  const waiting = await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  expect(waiting.state.runs[0]).toMatchObject({
    id: runId,
    engine: "claude",
    cwd: realpathSync.native(folder),
    title: "Fix the login",
  });
  expect(waiting.state.tasks[0]).toMatchObject({
    task: { id: "t1", status: "in_progress" },
    runs: [{ runId, status: "waiting" }],
  });
  // The run's prompt is the title, then the description.
  expect(db.listEvents(runId ?? "")[0]?.event).toEqual({
    kind: "message",
    role: "user",
    text: "Fix the login\n\nThe button does nothing on Safari.",
  });
  // The approval waits in the inbox.
  const approval = waiting.state.inbox.find((i) => i.kind === "approval");
  expect(approval).toMatchObject({ tone: "waiting", runId, detail: "Bash: echo hi" });
  expect(await client.request({ type: "task_start", taskId: "t1" })).toMatchObject({
    ok: false,
    error: expect.stringContaining("still working"),
  });

  await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
  const review = await client.next("state", (s) => s.state.tasks[0]?.task.status === "review");
  const result = review.state.inbox.find((i) => i.kind === "task");
  expect(result).toMatchObject({
    tone: "ok",
    title: 'Task "Fix the login" is ready for review',
    detail: `ok in ${realpathSync.native(folder)}`,
    costUsd: 0.01,
    costIsEstimate: true,
    taskId: "t1",
    runId,
  });
  expect(result?.readAt).toBeUndefined();
  // The answered approval left the inbox by itself.
  expect(review.state.inbox.find((i) => i.id === approval?.id)?.archivedAt).toBeDefined();
  expect(review.state.inboxUnread).toBe(1);
  expect(review.state.tasks[0]).toMatchObject({ costUsd: 0.01, costIsEstimate: true });

  // A follow-up to the run is a new turn of the task: In progress again until it ends.
  await client.request({ type: "run_send", runId, text: "Also on Firefox" });
  await client.next("state", (s) => s.state.tasks[0]?.task.status === "in_progress");
  await client.request({ type: "run_answer", runId, approvalId: "a2", allow: true });
  const again = await client.next(
    "state",
    (s) => s.state.inbox.filter((i) => i.kind === "task").length === 2,
  );
  expect(again.state.tasks[0]?.task.status).toBe("review");
  client.close();
});

test("Vidar's engine needs a model, and a turn's checkpoints become the item's changed files", async () => {
  const client = await connect(service.port);
  client.send(hello);
  const task: Task = { ...fixLogin, engine: "vidar" };
  expect(await client.request({ type: "task_set", task })).toMatchObject({
    ok: false,
    error: expect.stringContaining("needs a model"),
  });
  await client.request({ type: "task_set", task: { ...task, model: "fake/echo-1" } });
  const runId = (await client.request({ type: "task_start", taskId: "t1" })).createdId;
  await client.next("state", (s) => s.state.runs[0]?.pendingQuestions.length === 1);
  await client.request({ type: "run_reply_question", runId, questionId: "q1", answer: "A" });
  const review = await client.next("state", (s) => s.state.tasks[0]?.task.status === "review");
  expect(review.state.runs[0]).toMatchObject({ id: runId, engine: "vidar", model: "fake/echo-1" });
  expect(review.state.inbox.find((i) => i.kind === "task")).toMatchObject({ files: ["a.txt"], runId });
  client.close();
});

test("a turn stopped before it ends puts the task back in Todo, and a follow-up continues the same run", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.request({ type: "task_set", task: fixLogin });
  const runId = (await client.request({ type: "task_start", taskId: "t1" })).createdId;
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  await client.request({ type: "run_stop", runId });
  const back = await client.next("state", (s) => s.state.tasks[0]?.task.status === "todo");
  expect(back.state.inbox.filter((i) => i.kind === "task")).toEqual([]);
  expect(back.state.runs[0]).toMatchObject({ id: runId, status: "cancelled" });

  // The stopped run stays the task's: a message to it is the task's next turn.
  expect(await client.request({ type: "run_send", runId, text: "Try again" })).toMatchObject({ ok: true });
  const again = await client.next("state", (s) => s.state.tasks[0]?.task.status === "in_progress");
  expect(again.state.tasks[0]?.runs).toMatchObject([{ runId }]);
  client.close();
});

test("a schedule with a task target creates the task, starts it, and reports through the task's inbox item", async () => {
  const client = await connect(service.port);
  client.send(hello);
  const autopilot: Schedule = {
    id: "s1",
    name: "Dependency check",
    spec: "weekdays 07:00",
    target: {
      kind: "task",
      engine: "claude",
      title: "Check dependencies",
      description: "List outdated packages.",
      labels: ["chore"],
    },
    enabled: true,
  };
  expect(await client.request({ type: "schedule_set", schedule: autopilot })).toMatchObject({ ok: true });
  const fired = await client.request({ type: "schedule_run_now", scheduleId: "s1" });
  expect(fired.ok).toBe(true);
  const runId = fired.createdId;

  const started = await client.next(
    "state",
    (s) => s.state.tasks.length === 1 && s.state.runs[0]?.status === "waiting",
  );
  const view = started.state.tasks[0];
  expect(view).toMatchObject({
    task: { title: "Check dependencies", engine: "claude", status: "in_progress", labels: ["chore"] },
    scheduleId: "s1",
    runs: [{ runId }],
  });
  expect(started.state.schedules[0]?.fires[0]).toMatchObject({ runId, taskId: view?.task.id });

  await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
  const done = await client.next(
    "state",
    (s) => s.state.schedules[0]?.fires[0]?.status === "ok" && s.state.runs[0]?.status === "idle",
  );
  expect(done.state.tasks[0]?.task.status).toBe("review");
  // One item for the fire: the task's.
  expect(done.state.inbox.filter((i) => i.kind !== "approval")).toMatchObject([
    { kind: "task", taskId: view?.task.id, scheduleId: "s1", runId },
  ]);
  client.close();
});

test("inbox items are marked read, archived and brought back", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.request({ type: "task_set", task: fixLogin });
  const runId = (await client.request({ type: "task_start", taskId: "t1" })).createdId;
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
  const review = await client.next("state", (s) => s.state.inboxUnread === 1);
  const item = review.state.inbox.find((i) => i.kind === "task");
  const itemIds = [item?.id ?? ""];

  await client.request({ type: "inbox_read", itemIds, read: true });
  const read = await client.next("state", (s) => s.state.inboxUnread === 0);
  expect(read.state.inbox.find((i) => i.id === item?.id)?.readAt).toBeDefined();
  await client.request({ type: "inbox_read", itemIds, read: false });
  await client.next("state", (s) => s.state.inboxUnread === 1);

  await client.request({ type: "inbox_archive", itemIds, archived: true });
  const archived = await client.next("state", (s) => s.state.inboxUnread === 0);
  // Archived items come after the ones still in the inbox, read.
  expect(archived.state.inbox.find((i) => i.id === item?.id)).toMatchObject({
    archivedAt: expect.any(String),
    readAt: expect.any(String),
  });
  await client.request({ type: "inbox_archive", itemIds, archived: false });
  const back = await client.next(
    "state",
    (s) => s.state.inbox.find((i) => i.id === item?.id)?.archivedAt === undefined,
  );
  expect(back.state.inbox[0]?.id).toBe(item?.id);
  client.close();
});

test("a card dragged to another column keeps it after a restart, and removing a task keeps its runs", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.request({ type: "task_set", task: fixLogin });
  expect(await client.request({ type: "task_move", taskId: "t1", status: "done" })).toMatchObject({
    ok: true,
  });
  await client.next("state", (s) => s.state.tasks[0]?.task.status === "done");
  client.close();

  await service.stop();
  service = serve();
  const again = await connect(service.port);
  again.send(hello);
  const state = (await again.next("state")).state;
  expect(state.tasks[0]).toMatchObject({ task: { ...fixLogin, status: "done" } });

  const runId = (await again.request({ type: "task_start", taskId: "t1" })).createdId;
  await again.next("state", (s) => s.state.runs[0]?.status === "waiting");
  expect(await again.request({ type: "task_remove", taskId: "t1" })).toMatchObject({ ok: true });
  const removed = await again.next("state", (s) => s.state.tasks.length === 0);
  expect(removed.state.runs[0]?.id).toBe(runId);
  expect(await again.request({ type: "task_move", taskId: "t1", status: "todo" })).toMatchObject({
    ok: false,
  });
  again.close();
});

test("several tasks are removed at once, and a Jira-linked one refuses the whole batch", async () => {
  const client = await connect(service.port);
  client.send(hello);
  for (const id of ["t1", "t2", "t3"]) await client.request({ type: "task_set", task: { ...fixLogin, id } });
  db.saveJiraLink({
    taskId: "t3",
    issueId: "10003",
    jira: {
      key: "ABC-3",
      url: "https://example.atlassian.net/browse/ABC-3",
      project: "ABC",
      issueType: "Task",
      status: "To Do",
      statusCategory: "new",
      updated: "2026-01-01T00:00:00.000Z",
      syncedAt: "2026-01-01T00:00:00.000Z",
      inScope: true,
    },
  });

  expect(await client.request({ type: "task_remove_many", taskIds: ["t1", "t3"] })).toMatchObject({
    ok: false,
    error: expect.stringContaining("Jira"),
  });
  expect(db.getTask("t1")).toBeDefined();

  expect(await client.request({ type: "task_remove_many", taskIds: ["t1", "t2", "t1"] })).toMatchObject({
    ok: true,
  });
  await client.next("state", (s) => s.state.tasks.map((view) => view.task.id).join() === "t3");
  client.close();
});
