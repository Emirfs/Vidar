import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AssistantMessage, type CallRequest, memorySecretStore, type SecretStore } from "@cockpit/llm";
import { scriptedAnswer, toolCallBlock } from "@cockpit/llm/testing";
import type { TaskView } from "@cockpit/protocol";
import { markdownToAdf } from "./adf.ts";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { JIRA_SECRET } from "./jira.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";
import { FakeJira } from "./testing-jira.ts";

const EMAIL = "me@example.com";
const TOKEN = "jira-token-SECRET-123";
const AUTH = Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64");

let dir: string;
let db: ServiceDatabase;
let secrets: SecretStore;
let jira: FakeJira;
let service: RunningService;
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };
/** Everything the service printed while a test ran. */
let logged: string[];
const originals = { log: console.log, error: console.error, warn: console.warn };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-jira-"));
  db = openDatabase(":memory:");
  secrets = memorySecretStore();
  model.calls = [];
  model.script = [];
  logged = [];
  for (const level of ["log", "error", "warn"] as const)
    console[level] = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
  jira = new FakeJira(EMAIL, TOKEN).start();
  // Two issues per page: the sync must follow Jira's page tokens.
  jira.pageSize = 2;
  jira.add({
    id: "10001",
    key: "ABC-1",
    summary: "Fix the login",
    description: markdownToAdf("The **login** fails.\n\n- on Safari\n- after a timeout"),
    status: "To Do",
    category: "new",
    priority: "High",
    issueType: "Bug",
    transitions: [
      { id: "11", name: "Start progress", to: "In Progress", category: "indeterminate" },
      { id: "31", name: "Resolve", to: "Done", category: "done" },
      { id: "32", name: "Won't do", to: "Closed", category: "done" },
    ],
  });
  jira.add({
    id: "10002",
    key: "ABC-2",
    summary: "Write the docs",
    status: "In Progress",
    category: "indeterminate",
    transitions: [{ id: "31", name: "Resolve", to: "Done", category: "done" }],
  });
  jira.add({ id: "10003", key: "XYZ-7", summary: "Old work", status: "Done", category: "done" });
  service = startTestService(db, dir, model, {
    secrets,
    cockpitEngine: true,
    jira: { tokenFile: join(dir, ".jira_token.txt"), timeoutMs: 2_000 },
  }).service;
});

afterEach(async () => {
  await service.stop();
  await jira.stop();
  db.close();
  Object.assign(console, originals);
  rmSync(dir, { recursive: true, force: true });
});

/** A client and every raw frame it received, to prove what never went over the wire. */
async function client() {
  const frames: string[] = [];
  const socket = new WebSocket(`ws://127.0.0.1:${service.port}`);
  socket.addEventListener("message", (event) => frames.push(String(event.data)));
  const opened = Promise.withResolvers<void>();
  socket.addEventListener("open", () => opened.resolve());
  await opened.promise;
  socket.send(JSON.stringify(hello));
  const c = await connect(service.port);
  c.send(hello);
  await c.next("state");
  return { c, frames, close: () => socket.close() };
}

type Client = Awaited<ReturnType<typeof connect>>;

/** The state once every listed key has a task. */
async function synced(c: Client, keys: string[]): Promise<Map<string, TaskView>> {
  const frame = await c.next(
    "state",
    (s) => s.state.jira.state === "ok" && keys.every((key) => s.state.tasks.some((t) => t.jira?.key === key)),
  );
  return new Map(frame.state.tasks.flatMap((t) => (t.jira ? [[t.jira.key, t] as const] : [])));
}

const connectJira = (c: Client) =>
  c.request({ type: "jira_connect", site: jira.url, email: EMAIL, token: TOKEN });

