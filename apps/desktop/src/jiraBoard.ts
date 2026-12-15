/**
 * The Jira board's pure parts: a Jira Software board's columns with their issues, the columns of the board by
 * status a site without Jira Software gets (Jira's own status names, To Do → In Progress → Done), and the
 * approvals waiting on an issue, gathered from the task's runs and from the bot or chat it was handed to.
 */
import type {
  JiraBoardColumn,
  JiraStatusCategory,
  JiraStatusInfo,
  PendingApproval,
  RunSummary,
  TaskView,
} from "@vidar/protocol";

/**
 * A board's columns, in its order, each with the issues whose status it holds. An issue whose status no
 * column holds is left out, as Jira leaves it off the board. `moved` puts an issue in the named column while
 * its move is on the way.
 */
export function placeIssues<Issue extends { key: string; statusId: string }>(
  columns: readonly JiraBoardColumn[],
  issues: readonly Issue[],
  moved: Readonly<Record<string, string>> = {},
): { column: JiraBoardColumn; issues: Issue[] }[] {
  const placed = columns.map((column) => ({ column, issues: [] as Issue[] }));
  for (const issue of issues) {
    const target = moved[issue.key];
    const into = placed.find(({ column }) =>
      target === undefined ? column.statusIds.includes(issue.statusId) : column.name === target,
    );
    into?.issues.push(issue);
  }
  return placed;
}

const CATEGORY_ORDER: Record<JiraStatusCategory, number> = { new: 0, indeterminate: 1, done: 2 };

/**
 * The columns for these projects: their statuses as Jira lists them, then any status an issue has that the
 * list lacks, ordered by category and, within one, in Jira's order. One column per name across projects.
 */
export function boardColumns(
  statuses: Readonly<Record<string, readonly JiraStatusInfo[]>>,
  projects: readonly string[],
  issues: readonly { status: string; statusCategory: JiraStatusCategory }[],
): JiraStatusInfo[] {
  const list: JiraStatusInfo[] = [];
  const add = (status: JiraStatusInfo) => {
    if (!list.some((known) => known.name === status.name)) list.push(status);
  };
  for (const project of projects) for (const status of statuses[project] ?? []) add(status);
  for (const issue of issues) add({ name: issue.status, category: issue.statusCategory });
  return list
    .map((status, order) => ({ status, order }))
    .sort(
      (a, b) => CATEGORY_ORDER[a.status.category] - CATEGORY_ORDER[b.status.category] || a.order - b.order,
    )
    .map(({ status }) => status);
}

/** An approval waiting on the issue, with the request that answers it. */
export type IssueApproval = PendingApproval &
  ({ source: "run"; runId: string } | { source: "chat"; chatId: string });

/**
 * What waits for the owner on this issue: every approval of the task's runs, and those of the bot or chat
 * it was handed to that name the issue (the service has picked those).
 */
export function issueApprovals(view: TaskView, runs: readonly RunSummary[]): IssueApproval[] {
  const mine = new Set(view.runs.map((run) => run.runId));
  const found: IssueApproval[] = runs
    .filter((run) => mine.has(run.id))
    .flatMap((run) => run.pendingApprovals.map((a) => ({ ...a, source: "run" as const, runId: run.id })));
  const agent = view.jiraAssignment?.agent;
  const chatId = agent?.kind === "chat" ? agent.id : agent?.chatId;
  if (agent && chatId && !agent.gone)
    found.push(...agent.approvals.map((a) => ({ ...a, source: "chat" as const, chatId })));
  return found;
}
