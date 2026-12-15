import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunStart } from "@vidar/engines";
import { type AssistantMessage, type CallRequest, memorySecretStore, type SecretStore } from "@vidar/llm";
import { scriptedAnswer, toolCallBlock } from "@vidar/llm/testing";
import type { TaskView } from "@vidar/protocol";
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
/** Every run the fake Claude Code engine started. */
let starts: RunStart[];
/** Everything the service printed while a test ran. */
let logged: string[];
const originals = { log: console.log, error: console.error, warn: console.warn };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidar-jira-"));
  db = openDatabase(":memory:");
  secrets = memorySecretStore();
  model.calls = [];
  model.script = [];
  starts = [];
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
    starts,
    vidarEngine: true,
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
  // The Today page hears of the moves made, and only of those.
  expect(activity().map(({ key, kind, text, by }) => ({ key, kind, text, by }))).toEqual([
    { key: "ABC-1", kind: "move", text: "In Progress", by: "you" },
    { key: "ABC-1", kind: "move", text: "Closed", by: "you" },
  ]);
  close();
});

/** What the Today page reads of Jira writes made through Vidar. */
const activity = () => db.day.jiraActivity("2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z");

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
  expect(activity()).toEqual([
    expect.objectContaining({
      key: "ABC-2",
      kind: "comment",
      text: "Docs are **half** done.\n\n- intro\n- API",
      by: "you",
    }),
  ]);

  const read = await c.request({ type: "jira_issue", taskId });
  expect(read.jiraIssue).toMatchObject({
    key: "ABC-2",
    summary: "Write the docs",
    status: "In Progress",
    issueType: "Task",
    assignee: "Test User",
  });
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

test("an agent's Jira writes go straight to Jira, each logged with its undo; with Ask before writing on they wait", async () => {
  const issue = jira.issues.get("ABC-1");
  if (issue) {
    issue.labels = ["login"];
    issue.transitions?.push({ id: "41", name: "Reopen", to: "To Do", category: "new" });
  }
  const { c, close } = await client();
  await connectJira(c);
  await synced(c, ["ABC-1"]);
  const comments = () => jira.requests.filter((r) => r.method === "POST" && r.path.endsWith("/comment"));

  const text = "Progress: the **fix** is in review.";
  model.script.push(
    scriptedAnswer([
      toolCallBlock("jira_comment", { key: "ABC-1", text }, { id: "j1" }),
      toolCallBlock("jira_transition", { key: "ABC-1", to: "In Progress" }, { id: "j2" }),
      toolCallBlock("jira_assign", { key: "ABC-1", assignee: "ayse@example.com" }, { id: "j3" }),
      toolCallBlock(
        "jira_edit",
        { key: "ABC-1", priority: "Low", labels: ["login", "safari"] },
        { id: "j4" },
      ),
    ]),
    scriptedAnswer("Done."),
  );
  const chatId = (await c.request({ type: "chat_create", model: "fake/echo-1", text: "Work ABC-1" }))
    .createdId as string;
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.text === "Done.");
  // Nothing waited for approval: the turn ended with every write made.
  expect(comments()).toHaveLength(1);
  expect(comments()[0]?.body?.body).toEqual(markdownToAdf(text));
  expect(issue).toMatchObject({ status: "In Progress", otherAssignee: "Ayşe Kaya", priority: "Low" });
  expect(issue?.labels).toEqual(["login", "safari"]);
  expect(issue?.assigned).toBe(false);

  // The issue's panel lists each write, newest first, with its chat and call.
  const read = await c.request({ type: "jira_issue", key: "ABC-1" });
  expect(
    read.jiraIssue?.actions.map(({ kind, text, by, chatId: chat, callId, undoable }) => ({
      kind,
      text,
      by,
      chat,
      callId,
      undoable,
    })),
  ).toEqual([
    {
      kind: "edit",
      text: "priority, labels",
      by: "agent",
      chat: chatId,
      callId: "j4",
      undoable: true,
    },
    { kind: "assign", text: "Ayşe Kaya", by: "agent", chat: chatId, callId: "j3", undoable: true },
    { kind: "move", text: "In Progress", by: "agent", chat: chatId, callId: "j2", undoable: true },
    { kind: "comment", text, by: "agent", chat: chatId, callId: "j1", undoable: true },
  ]);

  // Each comes back: from the chat by its call, or from the panel by its id.
  expect(await c.request({ type: "jira_undo", callId: "j1", chatId })).toMatchObject({ ok: true });
  expect(jira.requests.at(-1)).toMatchObject({
    method: "DELETE",
    path: "/rest/api/3/issue/ABC-1/comment/100",
  });
  expect(issue?.comments).toEqual([]);
  for (const action of read.jiraIssue?.actions.slice(0, 3) ?? [])
    expect(await c.request({ type: "jira_undo", actionId: action.id })).toMatchObject({ ok: true });
  expect(issue).toMatchObject({ status: "To Do", assigned: true, priority: "High" });
  expect(issue?.labels).toEqual(["login"]);
  expect(await c.request({ type: "jira_undo", callId: "j1", chatId })).toMatchObject({
    ok: false,
    error: "This was already taken back.",
  });
  // What was taken back leaves the day's list too.
  expect(activity()).toEqual([]);
  // Nothing ever deleted or archived an issue: the only DELETE was the comment.
  const deletes = jira.requests.filter((r) => r.method === "DELETE" || r.path.includes("archive"));
  expect(deletes.map((r) => r.path)).toEqual(["/rest/api/3/issue/ABC-1/comment/100"]);

  // Asking first: the comment waits and a denied one is not posted.
  expect(await c.request({ type: "jira_set_ask", ask: true })).toMatchObject({ ok: true });
  await c.next("state", (s) => s.state.jira.ask);
  model.script.push(
    scriptedAnswer(toolCallBlock("jira_comment", { key: "ABC-1", text: "Second" }, { id: "k1" })),
    scriptedAnswer("Not posted."),
  );
  await c.request({ type: "chat_send", chatId, text: "Once more" });
  const approval = await c.next(
    "chat_message",
    (m) => m.chatId === chatId && m.message.event?.kind === "approval",
  );
  expect(approval.message.event).toMatchObject({
    tool: "jira_comment",
    summary: "Comment on ABC-1:\n\nSecond",
  });
  await c.request({ type: "chat_answer", chatId, approvalId: "k1", allow: false });
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.text === "Not posted.");
  expect(comments()).toHaveLength(1);
  close();
});