test("connecting syncs the assigned issues into Jira tasks, in the column of their status category", async () => {
  const { c, frames, close } = await client();
  const repo = join(dir, "repo");
  mkdirSync(repo);
  // A mapping made before the first sync gives the project's new tasks their folder.
  expect(await c.request({ type: "jira_project_folder", project: "abc", folder: repo })).toMatchObject({
    ok: true,
  });

  expect(
    await c.request({ type: "jira_connect", site: jira.url, email: EMAIL, token: "wrong" }),
  ).toMatchObject({
    ok: false,
    error: "Jira refused the e-mail and API token.",
  });
  expect(await connectJira(c)).toMatchObject({ ok: true });
  const tasks = await synced(c, ["ABC-1", "ABC-2", "XYZ-7"]);

  const login = tasks.get("ABC-1");
  expect(login?.task).toMatchObject({
    title: "Fix the login",
    description: "The **login** fails.\n\n- on Safari\n- after a timeout",
    status: "todo",
    priority: "high",
    cwd: realpathSync.native(repo),
    labels: [],
  });
  expect(login?.jira).toMatchObject({
    key: "ABC-1",
    url: `${jira.url}/browse/ABC-1`,
    project: "ABC",
    issueType: "Bug",
    status: "To Do",
    statusCategory: "new",
    priority: "High",
    assignee: "Test User",
    updated: "2026-11-20T06:30:00.000Z",
    inScope: true,
  });
  expect(tasks.get("ABC-2")?.task.status).toBe("in_progress");
  expect(tasks.get("XYZ-7")?.task.status).toBe("done");
  expect(tasks.get("XYZ-7")?.task.cwd).toBeUndefined();

  const search = jira.requests.find((r) => r.path.endsWith("/search/jql"));
  expect(search?.body).toMatchObject({
    jql: "assignee = currentUser() AND (statusCategory != Done OR resolved >= -14d) ORDER BY updated DESC",
  });
  expect(jira.requests.filter((r) => r.path.endsWith("/search/jql")).length).toBe(2);

  expect(await c.request({ type: "jira_sync" })).toMatchObject({ ok: true });
  const state = (await c.next("state", (s) => s.state.jira.state === "ok")).state.jira;
  expect(state).toMatchObject({
    state: "ok",
    site: jira.url,
    email: EMAIL,
    account: "Test User",
    projects: ["ABC", "XYZ"],
  });
  expect(await c.request({ type: "jira_test" })).toMatchObject({
    ok: true,
    text: "Connected as Test User (me@example.com).",
  });

  // The token is in the credential store and nowhere else: not in frames, the database or the logs.
  expect(JSON.parse((await secrets.get(JIRA_SECRET)) ?? "{}")).toEqual({
    site: jira.url,
    email: EMAIL,
    token: TOKEN,
  });
  for (const leak of [TOKEN, AUTH]) {
    expect(frames.join("\n")).not.toContain(leak);
    expect(JSON.stringify(db.getGatewayConfig("jira"))).not.toContain(leak);
    expect(JSON.stringify(db.listJiraLinks())).not.toContain(leak);
    expect(logged.join("\n")).not.toContain(leak);
  }
  close();
});

