import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunStart } from "@vidar/engines";
import type { Schedule } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { Scheduler, type ScheduleWorld } from "./scheduler.ts";
import type { RunningService } from "./server.ts";
import { connect, type FakeModel, hello, startTestService } from "./testing.ts";
import type { CheckResult } from "./wake-check.ts";

let dir: string;
let db: ServiceDatabase;
let service: RunningService;
const model: FakeModel = { calls: [], script: [] };
/** Every engine start of the current test, resumes included. */
let starts: RunStart[] = [];

const serve = () => startTestService(db, dir, model, { starts }).service;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidar-schedules-"));
  // A file, not memory: one test restarts the service on the same database.
  db = openDatabase(join(dir, "vidar.db"));
  model.calls = [];
  starts = [];
  model.script = [];
  delete model.offered;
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

/** A computer with Vidar's engine ready and `anthropic/claude` offered, for schedulers built by hand. */
const vidarReady: ScheduleWorld = {
  engines: async () => [{ id: "vidar", label: "Vidar", ok: true }],
  models: async () => [{ ref: "anthropic/claude" }],
  defaultModel: async () => "anthropic/claude",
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

test("a run schedule keeps one conversation: each fire is its next message, a fire while it works is held", async () => {
  const client = await connect(service.port);
  client.send(hello);
  await client.request({ type: "schedule_set", schedule: { ...nightly, enabled: false } });
  const runId = (await client.request({ type: "schedule_run_now", scheduleId: "s1" })).createdId as string;
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");

  // Still on its turn: the fire is held, and nothing new starts or is sent.
  expect(await client.request({ type: "schedule_run_now", scheduleId: "s1" })).toMatchObject({
    ok: false,
    error: "The previous turn is still working.",
  });
  expect(db.listScheduleFires("s1", 10)[0]).toMatchObject({ status: "held" });
  // Busy runs are not removed either.
  expect(await client.request({ type: "run_remove", runIds: [runId] })).toMatchObject({
    ok: false,
    error: expect.stringContaining("still working"),
  });

  await client.request({ type: "run_answer", runId, approvalId: "a1", allow: true });
  await client.next("state", (s) =>
    Boolean(s.state.schedules[0]?.fires.some((f) => f.runId === runId && f.status === "ok")),
  );
  // The next fire goes on in the same run: its released engine resumes with the prompt.
  expect(await client.request({ type: "schedule_run_now", scheduleId: "s1" })).toMatchObject({
    ok: true,
    createdId: runId,
  });
  await client.next("state", (s) => s.state.runs[0]?.status === "waiting");
  await client.request({ type: "run_answer", runId, approvalId: "a2", allow: true });
  const done = await client.next(
    "state",
    (s) => s.state.schedules[0]?.fires.filter((f) => f.status === "ok").length === 2,
  );
  expect(done.state.runs).toHaveLength(1);
  expect(done.state.runs[0]).toMatchObject({ id: runId, scheduleId: "s1" });
  const prompts = db
    .listEvents(runId)
    .flatMap(({ event }) => (event.kind === "message" && event.role === "user" ? [event.text] : []));
  expect(prompts).toEqual(["Check the build", "Check the build"]);
  expect(starts.map((start) => [start.resume?.session, start.unattended])).toEqual([
    [undefined, true],
    [`session-${runId}`, true],
  ]);

  // A removed run is gone with its history; the next fire starts a new one.
  expect(await client.request({ type: "run_remove", runIds: [runId] })).toMatchObject({ ok: true });
  await client.next("state", (s) => s.state.runs.length === 0);
  expect(db.listEvents(runId)).toEqual([]);
  const next = await client.request({ type: "schedule_run_now", scheduleId: "s1" });
  expect(next).toMatchObject({ ok: true });
  expect(next.createdId).not.toBe(runId);
  expect(db.getRun(next.createdId as string)).toMatchObject({ scheduleId: "s1", unattended: true });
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

test("a run schedule for Vidar's agent that names no model runs on the newest version of what is offered", async () => {
  await service.stop();
  model.offered = ["echo-1", "echo-2"].map((id) => ({ ref: `fake/${id}`, provider: "fake", id, name: id }));
  service = startTestService(db, dir, model, { starts, vidarEngine: true }).service;
  const client = await connect(service.port);
  client.send(hello);
  const modelless: Schedule = {
    ...nightly,
    target: { kind: "run", engine: "vidar", prompt: "Follow the PR" },
  };
  expect(await client.request({ type: "schedule_set", schedule: modelless })).toMatchObject({ ok: true });
  const fired = await client.request({ type: "schedule_run_now", scheduleId: "s1" });
  expect(db.getRun(fired.createdId as string)).toMatchObject({
    engine: "vidar",
    scheduleId: "s1",
    model: "fake/echo-2",
    requestedModel: "fake/echo-2",
  });
  client.close();
});

test("with no model offered, a run schedule for Vidar's agent that names none is refused; one stored starts no run and turns off after three failures", async () => {
  await service.stop();
  service = startTestService(db, dir, model, { starts, vidarEngine: true }).service;
  const client = await connect(service.port);
  client.send(hello);
  const modelless: Schedule = {
    ...nightly,
    spec: "every 15 minutes",
    target: { kind: "run", engine: "vidar", prompt: "Follow the PR" },
  };
  expect(await client.request({ type: "schedule_set", schedule: modelless })).toMatchObject({
    ok: false,
    error: expect.stringContaining("needs a model"),
  });

  // Stored by an older service that did not check.
  db.saveSchedule({
    schedule: modelless,
    createdAt: new Date().toISOString(),
    nextFireAt: "2099-01-01T00:00:00.000Z",
  });
  // One stored without a model can still be turned off, and back on only with a model.
  expect(
    await client.request({ type: "schedule_set", schedule: { ...modelless, enabled: false } }),
  ).toMatchObject({ ok: true });
  db.saveSchedule({
    schedule: modelless,
    createdAt: new Date().toISOString(),
    nextFireAt: "2099-01-01T00:00:00.000Z",
  });
  for (let i = 0; i < 3; i++)
    expect(await client.request({ type: "schedule_run_now", scheduleId: "s1" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("needs a model"),
    });
  const off = (
    await client.next(
      "state",
      (s) => s.state.schedules[0]?.fires.length === 3 && s.state.schedules[0].schedule.enabled === false,
    )
  ).state;
  expect(off.runs).toEqual([]);
  expect(off.schedules[0]?.nextFireAt).toBeUndefined();
  expect(off.schedules[0]?.fires.map((f) => f.status)).toEqual(["failed", "failed", "failed"]);
  expect(off.schedules[0]?.fires[0]?.detail).toStartWith("Turned off after 3 failures in a row.");
  client.close();
});

test("preflight: Check lists what would fail, an enabled schedule that can only fail is refused, and a fire that fails it starts nothing", async () => {
  const client = await connect(service.port);
  client.send(hello);
  const gone = join(dir, "gone");
  const broken: Schedule = {
    ...nightly,
    target: { kind: "run", engine: "vidar", model: "anthropic/claude-x", cwd: gone, prompt: "Follow the PR" },
  };
  const checked = await client.request({ type: "schedule_check", schedule: broken });
  expect(checked.scheduleProblems).toEqual(["No anthropic account is set up.", `No folder at ${gone}.`]);
  expect(
    (
      await client.request({
        type: "schedule_check",
        schedule: { ...nightly, target: { ...nightly.target, engine: "omp" } },
      })
    ).scheduleProblems,
  ).toEqual(["The omp engine is not installed on this computer."]);
  expect((await client.request({ type: "schedule_check", schedule: nightly })).scheduleProblems).toEqual([]);
  expect(await client.request({ type: "schedule_set", schedule: broken })).toMatchObject({
    ok: false,
    error: `No anthropic account is set up. No folder at ${gone}.`,
  });

  // Stored by an older service that did not check: the fire fails before anything starts.
  const missingFolder: Schedule = { ...nightly, target: { ...nightly.target, cwd: gone } };
  db.saveSchedule({
    schedule: missingFolder,
    createdAt: new Date().toISOString(),
    nextFireAt: "2099-01-01T00:00:00.000Z",
  });
  expect(await client.request({ type: "schedule_run_now", scheduleId: "s1" })).toMatchObject({
    ok: false,
    error: `No folder at ${gone}.`,
  });
  expect(starts).toEqual([]);
  // Health shows it on Home, with the way to the schedule.
  const failed = (await client.next("state", (s) => s.state.health.length > 0)).state.health;
  expect(failed).toEqual([
    {
      id: "schedule:s1:failed",
      kind: "schedule",
      severity: "error",
      title: "Nightly check",
      detail: `No folder at ${gone}.`,
      at: expect.any(String),
      ref: { kind: "schedule", id: "s1" },
    },
  ]);
  // Dismissed, it stays away while the cause holds.
  expect(await client.request({ type: "health_dismiss", itemId: "schedule:s1:failed" })).toMatchObject({
    ok: true,
  });
  await client.next("state", (s) => s.state.health.length === 0);
  await client.request({ type: "schedule_run_now", scheduleId: "s1" });
  expect((await client.next("state", (s) => s.state.schedules[0]?.fires.length === 2)).state.health).toEqual(
    [],
  );

  // The folder is back: the next fire starts the run, and the item is gone for good.
  mkdirSync(gone);
  expect(await client.request({ type: "schedule_run_now", scheduleId: "s1" })).toMatchObject({ ok: true });
  expect(starts).toHaveLength(1);
  await client.next("state", (s) => s.state.schedules[0]?.fires[0]?.status === "started");
  // Failing again later shows again: the dismissal ended with the cause.
  rmSync(gone, { recursive: true, force: true });
  await client.request({ type: "schedule_run_now", scheduleId: "s1" });
  await client.next("state", (s) => s.state.health[0]?.id === "schedule:s1:failed");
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

test("a schedule with a check command starts nothing while it prints nothing new, and hands on what it prints", async () => {
  await service.stop();
  const launched: string[] = [];
  const ran: string[] = [];
  const results: CheckResult[] = [
    { quiet: true, failed: false, text: "NONE" },
    { quiet: false, failed: false, text: "NEW 1" },
    { quiet: false, failed: true, text: "The check command ended with exit code 1.\ngh: not logged in" },
    { quiet: true, failed: false, text: "NONE" },
  ];
  let changed = Promise.withResolvers<void>();
  const scheduler = new Scheduler(
    db,
    {
      startRun: (params) => {
        launched.push(params.prompt);
        return "run";
      },
      sendRun: () => {
        throw Error("unexpected send");
      },
      releaseRun: async () => {},
      createChat: () => "chat",
      sendChat: async () => {},
      startTask: () => ({ taskId: "t", runId: "r" }),
    },
    { changed: () => changed.resolve(), result: () => {} },
    vidarReady,
    async (check, cwd) => {
      ran.push(`${check.command} in ${cwd}`);
      return results.shift() as CheckResult;
    },
  );
  const schedule: Schedule = {
    ...nightly,
    spec: "every 30 minutes",
    target: {
      kind: "run",
      engine: "vidar",
      model: "anthropic/claude",
      cwd: dir,
      prompt: "Handle the new review comments",
    },
    check: { command: "python check.py", quiet: "^NONE" },
  };
  const before = new Date(Date.now() - 3 * 3_600_000).toISOString();
  /** The tick that reported `changed` ends within the same turn of the event loop: the next one may start. */
  const tickEnds = () => {
    const turn = Promise.withResolvers<void>();
    setImmediate(turn.resolve);
    return turn.promise;
  };
  /** Makes the schedule due and lets the timer's tick fire it. */
  const due = async () => {
    await tickEnds();
    changed = Promise.withResolvers<void>();
    db.saveSchedule({
      schedule,
      createdAt: before,
      lastFireAt: before,
      nextFireAt: new Date(Date.now() - 60_000).toISOString(),
    });
    scheduler.start();
    await changed.promise;
  };
  try {
    await expect(scheduler.set({ ...schedule, check: { command: "x", quiet: "(" } })).rejects.toThrow(
      "not a regular expression",
    );

    // Nothing new: no run, no fire, and the last fire stays the last one.
    await due();
    expect(ran).toEqual([`python check.py in ${realpathSync.native(dir)}`]);
    expect(launched).toEqual([]);
    expect(db.listScheduleFires("s1", 10)).toEqual([]);
    const row = db.listSchedules()[0];
    expect(row?.lastFireAt).toBe(before);
    expect(Date.parse(row?.nextFireAt ?? "")).toBeGreaterThan(Date.now());
    expect(scheduler.views()[0]?.quietAt).toBeDefined();

    // Something new: the run starts with what the command printed.
    await due();
    expect(launched).toEqual([
      "Handle the new review comments\n\nIts check (`python check.py`) printed:\nNEW 1",
    ]);
    expect(db.listScheduleFires("s1", 10).map((f) => f.status)).toEqual(["started"]);

    // A command that fails is a failed fire, and starts nothing.
    await due();
    expect(launched).toHaveLength(1);
    expect(db.listScheduleFires("s1", 1)[0]).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("gh: not logged in"),
    });

    // "Run now" starts even when the command finds nothing new.
    await tickEnds();
    expect(await scheduler.runNow("s1")).toBe("run");
    expect(launched[1]).toBe("Handle the new review comments");
  } finally {
    scheduler.stop();
  }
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
      sendRun: () => {
        throw Error("unexpected send");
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
    vidarReady,
  );
  db.accounts.upsert({
    id: "capacity",
    provider: "anthropic",
    kind: "oauth",
    label: "Capacity",
    order: 0,
    createdAt: new Date().toISOString(),
  });
  await scheduler.set({
    ...nightly,
    enabled: false,
    quotaReserve: 20,
    target: {
      kind: "run",
      engine: "vidar",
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
    engine: "vidar",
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
        sendRun: () => {
          throw Error("unexpected send");
        },
        releaseRun: async () => {},
        createChat: () => "chat",
        sendChat: async () => {},
        startTask: () => ({ taskId: "t", runId: "r" }),
      },
      { changed: () => changed.resolve(), result: () => {} },
      vidarReady,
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
