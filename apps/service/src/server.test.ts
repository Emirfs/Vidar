import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine, RunSink } from "@cockpit/engines";
import type { Account, AssistantMessage, Llm, ModelCall } from "@cockpit/llm";
import { type Layout, PROTOCOL_VERSION, type ServiceMessage } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { type RunningService, startService } from "./server.ts";

/**
 * A scripted engine: every prompt asks for one approval, then answers "ok" after it is granted.
 * Lets the tests drive the full run lifecycle without a real agent.
 */
function fakeEngine(): Engine {
  return {
    id: "claude",
    label: "Fake",
    available: async () => ({ ok: true, version: "test" }),
    start(run, sink: RunSink) {
      let turn = 0;
      const ask = () => {
        turn++;
        sink.emit({ kind: "status", status: "working" });
        sink.emit({ kind: "approval", approvalId: `a${turn}`, tool: "Bash", summary: "echo hi", input: {} });
        sink.emit({ kind: "status", status: "waiting" });
      };
      queueMicrotask(() => {
        sink.emit({ kind: "status", status: "starting" });
        ask();
      });
      return {
        send: () => ask(),
        answer: (approvalId, decision) => {
          sink.emit({ kind: "approval_resolved", approvalId, allowed: decision.allow });
          sink.emit({
            kind: "message",
            role: "assistant",
            text: decision.allow ? `ok in ${run.cwd}` : "denied",
          });
          sink.emit({
            kind: "usage",
            model: "fake-1",
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0.01,
            costIsEstimate: true,
          });
          sink.emit({ kind: "status", status: "idle" });
        },
        stop: async () => sink.emit({ kind: "status", status: "done" }),
      };
    },
  };
}

/**
 * Accounts without a real provider. `login` asks for one code and creates an account from the
 * answer, so the tests can drive a full login round trip through the WebSocket. `call` answers
 * every chat with "echo: <last user message> (<messages sent>)".
 */
function fakeLlm(): Llm {
  const accounts: Account[] = [];
  const unsupported = () => {
    throw new Error("not used in these tests");
  };
  return {
    providers: () => [{ id: "anthropic", name: "Anthropic", methods: ["api_key", "oauth"] }],
    accounts: () => accounts,
    models: async () => [],
    addApiKey: unsupported,
    addLocal: unsupported,
    async login(params, interaction) {
      interaction.notify({ type: "auth_url", url: "https://example.com/authorize" });
      const code = await interaction.prompt({ type: "manual_code", message: "Paste the code" });
      if (code !== "good") throw new Error("That code was rejected.");
      const account: Account = {
        id: `acc-${accounts.length + 1}`,
        provider: params.provider,
        label: params.label,
        kind: "oauth",
        order: accounts.length,
        createdAt: new Date().toISOString(),
      };
      accounts.push(account);
      return account;
    },
    remove: async () => {},
    reorder: () => {},
    setRotation: () => {},
    rotation: () => "failover",
    call(request): ModelCall {
      const last = request.context.messages.at(-1);
      const text = `echo: ${typeof last?.content === "string" ? last.content : ""} (${request.context.messages.length})`;
      const message: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text }],
        api: "openai-completions",
        provider: "fake",
        model: "echo-1",
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
      return {
        events: (async function* () {})(),
        result: async () => message,
        account: () => undefined,
      };
    },
  };
}

let dir: string;
let db: ServiceDatabase;
let service: RunningService;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-service-"));
  db = openDatabase(":memory:");
  service = startService({
    port: 0,
    db,
    version: "0.0.0-test",
    engines: [fakeEngine()],
    projectRoots: [],
    llm: fakeLlm(),
    homeDir: dir,
  });
});