test("a later sync takes Jira's fields, keeps local ones and a Review card, and marks issues that left", async () => {
  const { c, close } = await client();
  await connectJira(c);
  const first = await synced(c, ["ABC-1", "ABC-2"]);
  const login = first.get("ABC-1") as TaskView;
  const docs = first.get("ABC-2") as TaskView;

  // Local fields are the user's; Jira's are kept whatever a client sends.
  await c.request({
    type: "task_set",
    task: { ...login.task, title: "Renamed here", labels: ["web"], engine: "omp", status: "done" },
  });
  expect(await c.request({ type: "task_move", taskId: docs.task.id, status: "review" })).toMatchObject({
    ok: true,
  });
  expect(await c.request({ type: "task_move", taskId: login.task.id, status: "done" })).toMatchObject({
    ok: false,
    error: "This task's column follows Jira: move it with a Jira transition.",
  });

  const issue = jira.issues.get("ABC-1");
  if (issue)
    Object.assign(issue, {
      summary: "Fix the login on Safari",
      status: "In Progress",
      category: "indeterminate",
    });
  const leaving = jira.issues.get("XYZ-7");
  if (leaving) leaving.assigned = false;
  expect(await c.request({ type: "jira_sync" })).toMatchObject({ ok: true });
  const frame = await c.next("state", (s) =>
    s.state.tasks.some((t) => t.jira?.key === "XYZ-7" && !t.jira.inScope),
  );
  const byKey = new Map(frame.state.tasks.map((t) => [t.jira?.key, t]));
  expect(byKey.get("ABC-1")?.task).toMatchObject({
    title: "Fix the login on Safari",
    labels: ["web"],
    engine: "omp",
    status: "in_progress",
  });
  // Jira did not change ABC-2's category: the card stays in Review.
  expect(byKey.get("ABC-2")?.task.status).toBe("review");
  expect(byKey.get("XYZ-7")?.jira?.inScope).toBe(false);
  close();
});

test("moving a Jira task applies its one transition, offers several, and refuses none", async () => {
  const { c, close } = await client();
  await connectJira(c);
  const tasks = await synced(c, ["ABC-1", "ABC-2", "XYZ-7"]);
  const id = (key: string) => tasks.get(key)?.task.id as string;

  // One transition into In progress: applied, and the card follows Jira.
  const one = await c.request({ type: "jira_move", taskId: id("ABC-1"), status: "in_progress" });
  expect(one).toMatchObject({ ok: true });
  expect(one.transitions).toBeUndefined();
  expect(jira.requests.at(-2)).toMatchObject({
    method: "POST",
    path: "/rest/api/3/issue/ABC-1/transitions",
    body: { transition: { id: "11" } },
  });
  await c.next("state", (s) =>
    s.state.tasks.some(
      (t) => t.jira?.key === "ABC-1" && t.task.status === "in_progress" && t.jira.status === "In Progress",
    ),
  );

  // Two into Done: nothing changes until one is chosen.
  const posts = () =>
    jira.requests.filter((r) => r.method === "POST" && r.path.endsWith("/transitions")).length;
  const before = posts();
  const several = await c.request({ type: "jira_move", taskId: id("ABC-1"), status: "done" });
  expect(several).toMatchObject({ ok: true });
  expect(several.transitions?.map((t) => t.name)).toEqual(["Resolve", "Won't do"]);
  expect(posts()).toBe(before);
  expect(await c.request({ type: "jira_transition", taskId: id("ABC-1"), transitionId: "32" })).toMatchObject(
    { ok: true },
  );
  await c.next("state", (s) =>
    s.state.tasks.some(
      (t) => t.jira?.key === "ABC-1" && t.task.status === "done" && t.jira.status === "Closed",
    ),
  );

  // None back to Todo: refused with what Jira offers; the card stays.
  const none = await c.request({ type: "jira_move", taskId: id("ABC-2"), status: "todo" });
  expect(none).toMatchObject({ ok: false });
  expect(none.error).toBe(
    'Jira allows no transition from "In Progress" to Todo for ABC-2 (it offers: Resolve → Done).',
  );
  expect(await c.request({ type: "jira_transitions", taskId: id("XYZ-7") })).toMatchObject({
    ok: true,
    transitions: [],
  });
  close();
});

