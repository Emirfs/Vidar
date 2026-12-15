import { expect, test } from "bun:test";
import type { RunSummary, TaskView } from "@vidar/protocol";
import { boardColumns, issueApprovals } from "./jiraBoard.ts";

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
