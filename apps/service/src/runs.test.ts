import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine, RunStart } from "@vidar/engines";
import type { RunEvent, RunSummary } from "@vidar/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { HelperTracker } from "./helpers.ts";
import { RETRY_NOTE, RETRY_PROMPT, RunManager } from "./runs.ts";

/** One turn of the scripted engine: what it emits once a prompt reaches it. */
type Turn = (emit: (event: RunEvent) => void) => void;

let dir: string;
let db: ServiceDatabase;
let runs: RunManager;
let starts: RunStart[];
let sends: string[];
let turns: Turn[];
/** Called with each recorded event; `restingAfter` hooks in here. */
let onEvent: (event: RunEvent) => void;

/** Like Vidar's own engine: each start or follow-up plays the next scripted turn. */
const engine: Engine = {
  id: "vidar",
  label: "Scripted",
  available: async () => ({ ok: true, version: "test" }),
  start(run, sink) {
    starts.push(run);
    let stopped = false;
    const emit = (event: RunEvent) => {
      if (!stopped) sink.emit(event);
    };
    const next = () => {
      const turn = turns.shift();
      if (turn) queueMicrotask(() => turn(emit));
    };
    next();
    return {
      send: (text) => {
        sends.push(text);
        next();
      },
      answer: () => {},
      stop: async () => {
        stopped = true;
      },
    };
  },
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidar-runs-"));
  db = openDatabase(":memory:");
  starts = [];
  sends = [];
  turns = [];
  onEvent = () => {};
  runs = new RunManager(
    db,
    [engine],
    { event: (_runId, stored) => onEvent(stored.event), raw: () => {}, changed: () => {} },
    dir,
    () => false,
    undefined,
    // The retry goes out on the next timer tick: the tests wait for the run to rest, not for a delay.
    { retryAfterMs: 0 },
  );
});

afterEach(async () => {
  await runs.stopAll();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const summary = (runId: string): RunSummary => {
  const found = runs.summaries().find((run) => run.id === runId);
  if (!found) throw new Error("run not listed");
  return found;
};

/** Resolves with the run's summary once a turn ends at rest (a retry keeps it busy). */
function restingAfter(start: () => string): Promise<RunSummary> {
  const { promise, resolve } = Promise.withResolvers<RunSummary>();
  let runId = "";
  onEvent = (event) => {
    if (event.kind === "status" && ["idle", "failed"].includes(event.status))
      queueMicrotask(() => resolve(summary(runId)));
  };
  runId = start();
  return promise;
}

const failing =
  (message: string, status: "failed" | "idle"): Turn =>
  (emit) => {
    emit({ kind: "status", status: "working" });
    emit({ kind: "error", message });
    emit(status === "failed" ? { kind: "status", status, detail: message } : { kind: "status", status });
  };

const answering: Turn = (emit) => {
  emit({ kind: "status", status: "working" });
  emit({ kind: "message", role: "assistant", text: "done" });
  emit({ kind: "status", status: "idle" });
};

test("a transient failure is retried once; a second one in the same turn is not", async () => {
  // The first failure spends the engine: the retry resumes the run with a new one.
  turns = [failing("503 Service Unavailable", "failed"), failing("fetch failed: socket timed out", "idle")];
  let runId = "";
  const run = await restingAfter(() => {
    runId = runs.start({ engine: "vidar", prompt: "Build it" });
    return runId;
  });

  expect(starts.map((start) => start.prompt)).toEqual(["Build it", RETRY_PROMPT]);
  expect(starts[1]?.resume).toBeDefined();
  expect(run.status).toBe("idle");
  expect(run.failure).toEqual({ class: "timeout", message: "fetch failed: socket timed out", retries: 1 });
  const events = db.listEvents(runId).map((stored) => stored.event);
  // The retry shows on the timeline; the spent engine's `failed` does not end the turn.
  expect(events.filter((e) => e.kind === "status" && e.detail?.startsWith(RETRY_NOTE))).toHaveLength(1);
  expect(events.some((e) => e.kind === "status" && e.status === "failed")).toBe(false);

  // The next user turn starts without a failure and gets its own retry, on the same engine this time.
  turns = [failing("overloaded_error", "idle"), answering];
  const again = await restingAfter(() => {
    runs.send(runId, "Again");
    return runId;
  });
  expect(sends).toEqual(["Again", RETRY_PROMPT]);
  expect(again.status).toBe("idle");
  expect(again.failure).toBeUndefined();
});

test("an auth failure is never retried", async () => {
  turns = [failing("401 Unauthorized: invalid x-api-key", "failed")];
  const run = await restingAfter(() => runs.start({ engine: "vidar", prompt: "Build it" }));

  expect(starts).toHaveLength(1);
  expect(run.status).toBe("failed");
  expect(run.failure).toEqual({ class: "auth", message: "401 Unauthorized: invalid x-api-key", retries: 0 });
});

test("a failed turn writes one log line with its run, engine and class, without the prompt or the key", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    turns = [failing("401 Unauthorized: invalid x-api-key: sk-ant-api03-abcdefghijklmnop", "failed")];
    const run = await restingAfter(() => runs.start({ engine: "vidar", prompt: "Build the secret plan" }));

    const lines = logged.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.startsWith("failure "));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toStartWith(`failure kind=run id=${run.id} engine=vidar`);
    expect(lines[0]).toContain("class=auth");
    expect(lines[0]).toContain("401 Unauthorized");
    expect(lines[0]).not.toContain("sk-ant");
    expect(lines[0]).not.toContain("secret plan");
  } finally {
    logged.mockRestore();
  }
});