test("the task page reads the issue and posts comments as ADF", async () => {
  const issue = jira.issues.get("ABC-2");
  if (issue)
    issue.comments = [
      {
        id: "1",
        author: "Ayşe",
        authorId: "acc-other",
        created: "2026-11-21T08:00:00.000+0000",
        body: markdownToAdf("Any news?"),
      },
    ];
  const { c, close } = await client();
  await connectJira(c);
  const taskId = (await synced(c, ["ABC-2"])).get("ABC-2")?.task.id as string;

  expect(
    await c.request({ type: "jira_comment", taskId, text: "Docs are **half** done.\n\n- intro\n- API" }),
  ).toMatchObject({ ok: true });
  const posted = jira.requests.find(
    (r) => r.method === "POST" && r.path === "/rest/api/3/issue/ABC-2/comment",
  );
  expect(posted?.body?.body).toEqual(markdownToAdf("Docs are **half** done.\n\n- intro\n- API"));

  const read = await c.request({ type: "jira_issue", taskId });
  expect(read.jiraIssue).toMatchObject({ key: "ABC-2", summary: "Write the docs", status: "In Progress" });
  expect(read.jiraIssue?.comments).toEqual([
    { id: "1", author: "Ayşe", created: "2026-11-21T08:00:00.000Z", body: "Any news?", mine: false },
    {
      id: "100",
      author: "Test User",
      created: "2026-11-23T10:00:00.000Z",
      body: "Docs are **half** done.\n\n- intro\n- API",
      mine: true,
    },
  ]);
  close();
});

test("the agent's jira_comment waits for approval, shows the exact text, and posts nothing when denied", async () => {
  const { c, close } = await client();
  await connectJira(c);
  await synced(c, ["ABC-1"]);
  const comments = () => jira.requests.filter((r) => r.method === "POST" && r.path.endsWith("/comment"));

  const text = "Progress: the **fix** is in review.";
  model.script.push(
    scriptedAnswer(toolCallBlock("jira_comment", { key: "ABC-1", text }, { id: "j1" })),
    scriptedAnswer("Posted."),
    scriptedAnswer(toolCallBlock("jira_comment", { key: "ABC-1", text: "Second" }, { id: "j2" })),
    scriptedAnswer("Not posted."),
    scriptedAnswer(toolCallBlock("jira_comment", { key: "NOPE-9", text: "Elsewhere" }, { id: "j3" })),
    scriptedAnswer("Out of scope."),
  );
  const chatId = (await c.request({ type: "chat_create", model: "fake/echo-1", text: "Comment on ABC-1" }))
    .createdId as string;
  const approval = await c.next(
    "chat_message",
    (m) => m.chatId === chatId && m.message.event?.kind === "approval",
  );
  expect(approval.message.event).toMatchObject({
    kind: "approval",
    tool: "jira_comment",
    summary: `Comment on ABC-1:\n\n${text}`,
  });
  expect(comments()).toHaveLength(0);
  await c.request({ type: "chat_answer", chatId, approvalId: "j1", allow: true });
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.text === "Posted.");
  expect(comments()).toHaveLength(1);
  expect(comments()[0]?.body?.body).toEqual(markdownToAdf(text));

  await c.request({ type: "chat_send", chatId, text: "Once more" });
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.event?.kind === "approval");
  await c.request({ type: "chat_answer", chatId, approvalId: "j2", allow: false });
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.text === "Not posted.");
  expect(comments()).toHaveLength(1);

  // An issue outside the synced scope is refused before anyone is asked.
  await c.request({ type: "chat_send", chatId, text: "Elsewhere" });
  const refused = await c.next(
    "chat_message",
    (m) => m.chatId === chatId && m.message.event?.kind === "tool_result",
  );
  expect(refused.message.event).toMatchObject({
    ok: false,
    output: "NOPE-9 is not among the Jira issues assigned to the user, so it cannot be used here.",
  });
  expect(comments()).toHaveLength(1);
  close();
});

