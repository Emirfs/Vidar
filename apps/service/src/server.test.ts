import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine, RunSink } from "@cockpit/engines";
import { PROTOCOL_VERSION, type ServiceMessage } from "@cockpit/protocol";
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

let dir: string;
let db: ServiceDatabase;
let service: RunningService;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-service-"));
  db = openDatabase(":memory:");
  service = startService({ port: 0, db, version: "0.0.0-test", engines: [fakeEngine()], projectRoots: [] });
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
        if (index >= 0) return inbox.splice(index, 1)[0] as Extract<ServiceMessage, { type: T }>;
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
    status: { serviceVersion: "0.0.0-test", clients: 1, database: { schemaVersion: 2, workspaces: 1 } },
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

test("runs that were live when the service stopped come back as interrupted", () => {
  const path = join(dir, "cockpit.db");
  const first = openDatabase(path);
  first.addProject({ id: "p", name: "p", path: dir, addedAt: new Date().toISOString() });
  const now = new Date().toISOString();
  first.insertRun({
    id: "r",
    projectId: "p",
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