test("helpers appear on a task call and end on its result", async () => {
  const { promise: called, resolve: onCalled } = Promise.withResolvers<() => void>();
  turns = [
    (emit) => {
      emit({ kind: "status", status: "working" });
      emit({
        kind: "tool_call",
        callId: "c1",
        name: "task",
        input: {
          tasks: [
            { name: "find config", prompt: "…" },
            { name: "find config", prompt: "…" },
          ],
        },
      });
      // A helper's own events carry its name; they start no helper, and its errors are not the turn's.
      emit({ kind: "tool_call", callId: "find-config:x", name: "read", input: {}, agent: "find-config" });
      emit({ kind: "error", message: "find-config-2: The model call failed: boom" });
      onCalled(() => {
        emit({
          kind: "tool_result",
          callId: "c1",
          ok: true,
          output: "## find-config\nIt is in config.ts.\n\n## find-config-2\nThe helper failed: boom",
        });
        emit({ kind: "status", status: "idle" });
      });
    },
  ];
  let runId = "";
  const rest = restingAfter(() => {
    runId = runs.start({ engine: "vidar", prompt: "Look around" });
    return runId;
  });
  const finish = await called;
  expect(summary(runId).helpers).toEqual([
    { name: "find-config", status: "working", startedAt: expect.any(String) },
    { name: "find-config-2", status: "working", startedAt: expect.any(String) },
  ]);

  finish();
  const run = await rest;
  expect(run.helpers.map(({ name, status }) => ({ name, status }))).toEqual([
    { name: "find-config", status: "done" },
    { name: "find-config-2", status: "failed" },
  ]);
  expect(run.helpers.every((helper) => helper.endedAt !== undefined)).toBe(true);
  expect(run.failure).toBeUndefined();
});

test("finished helpers drop off the list after a while", async () => {
  const { promise: dropped, resolve } = Promise.withResolvers<void>();
  const helpers = new HelperTracker(resolve, 0);
  const at = new Date().toISOString();
  helpers.event({ kind: "tool_call", callId: "c1", name: "task", input: { tasks: [{ name: "a" }] } }, at);
  helpers.event({ kind: "tool_result", callId: "c1", ok: false, output: "Stopped." }, at);
  expect(helpers.list()).toMatchObject([{ name: "a", status: "failed" }]);
  await dropped;
  expect(helpers.list()).toEqual([]);
});