test("Draft a comment with AI runs cockpit's engine on the task's issue and leaves its column alone", async () => {
  const { c, close } = await client();
  // New Jira tasks take the engine and model of the newest local task.
  await c.request({
    type: "task_set",
    task: {
      id: "local",
      title: "Local",
      description: "",
      engine: "cockpit",
      model: "fake/echo-1",
      status: "backlog",
      priority: "normal",
      labels: [],
    },
  });
  await connectJira(c);
  const task = (await synced(c, ["ABC-1"])).get("ABC-1") as TaskView;
  expect(task.task).toMatchObject({ engine: "cockpit", model: "fake/echo-1" });

  model.script.push(
    scriptedAnswer(toolCallBlock("jira_issue", {}, { id: "r1" })),
    scriptedAnswer(toolCallBlock("jira_comment", { text: "Login fix started." }, { id: "c1" })),
    scriptedAnswer("Drafted."),
  );
  const runId = (await c.request({ type: "jira_draft_comment", taskId: task.task.id })).createdId as string;
  const read = await c.next("run_event", (m) => m.runId === runId && m.event.kind === "tool_result");
  expect(read.event).toMatchObject({ ok: true });
  expect(read.event.kind === "tool_result" && read.event.output).toContain("ABC-1: Fix the login");
  const approval = await c.next("run_event", (m) => m.runId === runId && m.event.kind === "approval");
  expect(approval.event).toMatchObject({ summary: "Comment on ABC-1:\n\nLogin fix started." });
  await c.request({ type: "run_answer", runId, approvalId: "c1", allow: true });
  await c.next(
    "run_event",
    (m) => m.runId === runId && m.event.kind === "message" && m.event.text === "Drafted.",
  );
  expect(
    jira.requests.filter((r) => r.method === "POST" && r.path === "/rest/api/3/issue/ABC-1/comment"),
  ).toHaveLength(1);
  // The prompt named the issue; the run sits among the task's runs, the card in its Jira column.
  expect(model.calls[0]?.context.messages[0]).toMatchObject({ role: "user" });
  const after = (
    await c.next("state", (s) => s.state.tasks.some((t) => t.task.id === task.task.id && t.runs.length === 1))
  ).state.tasks.find((t) => t.task.id === task.task.id);
  expect(after?.task.status).toBe("todo");

  // The draft run goes on like any run; its follow-up turns leave the card alone too, and Start still works.
  await c.request({ type: "run_send", runId, text: "Thanks" });
  await c.next(
    "run_event",
    (m) => m.runId === runId && m.event.kind === "message" && m.event.role === "assistant",
  );
  await c.next(
    "run_event",
    (m) => m.runId === runId && m.event.kind === "status" && m.event.status === "idle",
  );
  expect(db.getTask(task.task.id)?.task.status).toBe("todo");
  expect(db.isQuietTaskRun(runId)).toBe(true);
  expect(await c.request({ type: "task_start", taskId: task.task.id })).toMatchObject({ ok: true });
  close();
});

test("the token file is imported on this computer without ever echoing it", async () => {
  const { c, frames, close } = await client();
  const file = join(dir, ".jira_token.txt");
  writeFileSync(file, "only-one-line-SECRET\n");
  const bad = await c.request({ type: "jira_import_token_file", site: jira.url });
  expect(bad).toMatchObject({
    ok: false,
    error: `${file} must hold the Jira e-mail and the API token, on two lines.`,
  });

  writeFileSync(file, `\uFEFF${EMAIL}\r\n${TOKEN}\r\n`);
  expect(await c.request({ type: "jira_import_token_file", site: jira.url })).toMatchObject({ ok: true });
  await synced(c, ["ABC-1"]);
  expect(jira.requests.at(-1)?.authorization).toBe(`Basic ${AUTH}`);
  expect(frames.join("\n")).not.toContain("SECRET");

  // Disconnecting forgets the token and keeps the tasks.
  expect(await c.request({ type: "jira_remove" })).toMatchObject({ ok: true });
  const off = await c.next("state", (s) => s.state.jira.state === "off");
  expect(off.state.jira.site).toBeUndefined();
  expect(off.state.tasks.filter((t) => t.jira)).toHaveLength(3);
  expect(await secrets.get(JIRA_SECRET)).toBeNull();
  close();
});
