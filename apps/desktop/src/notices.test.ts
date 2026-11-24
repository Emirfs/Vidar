import { expect, test } from "bun:test";
import type { ChatMessage, ChatSummary, RunSummary, WorkspaceState } from "@cockpit/protocol";
import { noticesBetween, statusesOf } from "./notices.ts";

const chat = (id: string, status: ChatSummary["status"], extra: Partial<ChatSummary> = {}) =>
  ({
    id,
    title: `Chat ${id}`,
    status,
    ownerUserId: "me",
    pendingApprovals: [],
    pendingQuestions: [],
    ...extra,
  }) as ChatSummary;

const run = (id: string, status: RunSummary["status"], extra: Partial<RunSummary> = {}) =>
  ({
    id,
    title: `Run ${id}`,
    status,
    ownerUserId: "me",
    pendingApprovals: [],
    pendingQuestions: [],
    ...extra,
  }) as RunSummary;

const state = (chats: ChatSummary[], runs: RunSummary[]) =>
  ({ team: { me: { userId: "me" } }, chats, runs }) as unknown as WorkspaceState;

const message = (seq: number, role: ChatMessage["role"], text: string): ChatMessage => ({
  seq,
  at: "2026-11-24T10:00:00.000Z",
  role,
  text,
});

test("one notice per change of status, none for the first snapshot or for others' conversations", () => {
  const first = state(
    [chat("a", "working")],
    [run("r", "working"), run("x", "working", { ownerUserId: "someone" })],
  );
  expect(noticesBetween(undefined, first, new Map())).toEqual([]);

  const approval = { approvalId: "1", tool: "shell", summary: "bun test" };
  const waiting = state(
    [chat("a", "working")],
    [run("r", "waiting", { pendingApprovals: [approval] }), run("x", "waiting", { ownerUserId: "someone" })],
  );
  expect(noticesBetween(statusesOf(first), waiting, new Map())).toEqual([
    {
      event: "waiting",
      title: "Run r",
      body: "Needs your approval: shell, bun test",
      view: { page: "run", runId: "r" },
    },
  ]);
  // A later snapshot with the same statuses (new tokens, another approval) says nothing again.
  expect(noticesBetween(statusesOf(waiting), waiting, new Map())).toEqual([]);
});

test("a run finishes only after working; stopping or losing it is no notice; an error ends it failed", () => {
  const before = statusesOf(state([], [run("a", "working"), run("b", "working"), run("c", "waiting")]));
  const after = state(
    [],
    [run("a", "idle"), run("b", "cancelled"), run("c", "interrupted"), run("new", "idle")],
  );
  expect(noticesBetween(before, after, new Map()).map((n) => [n.event, n.title])).toEqual([
    ["finished", "Run a"],
  ]);

  const failure = { class: "limit", message: "429 Too Many Requests", retries: 0 } as const;
  // Failed outright, or idle with the error as its last word: both are a failure.
  const failed = state([], [run("a", "failed", { failure }), run("b", "idle", { failure })]);
  expect(noticesBetween(before, failed, new Map()).map((n) => [n.event, n.body])).toEqual([
    ["failed", "Failed: 429 Too Many Requests"],
    ["failed", "Failed: 429 Too Many Requests"],
  ]);
});

test("an opened chat tells a failed turn from an answered one; an unopened one counts as answered", () => {
  const before = statusesOf(state([chat("a", "working"), chat("b", "working"), chat("c", "working")], []));
  const after = state([chat("a", "idle"), chat("b", "idle"), chat("c", "idle")], []);
  const messages = new Map([
    [
      "a",
      [
        message(1, "user", "hi"),
        message(2, "assistant", "Partial"),
        message(3, "error", "Every account is limited"),
      ],
    ],
    // The error belongs to an earlier turn: this one was answered.
    [
      "b",
      [
        message(1, "error", "old failure"),
        message(2, "user", "again"),
        message(3, "assistant", "Done.\n\nAll good"),
      ],
    ],
  ]);
  expect(noticesBetween(before, after, messages).map((n) => [n.event, n.body])).toEqual([
    ["failed", "Failed: Every account is limited"],
    ["finished", "Done. All good"],
    ["finished", "Answered."],
  ]);
});
