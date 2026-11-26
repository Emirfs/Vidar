import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunStart } from "@cockpit/engines";
import type { AssistantMessage, CallRequest } from "@cockpit/llm";
import type { Schedule } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Scheduler } from "./scheduler.ts";
import type { RunningService } from "./server.ts";
import { connect, hello, startTestService } from "./testing.ts";

let dir: string;
let db: ServiceDatabase;
let service: RunningService;
const model: { calls: CallRequest[]; script: AssistantMessage[] } = { calls: [], script: [] };
/** Every engine start of the current test, resumes included. */
let starts: RunStart[] = [];

const serve = () => startTestService(db, dir, model, { starts }).service;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-schedules-"));
  // A file, not memory: one test restarts the service on the same database.
  db = openDatabase(join(dir, "cockpit.db"));
  model.calls = [];
  starts = [];
  model.script = [];
  service = serve();
});

afterEach(async () => {
  await service.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const nightly: Schedule = {
  id: "s1",
  name: "Nightly check",
  spec: "daily 03:00",
  target: { kind: "run", engine: "claude", prompt: "Check the build" },
  enabled: true,
};

test("a schedule is stored with its next fire time, and specs the service cannot read are refused", async () => {
  const client = await connect(service.port);
  client.send(hello);
  expect(
    await client.request({ type: "schedule_set", schedule: { ...nightly, spec: "sometimes" } }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("is not a schedule") });
  expect(
    await client.request({
      type: "schedule_set",
      schedule: { ...nightly, target: { kind: "chat", prompt: "Hi" } },
    }),
  ).toMatchObject({ ok: false, error: expect.stringContaining("model") });

  expect(await client.request({ type: "schedule_set", schedule: nightly })).toMatchObject({ ok: true });
  const view = (await client.next("state", (s) => s.state.schedules.length === 1)).state.schedules[0];
  expect(view).toMatchObject({ schedule: nightly, description: "Every day at 03:00", fires: [] });
  const next = new Date(view?.nextFireAt ?? "");
  expect(next.getTime()).toBeGreaterThan(Date.now());
  expect([next.getHours(), next.getMinutes()]).toEqual([3, 0]);

  // Off: no next time.
  await client.request({ type: "schedule_set", schedule: { ...nightly, enabled: false } });
  const off = (await client.next("state", (s) => s.state.schedules[0]?.schedule.enabled === false)).state;
  expect(off.schedules[0]?.nextFireAt).toBeUndefined();

  expect(await client.request({ type: "schedule_remove", scheduleId: "s1" })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.schedules.length === 0);
  client.close();
});

test("'Run now' starts the run, records the fire, and releases the run's engine after its turn", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.request({ type: "schedule_set", schedule: { ...nightly, enabled: false } });
  const ack = await client.request({ type: "schedule_run_now", scheduleId: "s1" });
  expect(ack.ok).toBe(true);
  const runId = ack.createdId;

  const started = await client.next(
    "state",
    (s) => s.state.runs[0]?.status === "waiting" && (s.state.schedules[0]?.fires.length ?? 0) > 0,
  );
  expect(started.state.runs[0]).toMatchObject({ id: runId, title: "Check the build" });
  const view = started.state.schedules[0];
  expect(view?.fires[0]).toMatchObject({ trigger: "manual", status: "started", runId });
  // Run now leaves an off schedule off.
  expect(view?.nextFireAt).toBeUndefined();

  await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
  // The turn's answer is the fire's result.
  const done = await client.next(
    "state",
    (s) => s.state.schedules[0]?.fires[0]?.status === "ok" && s.state.runs[0]?.status === "idle",
  );
  expect(done.state.schedules[0]?.fires[0]?.detail).toBe(`ok in ${realpathSync.native(dir)}`);
  // Its engine went right after the turn, so scheduled runs do not pile up, yet the run takes a follow-up.
  expect(await client.request({ type: "run_send", runId, text: "And now?" })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  expect(starts.map((start) => start.resume?.session)).toEqual([undefined, `session-${runId}`]);

  expect(await client.request({ type: "schedule_run_now", scheduleId: "gone" })).toMatchObject({ ok: false });
  client.close();
});

test("a chat schedule writes to its chat and keeps the answer", async () => {
  const client = await connect(service.port);
  client.send(hello);
  const chatId = (await client.request({ type: "chat_create", model: "fake/echo-1", text: "hello" }))
    .createdId;
  await client.next("state", (s) => s.state.chats[0]?.status === "idle");
  await client.request({
    type: "schedule_set",
    schedule: { ...nightly, target: { kind: "chat", chatId, prompt: "Daily summary" } },
  });
  expect(await client.request({ type: "schedule_run_now", scheduleId: "s1" })).toMatchObject({
    ok: true,
    createdId: chatId,
  });
  const done = await client.next("state", (s) => s.state.schedules[0]?.fires[0]?.status === "ok");
  expect(done.state.schedules[0]?.fires[0]).toMatchObject({ chatId, detail: "echo: Daily summary (3)" });
  client.close();
});

test("a fire missed while the service was down fires exactly once at start", async () => {
  await service.stop();
  const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000).toISOString();
  db.saveSchedule({
    schedule: { ...nightly, spec: "every 30 minutes" },
    createdAt: threeHoursAgo,
    lastFireAt: threeHoursAgo,
    nextFireAt: new Date(Date.now() - 150 * 60_000).toISOString(),
  });

  service = serve();
  const client = await connect(service.port);
  client.send(hello);
  const fired = await client.next("state", (s) => (s.state.schedules[0]?.fires.length ?? 0) > 0);
  const view = fired.state.schedules[0];
  expect(view?.fires).toHaveLength(1);
  expect(view?.fires[0]).toMatchObject({ trigger: "missed", status: "started" });
  // The next time counts from now, not from the missed one.
  const next = Date.parse(view?.nextFireAt ?? "");
  expect(next).toBeGreaterThan(Date.now() + 29 * 60_000);

  // The missed half-hours are not made up: one run, one fire.
  expect(db.listRuns(10)).toHaveLength(1);
  expect(db.listScheduleFires("s1", 10)).toHaveLength(1);
  client.close();
});

test("restarting after an old work slot advances its due time without launching a catch-up model call", async () => {
  await service.stop();
  const old = "2020-01-06T09:00:00.000Z";
  db.saveSchedule({
    schedule: { ...nightly, spec: "workdays 09:00-18:00 UTC" },
    createdAt: old,
    nextFireAt: old,
  });
  service = serve();
  const client = await connect(service.port);
  client.send(hello);
  const view = (await client.next("state")).state.schedules[0];
  expect(Date.parse(view?.nextFireAt ?? "")).toBeGreaterThan(Date.now());
  expect(starts).toEqual([]);
  expect(model.calls).toEqual([]);
  client.close();
});

test("quota-paced work holds unknown or over-budget capacity without dispatch and resumes with fresh headroom", async () => {
  await service.stop();
  const launched: string[] = [];
  const scheduler = new Scheduler(
    db,
    {
      startRun: (params) => {
        launched.push(params.prompt);
        return "local-run";
      },
      releaseRun: async () => {},
      createChat: () => {
        throw Error("unexpected chat");
      },
      sendChat: async () => {
        throw Error("unexpected chat");
      },
      startTask: () => {
        throw Error("unexpected task");
      },
    },
    { changed: () => {}, result: () => {} },
  );
  db.accounts.upsert({
    id: "capacity",
    provider: "anthropic",
    kind: "oauth",
    label: "Capacity",
    order: 0,
    createdAt: new Date().toISOString(),
  });
  scheduler.set({
    ...nightly,
    enabled: false,
    quotaReserve: 20,
    target: {
      kind: "run",
      engine: "cockpit",
      model: "anthropic/claude",
      accountId: "capacity",
      prompt: "Release review",
    },
  });
  await expect(scheduler.runNow("s1")).rejects.toThrow("unknown");
  const snapshot = (use: number) => ({
    observedAt: new Date().toISOString(),
    windows: [
      { minutes: 10080, usedPercent: use, resetAt: new Date(Date.now() + 3.5 * 86400000).toISOString() },
      { minutes: 300, usedPercent: 10, resetAt: new Date(Date.now() + 3600000).toISOString() },
    ],
  });
  db.accounts.recordQuota?.("capacity", snapshot(45));
  await expect(scheduler.runNow("s1")).rejects.toThrow("projects 90%");
  expect(launched).toEqual([]);
  expect(db.listScheduleFires("s1", 10).map((f) => f.status)).toEqual(["held", "held"]);
  db.accounts.recordQuota?.("capacity", snapshot(20));
  expect(await scheduler.runNow("s1")).toBe("local-run");
  expect(launched).toEqual(["Release review"]);
  scheduler.stop();
});

test("a work slot held by an exhausted five-hour window retries just after the reported reset, inside working hours only", async () => {
  await service.stop();
  db.accounts.upsert({
    id: "capacity",
    provider: "anthropic",
    kind: "oauth",
    label: "Capacity",
    order: 0,
    createdAt: "2026-11-01T00:00:00.000Z",
  });
  const target = {
    kind: "run",
    engine: "cockpit",
    model: "anthropic/claude",
    accountId: "capacity",
    prompt: "Release review",
  } as const;
  /** Fires the slot due at `slot` 30 s late, with the five-hour window exhausted until `shortReset`. */
  const retryAfter = async (slot: string, shortReset: string) => {
    const now = new Date(Date.parse(slot) + 30_000);
    setSystemTime(now);
    db.accounts.recordQuota?.("capacity", {
      observedAt: now.toISOString(),
      windows: [
        { minutes: 10080, usedPercent: 20, resetAt: "2026-11-27T21:00:00.000Z" },
        { minutes: 300, usedPercent: 100, resetAt: shortReset },
      ],
    });
    db.saveSchedule({
      schedule: { ...nightly, spec: "workdays 09:00-18:00 UTC", quotaReserve: 20, target },
      createdAt: now.toISOString(),
      nextFireAt: slot,
    });
    const launched: string[] = [];
    const changed = Promise.withResolvers<void>();
    const scheduler = new Scheduler(
      db,
      {
        startRun: (params) => {
          launched.push(params.prompt);
          return "run";
        },
        releaseRun: async () => {},
        createChat: () => "chat",
        sendChat: async () => {},
        startTask: () => ({ taskId: "t", runId: "r" }),
      },
      { changed: () => changed.resolve(), result: () => {} },
    );
    scheduler.start();
    await changed.promise;
    scheduler.stop();
    expect(launched).toEqual([]);
    const fire = db.listScheduleFires("s1", 1)[0];
    expect(fire?.status).toBe("held");
    return { next: db.listSchedules()[0]?.nextFireAt, detail: fire?.detail };
  };
  try {
    // Tuesday's 09:00 slot, reset at 11:30: back at 11:31, before the 14:00 slot.
    expect(await retryAfter("2026-11-24T09:00:00.000Z", "2026-11-24T11:30:00.000Z")).toEqual({
      next: "2026-11-24T11:31:00.000Z",
      detail:
        "The reported short window is exhausted. Retrying at 2026-11-24T11:31:00.000Z, after the reported reset.",
    });
    // A reset after the next slot changes nothing: the 14:00 slot comes first.
    expect((await retryAfter("2026-11-24T09:00:00.000Z", "2026-11-24T14:30:00.000Z")).next).toBe(
      "2026-11-24T14:00:00.000Z",
    );
    // The 14:00 slot with a reset at 18:30 (after closing): no evening retry, Wednesday's 09:00 stands.
    expect(await retryAfter("2026-11-24T14:00:00.000Z", "2026-11-24T18:30:00.000Z")).toEqual({
      next: "2026-11-25T09:00:00.000Z",
      detail: "The reported short window is exhausted.",
    });
  } finally {
    setSystemTime();
  }
});
