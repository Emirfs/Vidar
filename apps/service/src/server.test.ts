import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine, RunSink } from "@cockpit/engines";
import type { Account, AssistantMessage, CallRequest, Llm, ModelCall } from "@cockpit/llm";
import { scriptedAnswer, textBlock, toolCallBlock } from "@cockpit/llm/testing";
import { type Layout, PROTOCOL_VERSION, type ServiceMessage } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Ledger } from "./ledger.ts";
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
 * A scripted engine with questions and checkpoints, like cockpit's own: it asks one question, and the
 * answer ends the turn with a checkpoint that `undo` can take back once.
 */
function askingEngine(): Engine {
  return {
    id: "cockpit",
    label: "Fake cockpit",
    available: async () => ({ ok: true }),
    start(_run, sink: RunSink) {
      let undone = false;
      queueMicrotask(() => {
        sink.emit({ kind: "status", status: "starting" });
        sink.emit({ kind: "status", status: "working" });
        sink.emit({ kind: "status", status: "waiting" });
        sink.emit({
          kind: "question",
          questionId: "q1",
          question: "Which one?",
          options: ["A", "B"],
          allowText: false,
        });
      });
      return {
        send: () => {},
        answer: () => {},
        reply: (questionId, answer) => {
          sink.emit({ kind: "question_answered", questionId, answer });
          sink.emit({ kind: "status", status: "working" });
          sink.emit({
            kind: "checkpoint",
            checkpointId: "cp1",
            turn: 1,
            files: [{ path: "a.txt", change: "modified" }],
          });
          sink.emit({ kind: "status", status: "idle" });
        },
        undo: async (checkpointId) => {
          if (checkpointId !== "cp1" || undone) throw new Error("These changes were already undone.");
          undone = true;
          sink.emit({ kind: "checkpoint_undone", checkpointId });
        },
        stop: async () => sink.emit({ kind: "status", status: "done" }),
      };
    },
  };
}

/**
 * Accounts without a real provider. `login` asks for one code and creates an account from the
 * answer, so the tests can drive a full login round trip through the WebSocket. `call` answers with
 * the next message queued in `script`, else with "echo: <last user message> (<messages sent>)".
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
    price: () => undefined,
    call(request): ModelCall {
      calls.push(request);
      const last = request.context.messages.at(-1);
      const text = `echo: ${typeof last?.content === "string" ? last.content : ""} (${request.context.messages.length})`;
      const message: AssistantMessage = script.shift() ?? {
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
let ledger: Ledger;
/** Every call that reached the accounts, after the ledger's budget checks. */
let calls: CallRequest[];
/** Answers the model gives before it falls back to echoing. */
let script: AssistantMessage[];

/** A service on the test database whose ledger reads logs from `dir/claude` and `dir/omp`. */
function serve(): RunningService {
  const accounts = fakeLlm();
  ledger = new Ledger(db, accounts, [
    { kind: "claude-code", root: join(dir, "claude") },
    { kind: "omp", root: join(dir, "omp") },
  ]);
  return startService({
    port: 0,
    db,
    version: "0.0.0-test",
    engines: [fakeEngine(), askingEngine()],
    projectRoots: [],
    llm: ledger.meter(accounts),
    homeDir: dir,
    ledger,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-service-"));
  db = openDatabase(":memory:");
  calls = [];
  script = [];
  service = serve();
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
    status: { serviceVersion: "0.0.0-test", clients: 1, database: { schemaVersion: 8, workspaces: 1 } },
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

test("a run's question is answered once, and its checkpoint is undone only when the turn is over", async () => {
  const client = await connect();
  client.send(hello);
  const runId = (await client.request({ type: "run_start", engine: "cockpit", prompt: "Pick" })).createdId;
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
  ).toMatchObject({ ok: false, error: "This question was already answered." });

  expect(await client.request({ type: "run_undo", runId, checkpointId: "cp1" })).toMatchObject({ ok: true });
  expect((await client.next("run_event", (e) => e.event.kind === "checkpoint_undone")).event).toEqual({
    kind: "checkpoint_undone",
    checkpointId: "cp1",
  });
  expect(await client.request({ type: "run_undo", runId, checkpointId: "cp1" })).toMatchObject({
    ok: false,
    error: "These changes were already undone.",
  });

  // Engines without checkpoints say so instead of failing silently.
  const other = (await client.request({ type: "run_start", engine: "claude", prompt: "Hi" })).createdId;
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
  expect(calls.at(-1)?.context.systemPrompt).toContain(realpathSync.native(folder));
  later.close();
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
  service = serve();
  const later = await connect();
  later.send(hello);
  expect((await later.next("state")).state.layout).toEqual(layout);
  later.close();
});

test("chat calls are counted in the ledger, and full budgets block or fall back", async () => {
  const client = await connect();
  client.send(hello);
  const today = new Date().toLocaleDateString("sv");
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", text: "one" })).createdId;
  await client.next("state", (s) => s.state.spendToday.billedUsd > 0);

  client.send({ type: "ledger_query", id: "q", from: today, to: today });
  const { report } = await client.next("ledger_report");
  expect(report.rows).toEqual([
    expect.objectContaining({
      source: "chat",
      provider: "fake",
      model: "echo-1",
      calls: 1,
      inputTokens: 10,
      billedUsd: 0.01,
    }),
  ]);
  expect(report.days).toEqual([{ day: today, billedUsd: 0.01, estimatedUsd: 0, tokens: 15 }]);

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
  const today = new Date().toLocaleDateString("sv");
  client.send({ type: "ledger_query", id: "q", from: today, to: today });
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
