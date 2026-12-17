import { expect, test } from "bun:test";
import type { ChatSummary, RunSummary } from "@vidar/protocol";
import { foldList, type ListEntry, OLDER_MS, rowBar } from "./listFolds.ts";
import type { Session } from "./ui.tsx";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const chat = (id: string, fields: Partial<ChatSummary> = {}): Session => ({
  kind: "chat",
  item: {
    id,
    title: id,
    status: "idle",
    updatedAt: ago(60_000),
    pendingApprovals: [],
    pendingQuestions: [],
    ...fields,
  } as ChatSummary,
});

const run = (id: string, fields: Partial<RunSummary> = {}): Session => ({
  kind: "run",
  item: {
    id,
    title: id,
    engine: "vidar",
    status: "idle",
    updatedAt: ago(60_000),
    pendingApprovals: [],
    pendingQuestions: [],
    ...fields,
  } as RunSummary,
});

const ids = (entries: readonly ListEntry[]) =>
  entries.map((entry) => (entry.kind === "schedule" ? `schedule:${entry.scheduleId}` : entry.item.id));

test("failed runs leave the list for the failed fold, even a schedule's", () => {
  const folds = foldList(
    [run("r1", { status: "failed" }), chat("c1"), run("r2", { status: "failed", scheduleId: "s1" })],
    new Map(),
    NOW,
  );
  expect(ids(folds.entries)).toEqual(["c1"]);
  expect(folds.failed.map((r) => r.id)).toEqual(["r1", "r2"]);
  expect(rowBar(run("r3", { status: "failed" }))).toBe("fail");
});

test("a schedule's runs fold into one row at its newest run's place, named after the schedule", () => {
  const folds = foldList(
    [
      chat("c1"),
      run("r3", { scheduleId: "s1", status: "working" }),
      run("r2"),
      run("r1", { scheduleId: "s1" }),
      run("g1", { scheduleId: "gone" }),
    ],
    new Map([["s1", "Follow PR 12"]]),
    NOW,
  );
  expect(ids(folds.entries)).toEqual(["c1", "schedule:s1", "r2", "schedule:gone"]);
  const [, fold, , gone] = folds.entries;
  expect(fold).toMatchObject({ name: "Follow PR 12" });
  expect(fold?.kind === "schedule" && fold.runs.map((r) => r.id)).toEqual(["r3", "r1"]);
  // A schedule that was deleted goes by its newest run's title.
  expect(gone).toMatchObject({ name: "g1" });
});

test("what has not moved for two weeks goes under Older, unless pinned or waiting for you", () => {
  const old = ago(OLDER_MS + 60_000);
  const folds = foldList(
    [
      chat("fresh", { updatedAt: ago(OLDER_MS - 60_000) }),
      chat("old", { updatedAt: old }),
      chat("pinned", { updatedAt: old, pinned: true }),
      run("asks", { updatedAt: old, status: "waiting" }),
      run("old-run", { updatedAt: old }),
      run("s-old", { updatedAt: old, scheduleId: "s1" }),
      run("s-asks", { updatedAt: old, scheduleId: "s2" }),
      run("s-asks-older", {
        updatedAt: ago(OLDER_MS + 120_000),
        scheduleId: "s2",
        pendingQuestions: [{} as RunSummary["pendingQuestions"][number]],
      }),
    ],
    new Map(),
    NOW,
  );
  expect(ids(folds.entries)).toEqual(["fresh", "pinned", "asks", "schedule:s2"]);
  expect(ids(folds.older)).toEqual(["old", "old-run", "schedule:s1"]);
});
