import { expect, test } from "bun:test";
import type { RunSummary, TaskView } from "@vidar/protocol";
import { boardColumns, issueApprovals, placeIssues } from "./jiraBoard.ts";

test("a board's issues go to the column holding their status id, in the board's order; unmapped ones stay off", () => {
  const columns = [
    { name: "Yapılacaklar", statusIds: ["1", "5"] },
    { name: "Devam Ediyor", statusIds: ["2"] },
    { name: "İncelemede", statusIds: ["3"] },
    { name: "Tamam", statusIds: ["4"] },
  ];
  const issues = [
    { key: "ABC-1", statusId: "2" },
    { key: "ABC-2", statusId: "5" },
    { key: "ABC-3", statusId: "1" },
    // A status no column holds ("Engellendi" on a board that never mapped it).
    { key: "ABC-4", statusId: "9" },
    { key: "ABC-5", statusId: "4" },
  ];
  const keys = (moved?: Record<string, string>) =>
    placeIssues(columns, issues, moved).map(({ column, issues: cards }) => [
      column.name,
      cards.map((card) => card.key),
    ]);
  expect(keys()).toEqual([
    ["Yapılacaklar", ["ABC-2", "ABC-3"]],
    ["Devam Ediyor", ["ABC-1"]],
    ["İncelemede", []],
    ["Tamam", ["ABC-5"]],
  ]);
  // A card dropped on a column waits there for Jira, whatever its status says.
  expect(keys({ "ABC-1": "İncelemede" })).toEqual([
    ["Yapılacaklar", ["ABC-2", "ABC-3"]],
    ["Devam Ediyor", []],
    ["İncelemede", ["ABC-1"]],
    ["Tamam", ["ABC-5"]],
  ]);
});

test("columns follow the category, then Jira's order, with every project's names once and unlisted ones added", () => {
  const columns = boardColumns(
    {
      ABC: [
        { name: "Tamam", category: "done" },
        { name: "Yapılacaklar", category: "new" },
        { name: "Devam Ediyor", category: "indeterminate" },
        { name: "İncelemede", category: "indeterminate" },
      ],
      XYZ: [
        { name: "Backlog", category: "new" },
        { name: "Tamam", category: "done" },
      ],
      OFF: [{ name: "Hidden", category: "new" }],
    },
    ["ABC", "XYZ"],
    [
      { status: "Devam Ediyor", statusCategory: "indeterminate" },
      { status: "Engellendi", statusCategory: "indeterminate" },
      { status: "Kapalı", statusCategory: "done" },
    ],
  );
  expect(columns).toEqual([
    { name: "Yapılacaklar", category: "new" },
    { name: "Backlog", category: "new" },
    { name: "Devam Ediyor", category: "indeterminate" },
    { name: "İncelemede", category: "indeterminate" },
    { name: "Engellendi", category: "indeterminate" },
    { name: "Tamam", category: "done" },
    { name: "Kapalı", category: "done" },
  ]);
  // Before the statuses are known, the issues' own make the columns.
  expect(boardColumns({}, ["ABC"], [{ status: "To Do", statusCategory: "new" }])).toEqual([
    { name: "To Do", category: "new" },
  ]);
});

const view = (agent?: NonNullable<TaskView["jiraAssignment"]>["agent"]): TaskView =>
  ({
    task: { id: "t1" },
    runs: [
      {
        runId: "r1",
        startedAt: "2026-12-01T00:00:00.000Z",
        status: "waiting",
        costUsd: 0,
        costIsEstimate: false,
      },
    ],
    ...(agent ? { jiraAssignment: { agent } } : {}),
  }) as TaskView;

const run = (id: string, approvals: RunSummary["pendingApprovals"]) =>
  ({ id, pendingApprovals: approvals }) as RunSummary;

test("an issue's approvals come from its task's runs and from the bot or chat it was handed to", () => {
  const runs = [
    run("r1", [{ approvalId: "a1", tool: "Bash", summary: "echo hi" }]),
    run("other", [{ approvalId: "a2", tool: "Bash", summary: "rm -rf" }]),
  ];
  const draft = { approvalId: "d1", tool: "jira_comment", summary: "Comment on ABC-1:\n\nHi" };
  expect(issueApprovals(view(), runs)).toEqual([
    { approvalId: "a1", tool: "Bash", summary: "echo hi", source: "run", runId: "r1" },
  ]);
  expect(
    issueApprovals(
      view({ kind: "chat", id: "c1", title: "Chat", gone: false, status: "waiting", approvals: [draft] }),
      runs,
    ).at(-1),
  ).toEqual({ ...draft, source: "chat", chatId: "c1" });
  // A bot's are answered in its chat; a bot without one, or a gone one, has none to answer here.
  expect(
    issueApprovals(
      view({
        kind: "bot",
        id: "b1",
        name: "@coder",
        gone: false,
        state: "waiting",
        chatId: "bc",
        approvals: [draft],
      }),
      runs,
    ).at(-1),
  ).toEqual({ ...draft, source: "chat", chatId: "bc" });
  expect(
    issueApprovals(view({ kind: "bot", id: "b1", name: "b1", gone: true, approvals: [draft] }), runs),
  ).toHaveLength(1);
});