test("an agent writes only to the user's issues", async () => {
  const { c, close } = await client();
  await connectJira(c);
  await synced(c, ["ABC-1"]);
  model.script.push(
    scriptedAnswer(toolCallBlock("jira_comment", { key: "NOPE-9", text: "Elsewhere" }, { id: "j3" })),
    scriptedAnswer("Out of scope."),
  );
  const chatId = (await c.request({ type: "chat_create", model: "fake/echo-1", text: "Elsewhere" }))
    .createdId as string;
  const refused = await c.next(
    "chat_message",
    (m) => m.chatId === chatId && m.message.event?.kind === "tool_result",
  );
  expect(refused.message.event).toMatchObject({
    ok: false,
    output: "NOPE-9 is not among the Jira issues assigned to the user, so it cannot be used here.",
  });
  expect(jira.requests.filter((r) => r.method !== "GET" && !r.path.endsWith("/search/jql"))).toEqual([]);
  expect(activity()).toHaveLength(0);
  close();
});

test("Comment with AI runs Vidar's engine on the task's issue and leaves its column alone", async () => {
  const { c, close } = await client();
  // New Jira tasks take the engine and model of the newest local task.
  await c.request({
    type: "task_set",
    task: {
      id: "local",
      title: "Local",
      description: "",
      engine: "vidar",
      model: "fake/echo-1",
      status: "backlog",
      priority: "normal",
      labels: [],
    },
  });
  await connectJira(c);
  const task = (await synced(c, ["ABC-1"])).get("ABC-1") as TaskView;
  expect(task.task).toMatchObject({ engine: "vidar", model: "fake/echo-1" });

  model.script.push(
    scriptedAnswer(toolCallBlock("jira_issue", {}, { id: "r1" })),
    scriptedAnswer(toolCallBlock("jira_comment", { text: "Login fix started." }, { id: "c1" })),
    scriptedAnswer("Drafted."),
  );
  const runId = (await c.request({ type: "jira_draft_comment", taskId: task.task.id })).createdId as string;
  const read = await c.next("run_event", (m) => m.runId === runId && m.event.kind === "tool_result");
  expect(read.event).toMatchObject({ ok: true });
  expect(read.event.kind === "tool_result" && read.event.output).toContain("ABC-1: Fix the login");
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

/** Requests that would change something in Jira. */
const jiraWrites = () => jira.requests.filter((r) => r.method !== "GET" && !r.path.endsWith("/search/jql"));

test("the Jira board's columns: each project's statuses, merged over issue types, read again only when needed", async () => {
  jira.statuses.set("ABC", [
    {
      issueType: "Bug",
      statuses: [
        { name: "Yapılacaklar", category: "new" },
        { name: "Devam Ediyor", category: "indeterminate" },
        { name: "Tamam", category: "done" },
      ],
    },
    {
      issueType: "Task",
      statuses: [
        { name: "Yapılacaklar", category: "new" },
        { name: "İncelemede", category: "indeterminate" },
        { name: "Tamam", category: "done" },
      ],
    },
  ]);
  Object.assign(jira.issues.get("ABC-1") ?? {}, { status: "Yapılacaklar" });
  Object.assign(jira.issues.get("ABC-2") ?? {}, { status: "Devam Ediyor" });
  const asked = (project: string) =>
    jira.requests.filter((r) => r.path === `/rest/api/3/project/${project}/statuses`).length;
  const { c, close } = await client();
  await connectJira(c);
  const frame = await c.next("state", (s) => s.state.jira.statuses.ABC !== undefined);
  expect(frame.state.jira.statuses).toEqual({
    ABC: [
      { name: "Yapılacaklar", category: "new" },
      { name: "Devam Ediyor", category: "indeterminate" },
      { name: "Tamam", category: "done" },
      { name: "İncelemede", category: "indeterminate" },
    ],
    XYZ: [{ name: "Done", category: "done" }],
  });
  expect(asked("ABC")).toBe(1);

  // Fresh and every issue's status known: not asked again.
  await c.request({ type: "jira_sync" });
  expect(asked("ABC")).toBe(1);
  // A status the list does not have: asked again.
  Object.assign(jira.issues.get("ABC-2") ?? {}, { status: "Engellendi", category: "indeterminate" });
  await c.request({ type: "jira_sync" });
  expect(asked("ABC")).toBe(2);
  expect(asked("XYZ")).toBe(1);
  // Kept in the settings row: a restarted service has them before its first sync.
  expect(JSON.stringify(db.getGatewayConfig("jira"))).toContain("İncelemede");
  expect(jiraWrites()).toHaveLength(0);
  close();
});

/** A scrum board and a kanban board on ABC, Turkish columns, a closed sprint, an active one, and a backlog. */
function sprintBoard() {
  const columns = [
    { name: "Yapılacaklar", statuses: ["Yapılacaklar"] },
    { name: "Devam Ediyor", statuses: ["Devam Ediyor"] },
    { name: "İncelemede", statuses: ["İncelemede"] },
    { name: "Tamam", statuses: ["Tamam"] },
  ];
  jira.boards.push(
    { id: 7, name: "ABC akış", type: "kanban", project: "ABC", columns },
    { id: 9, name: "ABC sprintleri", type: "scrum", project: "ABC", columns },
    { id: 12, name: "XYZ", type: "scrum", project: "XYZ", columns },
  );
  jira.sprints.push(
    { id: 1, boardId: 9, name: "Sprint 1", state: "closed" },
    {
      id: 2,
      boardId: 9,
      name: "Sprint 2",
      state: "active",
      startDate: "2026-12-01T09:00:00.000Z",
      endDate: "2026-12-14T17:00:00.000Z",
    },
    { id: 3, boardId: 9, name: "Sprint 3", state: "future" },
  );
  Object.assign(jira.issues.get("ABC-1") ?? {}, { status: "Yapılacaklar", sprint: 2 });
  Object.assign(jira.issues.get("ABC-2") ?? {}, { status: "Devam Ediyor", sprint: 2 });
  const toReview = {
    id: "21",
    name: "İncelemeye gönder",
    to: "İncelemede",
    category: "indeterminate",
  } as const;
  jira.add({
    id: "10004",
    key: "ABC-3",
    summary: "Someone else's review",
    status: "Devam Ediyor",
    category: "indeterminate",
    sprint: 2,
    assigned: false,
    otherAssignee: "Ayşe",
    transitions: [toReview],
  });
  jira.add({
    id: "10005",
    key: "ABC-4",
    summary: "Done last sprint",
    status: "Tamam",
    category: "done",
    sprint: 1,
  });
  jira.add({ id: "10006", key: "ABC-5", summary: "Mine, later", status: "Yapılacaklar", category: "new" });
  jira.add({
    id: "10007",
    key: "ABC-6",
    summary: "Someone's, later",
    status: "Yapılacaklar",
    category: "new",
    sprint: 3,
    assigned: false,
  });
}

test("the Jira page's board is the project's scrum board: its columns, the active sprint only, the backlog apart", async () => {
  sprintBoard();
  const { c, close } = await client();
  await connectJira(c);
  const tasks = await synced(c, ["ABC-1", "ABC-2", "ABC-4", "ABC-5"]);
  const keys = (issues: { key: string }[] | undefined) => issues?.map((issue) => issue.key).sort();

  const mine = await c.request({ type: "jira_board", mine: true });
  expect(mine).toMatchObject({ ok: true });
  const board = mine.jiraBoard;
  expect(board).toMatchObject({
    agile: true,
    projects: ["ABC", "XYZ"],
    project: "ABC",
    // The first scrum board, though a kanban board comes first.
    board: { id: 9, name: "ABC sprintleri", type: "scrum" },
    boards: [
      { id: 7, name: "ABC akış", type: "kanban" },
      { id: 9, name: "ABC sprintleri", type: "scrum" },
    ],
    sprints: [
      { id: 2, name: "Sprint 2", startDate: "2026-12-01T09:00:00.000Z", endDate: "2026-12-14T17:00:00.000Z" },
    ],
  });
  expect(board?.columns).toEqual(
    ["Yapılacaklar", "Devam Ediyor", "İncelemede", "Tamam"].map((name) => ({
      name,
      statusIds: [jira.statusId(name)],
    })),
  );
  // The closed sprint's issue and the backlog's never show; neither does someone else's while "only mine".
  expect(keys(board?.issues)).toEqual(["ABC-1", "ABC-2"]);
  expect(board?.issues.find((issue) => issue.key === "ABC-1")).toMatchObject({
    status: "Yapılacaklar",
    statusId: jira.statusId("Yapılacaklar"),
    mine: true,
    taskId: tasks.get("ABC-1")?.task.id,
  });

  // Everyone's: someone else's issue shows, read only (no task).
  const all = (await c.request({ type: "jira_board", mine: false })).jiraBoard;
  expect(keys(all?.issues)).toEqual(["ABC-1", "ABC-2", "ABC-3"]);
  const theirs = all?.issues.find((issue) => issue.key === "ABC-3");
  expect(theirs).toMatchObject({ mine: false, assignee: "Ayşe" });
  expect(theirs?.taskId).toBeUndefined();

  // The backlog: what is in no started sprint and not done, the owner's first.
  expect(keys((await c.request({ type: "jira_backlog", boardId: 9, mine: true })).jiraBacklog)).toEqual([
    "ABC-5",
  ]);
  expect(keys((await c.request({ type: "jira_backlog", boardId: 9, mine: false })).jiraBacklog)).toEqual([
    "ABC-5",
    "ABC-6",
  ]);

  // Another project names its own board.
  expect((await c.request({ type: "jira_board", project: "XYZ", mine: true })).jiraBoard).toMatchObject({
    project: "XYZ",
    board: { id: 12 },
    issues: [],
  });
  expect(jiraWrites()).toHaveLength(0);
  close();
});

test("a chosen kanban board shows its open issues, and a site without Jira Software says so", async () => {
  sprintBoard();
  const { c, close } = await client();
  await connectJira(c);
  await synced(c, ["ABC-1"]);
  expect(await c.request({ type: "jira_board_set", project: "ABC", boardId: 7 })).toMatchObject({ ok: true });
  expect(db.getGatewayConfig("jira")).toMatchObject({ boards: { ABC: 7 } });
  const before = jira.requests.length;
  const board = (await c.request({ type: "jira_board", project: "ABC", mine: true })).jiraBoard;
  expect(board).toMatchObject({ board: { id: 7, type: "kanban" }, sprints: [] });
  // Not done: the closed sprint's done issue stays out here too.
  expect(board?.issues.map((issue) => issue.key).sort()).toEqual(["ABC-1", "ABC-2", "ABC-5"]);
  const asked = jira.requests.slice(before).map((r) => r.path);
  expect(asked.some((path) => path.includes("/sprint"))).toBe(false);
  expect(asked.find((path) => path.startsWith("/rest/agile/1.0/board/7/issue"))).toContain(
    `jql=${encodeURIComponent("assignee = currentUser() AND (statusCategory != Done OR resolved >= -14d)")}`,
  );

  jira.agile = false;
  expect((await c.request({ type: "jira_board", mine: true })).jiraBoard).toMatchObject({
    agile: false,
    projects: ["ABC", "XYZ"],
    issues: [],
  });
  close();
});

test("an issue without a task opens, lists and applies its transitions by key, and stays without a task", async () => {
  sprintBoard();
  const { c, close } = await client();
  await connectJira(c);
  await synced(c, ["ABC-1"]);
  expect(await c.request({ type: "jira_issue", key: "ABC-3" })).toMatchObject({
    ok: true,
    jiraIssue: { key: "ABC-3", summary: "Someone else's review", assignee: "Ayşe" },
  });
  const listed = await c.request({ type: "jira_transitions", key: "ABC-3" });
  expect(listed.transitions).toEqual([
    {
      id: "21",
      name: "İncelemeye gönder",
      to: "İncelemede",
      toId: jira.statusId("İncelemede"),
      toCategory: "indeterminate",
    },
  ]);
  expect(await c.request({ type: "jira_transition", key: "ABC-3", transitionId: "21" })).toMatchObject({
    ok: true,
  });
  expect(jira.issues.get("ABC-3")?.status).toBe("İncelemede");
  expect(db.listJiraLinks().some((link) => link.jira.key === "ABC-3")).toBe(false);
  // One of them, never both or none.
  const id = db.listJiraLinks().find((link) => link.jira.key === "ABC-1")?.taskId as string;
  expect(await c.request({ type: "jira_transitions", taskId: id, key: "ABC-1" })).toMatchObject({
    ok: false,
    error: "Name the issue by its task or by its key.",
  });
  expect(await c.request({ type: "jira_issue" })).toMatchObject({ ok: false });
  close();
});

test("an issue's folder and repository are checked, kept in Vidar and never written to Jira", async () => {
  const { c, close } = await client();
  await connectJira(c);
  const taskId = (await synced(c, ["ABC-1"])).get("ABC-1")?.task.id as string;
  const repo = join(dir, "app");
  mkdirSync(repo);

  const missing = await c.request({ type: "jira_assign", taskId, folder: join(dir, "nope") });
  expect(missing).toMatchObject({ ok: false, error: `No folder at ${join(dir, "nope")}.` });
  const file = join(dir, "file.txt");
  writeFileSync(file, "");
  expect(await c.request({ type: "jira_assign", taskId, folder: file })).toMatchObject({ ok: false });
  expect(await c.request({ type: "jira_assign", taskId, repo: "not a repo" })).toMatchObject({
    ok: false,
    error: 'A GitHub repository is owner/name, e.g. octo/app; not "not a repo".',
  });

  // A repository the GitHub App does not reach is kept, with a warning.
  const set = await c.request({
    type: "jira_assign",
    taskId,
    folder: repo,
    repo: "git@github.com:Octo/App.git",
  });
  expect(set).toMatchObject({ ok: true });
  expect(set.text).toStartWith("Vidar's GitHub App is not installed on Octo/App");
  const assigned = await c.next("state", (s) =>
    s.state.tasks.some((t) => t.task.id === taskId && t.jiraAssignment?.repo === "Octo/App"),
  );
  const view = assigned.state.tasks.find((t) => t.task.id === taskId);
  expect(view?.task.cwd).toBe(realpathSync.native(repo));
  expect(view?.jiraAssignment).toEqual({ repo: "Octo/App" });
  // Jira's fields stay Jira's.
  expect(view?.task.title).toBe("Fix the login");

  // Only what is given changes; null clears.
  expect(await c.request({ type: "jira_assign", taskId, repo: null })).toMatchObject({ ok: true });
  expect(db.getJiraAssignment(taskId)).toBeUndefined();
  expect(db.getTask(taskId)?.task.cwd).toBe(realpathSync.native(repo));
  expect(await c.request({ type: "jira_assign", taskId, folder: null })).toMatchObject({ ok: true });
  expect(db.getTask(taskId)?.task.cwd).toBeUndefined();

  await c.request({
    type: "task_set",
    task: {
      id: "local",
      title: "Local",
      description: "",
      engine: "claude",
      status: "todo",
      priority: "normal",
      labels: [],
    },
  });
  expect(await c.request({ type: "jira_assign", taskId: "local", repo: "octo/app" })).toMatchObject({
    ok: false,
    error: "This task is not linked to a Jira issue.",
  });
  expect(jiraWrites()).toHaveLength(0);
  close();
});

test("a Jira task's run starts from the issue's brief; a local task's prompt stays its title and description", async () => {
  const issue = jira.issues.get("ABC-1");
  if (issue)
    issue.comments = [
      {
        id: "1",
        author: "Ayşe",
        authorId: "acc-other",
        created: "2026-11-21T08:00:00.000+0000",
        body: markdownToAdf("Safari 17 only."),
      },
    ];
  const { c, close } = await client();
  await connectJira(c);
  const tasks = await synced(c, ["ABC-1", "ABC-2"]);
  const login = tasks.get("ABC-1") as TaskView;
  // New Jira tasks take Claude Code without a local task to copy: the fake engine here.
  expect(login.task.engine).toBe("claude");
  await c.request({ type: "jira_assign", taskId: login.task.id, repo: "octo/app" });

  expect(await c.request({ type: "task_start", taskId: login.task.id })).toMatchObject({ ok: true });
  const prompt = starts[0]?.prompt ?? "";
  expect(prompt).toStartWith(
    `Jira issue ABC-1 is yours to work on: Fix the login\n${jira.url}/browse/ABC-1 · To Do · Bug · High`,
  );
  expect(prompt).toContain("The **login** fails.");
  expect(prompt).toContain("### Ayşe, 2026-11-21 08:00\nSafari 17 only.");
  expect(prompt).toContain("push the branch to octo/app");
  expect(prompt).toContain("Propose any comment in your answer; the owner posts it.");
  expect(prompt).not.toContain("jira_comment");

  await c.request({
    type: "task_set",
    task: {
      id: "local",
      title: "Local",
      description: "Do it",
      engine: "claude",
      status: "todo",
      priority: "normal",
      labels: [],
    },
  });
  expect(await c.request({ type: "task_start", taskId: "local" })).toMatchObject({ ok: true });
  expect(starts[1]?.prompt).toBe("Local\n\nDo it");

  // Jira out of reach: the brief says so and carries the last sync's description.
  await jira.stop();
  const docs = tasks.get("ABC-2") as TaskView;
  expect(await c.request({ type: "task_start", taskId: docs.task.id })).toMatchObject({ ok: true });
  expect(starts[2]?.prompt).toContain("Jira could not be read just now");
  expect(starts[2]?.prompt).toContain("Jira issue ABC-2 is yours to work on: Write the docs");
  close();
});

test("an issue handed to a chat or a bot gets its brief, shows its agent and approvals, and a deleted one as gone", async () => {
  const { c, close } = await client();
  await connectJira(c);
  const taskId = (await synced(c, ["ABC-1"])).get("ABC-1")?.task.id as string;
  const agentOf = async (check: (agent: NonNullable<TaskView["jiraAssignment"]>["agent"]) => boolean) =>
    (
      await c.next("state", (s) => {
        const view = s.state.tasks.find((t) => t.task.id === taskId);
        return check(view?.jiraAssignment?.agent);
      })
    ).state.tasks.find((t) => t.task.id === taskId);

  const chatId = (await c.request({ type: "chat_create", model: "fake/echo-1", text: "Hello" }))
    .createdId as string;
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.role === "assistant");
  // With Ask before writing to Jira on, the chat's comment on the issue waits for the owner, listed with the card.
  expect(await c.request({ type: "jira_set_ask", ask: true })).toMatchObject({ ok: true });
  model.script.push(
    scriptedAnswer(toolCallBlock("jira_comment", { key: "ABC-1", text: "Looking at it." }, { id: "d1" })),
    scriptedAnswer("Drafted."),
  );
  expect(await c.request({ type: "jira_hand", taskId, chatId })).toMatchObject({
    ok: true,
    createdId: chatId,
  });
  const inChat = await agentOf((agent) => agent?.kind === "chat" && agent.approvals.length === 1);
  expect(inChat?.jiraAssignment?.agent).toMatchObject({
    kind: "chat",
    id: chatId,
    title: "Hello",
    gone: false,
    approvals: [{ approvalId: "d1", tool: "jira_comment", summary: "Comment on ABC-1:\n\nLooking at it." }],
  });
  const sent =
    model.calls
      .at(-1)
      ?.context.messages.map((m) => JSON.stringify(m))
      .join("\n") ?? "";
  expect(sent).toContain("Jira issue ABC-1 is yours to work on: Fix the login");
  expect(sent).toContain("with jira_comment, jira_transition, jira_assign and jira_edit (key ABC-1)");
  await c.request({ type: "chat_answer", chatId, approvalId: "d1", allow: false });
  await c.next("chat_message", (m) => m.chatId === chatId && m.message.text === "Drafted.");
  expect(jiraWrites()).toHaveLength(0);

  // To a bot: the card becomes the bot's, and the bot wakes with the brief.
  const botId = (
    await c.request({
      type: "bot_create",
      bot: {
        name: "Coder",
        handle: "coder",
        role: "custom",
        job: "Code.",
        instructions: "",
        model: "fake/echo-1",
      },
    })
  ).createdId as string;
  const handed = await c.request({ type: "jira_hand", taskId, botId });
  expect(handed).toMatchObject({ ok: true });
  const byBot = await agentOf((agent) => agent?.kind === "bot");
  expect(byBot?.task.botId).toBe(botId);
  expect(byBot?.jiraAssignment?.agent).toMatchObject({ kind: "bot", id: botId, name: "@coder", gone: false });
  await c.next("chat_message", (m) => m.chatId === handed.createdId && m.message.role === "assistant");
  const woke =
    model.calls
      .at(-1)
      ?.context.messages.map((m) => JSON.stringify(m))
      .join("\n") ?? "";
  expect(woke).toContain("Jira issue ABC-1 is yours to work on");

  // A deleted bot shows as gone; taking the issue back forgets it and frees the card.
  await c.request({ type: "bot_remove", botId });
  expect((await agentOf((agent) => agent?.gone === true))?.jiraAssignment?.agent).toMatchObject({
    kind: "bot",
    gone: true,
  });
  expect(await c.request({ type: "jira_unhand", taskId })).toMatchObject({ ok: true });
  expect(db.getTask(taskId)?.task.botId).toBeUndefined();
  expect(db.getJiraAssignment(taskId)).toBeUndefined();

  // So does a deleted chat.
  await c.request({ type: "jira_hand", taskId, chatId });
  await c.request({ type: "chat_delete", chatId });
  expect((await agentOf((agent) => agent?.kind === "chat" && agent.gone))?.jiraAssignment?.agent).toEqual({
    kind: "chat",
    id: chatId,
    handedAt: expect.any(String),
    gone: true,
    title: "",
    approvals: [],
  });
  expect(await c.request({ type: "jira_hand", taskId, chatId })).toMatchObject({
    ok: false,
    error: "This chat no longer exists.",
  });
  expect(await c.request({ type: "jira_hand", taskId })).toMatchObject({
    ok: false,
    error: "Hand the issue to one bot or one chat.",
  });
  expect(jiraWrites()).toHaveLength(0);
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