afterEach(async () => {
  await service.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A test client that queues every frame so assertions can await the next one of a given type. */
async function connect() {
  const socket = new WebSocket(`ws://127.0.0.1:${service.port}`);
  const inbox: ServiceMessage[] = [];
  let wake: (() => void) | undefined;
  socket.addEventListener("message", (event) => {
    inbox.push(JSON.parse(String(event.data)) as ServiceMessage);
    wake?.();
  });
  const closed = Promise.withResolvers<number>();
  socket.addEventListener("close", (event) => closed.resolve(event.code));
  const opened = Promise.withResolvers<void>();
  socket.addEventListener("open", () => opened.resolve());
  await opened.promise;
  let nextId = 0;
  const client = {
    send: (frame: unknown) => socket.send(typeof frame === "string" ? frame : JSON.stringify(frame)),
    /** Resolves with the next queued frame of `type` that matches `where`, dropping earlier frames of that type. */
    async next<T extends ServiceMessage["type"]>(
      type: T,
      where: (m: Extract<ServiceMessage, { type: T }>) => boolean = () => true,
    ): Promise<Extract<ServiceMessage, { type: T }>> {
      for (;;) {
        const index = inbox.findIndex(
          (m) => m.type === type && where(m as Extract<ServiceMessage, { type: T }>),
        );
        if (index >= 0) {
          const found = inbox[index] as Extract<ServiceMessage, { type: T }>;
          // Earlier frames of this type are stale by now: a later wait must not match them.
          for (let i = index; i >= 0; i--) if (inbox[i]?.type === type) inbox.splice(i, 1);
          return found;
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        wake = resolve;
        await promise;
      }
    },
    /** Sends a request and returns its ack. */
    async request(frame: Record<string, unknown>) {
      const id = String(++nextId);
      client.send({ ...frame, id });
      return client.next("ack", (a) => a.id === id);
    },
    close: () => socket.close(),
    closed: closed.promise,
  };
  return client;
}

const hello = { type: "hello", protocolVersion: PROTOCOL_VERSION, client: "web" };

test("hello is answered with welcome and the workspace state", async () => {
  const client = await connect();
  client.send(hello);
  expect(await client.next("welcome")).toMatchObject({
    protocolVersion: PROTOCOL_VERSION,
    status: { serviceVersion: "0.0.0-test", clients: 1, database: { schemaVersion: 6, workspaces: 1 } },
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

test("requests before hello and malformed frames get errors, not silence", async () => {
  const client = await connect();
  client.send({ type: "ping", id: "1" });
  expect(await client.next("error")).toMatchObject({ code: "not_greeted" });
  client.send("{not json");
  expect(await client.next("error")).toMatchObject({ code: "bad_frame" });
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

  expect(await client.request({ type: "run_send", runId, text: "too early" })).toMatchObject({ ok: false });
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
    error: "This approval was already answered.",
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
  expect(history.events[6]?.event).toEqual({ kind: "message", role: "assistant", text: `ok in ${dir}` });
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

test("runs that were live when the service stopped come back as interrupted", () => {
  const path = join(dir, "cockpit.db");
  const first = openDatabase(path);
  const now = new Date().toISOString();
  first.insertRun({
    id: "r",
    cwd: dir,
    engine: "claude",
    title: "t",
    status: "working",
    createdAt: now,
    updatedAt: now,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    costIsEstimate: false,
  });
  first.close();

  const reopened = openDatabase(path);
  expect(reopened.interruptLiveRuns(new Date().toISOString())).toEqual(["r"]);
  expect(reopened.listRuns(10)[0]?.status).toBe("interrupted");
  expect(reopened.listEvents("r").at(-1)?.event).toMatchObject({ kind: "status", status: "interrupted" });
  reopened.close();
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

test("a chat answers, continues with its whole history, survives reopening, and can be renamed and deleted", async () => {
  const client = await connect();
  client.send(hello);
  expect(await client.request({ type: "chat_create", model: "not a ref", text: "hi" })).toMatchObject({
    ok: false,
  });
  const created = await client.request({ type: "chat_create", model: "fake/echo-1", text: "Hello\nmore" });
  const chatId = created.createdId;
  expect(created.ok).toBe(true);

  expect((await client.next("chat_message", (m) => m.message.role === "assistant")).message).toMatchObject({
    seq: 2,
    text: "echo: Hello\nmore (1)",
    model: "fake/echo-1",
  });
  const idle = await client.next("state", (s) => s.state.chats[0]?.status === "idle");
  expect(idle.state.chats[0]).toMatchObject({ id: chatId, title: "Hello", inputTokens: 10, costUsd: 0.01 });

  expect(await client.request({ type: "chat_send", chatId, text: "again" })).toMatchObject({ ok: true });
  // The second call carried the first question, its answer and the new message.
  expect((await client.next("chat_message", (m) => m.message.seq === 4)).message.text).toBe(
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
          b: { kind: "pane", id: "p2", view: { page: "runs" } },
        },
      },
    ],
  };
  expect(await first.request({ type: "layout_set", layout })).toMatchObject({ ok: true });
  expect((await second.next("state", (s) => s.state.layout !== undefined)).state.layout).toEqual(layout);

  // A ratio outside 0.1–0.9 is rejected before it reaches the database.
  const broken: unknown = JSON.parse(JSON.stringify(layout).replace('"ratio":0.4', '"ratio":2'));
  first.send({ type: "layout_set", id: "bad", layout: broken });
  expect(await first.next("error")).toMatchObject({ code: "bad_frame" });
  first.close();
  second.close();

  // The next service on the same database serves it to new windows.
  await service.stop();
  service = startService({
    port: 0,
    db,
    version: "0.0.0-test",
    engines: [fakeEngine()],
    projectRoots: [],
    llm: fakeLlm(),
    homeDir: dir,
  });
  const later = await connect();
  later.send(hello);
  expect((await later.next("state")).state.layout).toEqual(layout);
  later.close();
});
