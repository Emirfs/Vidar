/**
 * Jira Cloud on the board (ADR 0019). The owner connects one Jira site with an e-mail and an API token (the
 * token stays in the OS credential store, never in a frame); the service polls the issues assigned to them
 * and keeps one task per issue. Jira owns the issue's title, description and status; the task's folder,
 * engine, model and labels stay Vidar's. Agents write to Jira (comments, transitions, the assignee, fields)
 * without asking unless `JiraView.ask` is on; every write through Vidar is a `JiraAction` with an undo where
 * Jira allows one. Nothing deletes or archives an issue.
 */
import { z } from "zod";
import { BotState } from "./bots.ts";
import { ChatStatus } from "./chats.ts";
import { request } from "./request.ts";
import { PendingApproval } from "./runs.ts";

/** The board's columns Jira owns: each matches one status category. Backlog and Review are Vidar's. */
export const JiraColumn = z.enum(["todo", "in_progress", "done"]);
export type JiraColumn = z.infer<typeof JiraColumn>;

/** Jira's status categories (`statusCategory.key`): To Do, In Progress, Done. */
export const JiraStatusCategory = z.enum(["new", "indeterminate", "done"]);
export type JiraStatusCategory = z.infer<typeof JiraStatusCategory>;

/** One of a project's statuses: the name a column of the Jira board carries, with its category. */
export const JiraStatusInfo = z.object({ name: z.string(), category: JiraStatusCategory });
export type JiraStatusInfo = z.infer<typeof JiraStatusInfo>;

/** What a Jira task carries from its issue, as of the last sync. */
export const TaskJira = z.object({
  /** The issue key, e.g. `ABC-12`. */
  key: z.string(),
  /** The issue in Jira's web app. */
  url: z.string(),
  /** The project key, e.g. `ABC`. */
  project: z.string(),
  issueType: z.string(),
  /** Jira's status name, e.g. "Code review". */
  status: z.string(),
  statusCategory: JiraStatusCategory,
  priority: z.string().optional(),
  assignee: z.string().optional(),
  /** When the issue last changed in Jira. */
  updated: z.iso.datetime(),
  /** When Vidar last read it. */
  syncedAt: z.iso.datetime(),
  /** False once the issue left the sync scope (assigned elsewhere, or done more than 14 days ago). */
  inScope: z.boolean(),
});
export type TaskJira = z.infer<typeof TaskJira>;

/** off: not connected · ok: the last sync worked · syncing: a sync is running · error: the last one failed. */
export const JiraState = z.enum(["off", "ok", "syncing", "error"]);
export type JiraState = z.infer<typeof JiraState>;

export const JIRA_DEFAULT_INTERVAL_MINUTES = 5;

/** The Jira connection as the owner sees it: never the API token. */
export const JiraView = z.object({
  state: JiraState,
  /** The site, e.g. `https://example.atlassian.net`; absent until connected. */
  site: z.string().optional(),
  email: z.string().optional(),
  /** Jira's display name of the connected account. */
  account: z.string().optional(),
  error: z.string().optional(),
  lastSyncAt: z.iso.datetime().optional(),
  intervalMinutes: z.number().int().min(1).max(1440),
  /** A Jira project's default folder: new tasks of that project work there. */
  projectFolders: z.record(z.string(), z.string()),
  /** Project keys of the synced issues, for the folder mapping. */
  projects: z.array(z.string()),
  /** Each project's statuses as Jira lists them (merged over its issue types, in Jira's order). */
  statuses: z.record(z.string(), z.array(JiraStatusInfo)),
  /** "Ask before writing to Jira": an agent's comments, transitions, assignments and edits wait for approval. */
  ask: z.boolean(),
});
export type JiraView = z.infer<typeof JiraView>;

/**
 * One write to Jira made through Vidar: a comment posted, a transition made, the assignee or fields changed.
 * `by` is "you" (the app) or "agent"; an agent's names its conversation and the tool call (`callId`).
 * `undoable` while Vidar can take it back: delete the comment, move the issue back, put the assignee or
 * the old field values back.
 */
export const JiraAction = z.object({
  id: z.number().int(),
  at: z.iso.datetime(),
  key: z.string(),
  kind: z.enum(["comment", "move", "assign", "edit"]),
  /** The comment, the status moved to, who it was assigned to, or the fields changed ("summary, labels"). */
  text: z.string(),
  by: z.enum(["you", "agent"]),
  chatId: z.string().optional(),
  runId: z.string().optional(),
  callId: z.string().optional(),
  undoable: z.boolean(),
  undoneAt: z.iso.datetime().optional(),
});
export type JiraAction = z.infer<typeof JiraAction>;

/**
 * The agent a Jira task was handed to, as the board shows it: a bot (woken with the issue's brief) or an
 * open chat of the owner's (the brief sent as a message). `gone` once that bot or chat was deleted; then
 * `state`/`status` are absent. A new session is not a hand-off: it is one of the task's runs.
 */
const handoff = {
  id: z.string(),
  /** Absent for a card a bot took over by itself (the engineer's auto-hand). */
  handedAt: z.iso.datetime().optional(),
  gone: z.boolean(),
  /** Its waiting approvals that name the issue (a `jira_comment` draft, say). */
  approvals: z.array(PendingApproval),
};
export const JiraHandoff = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("bot"),
    ...handoff,
    /** `@handle`, or the id when gone. */
    name: z.string(),
    state: BotState.optional(),
    /** The bot's chat, where its approvals are answered. */
    chatId: z.string().optional(),
  }),
  z.object({ kind: z.literal("chat"), ...handoff, title: z.string(), status: ChatStatus.optional() }),
]);
export type JiraHandoff = z.infer<typeof JiraHandoff>;

/**
 * Who works on a Jira task besides its folder, engine and model (the task's): the GitHub repository its
 * pull request goes to, and the agent it was handed to. Kept in Vidar, never written to Jira.
 */
export const JiraAssignment = z.object({
  /** `owner/name`. */
  repo: z.string().optional(),
  agent: JiraHandoff.optional(),
});
export type JiraAssignment = z.infer<typeof JiraAssignment>;

/** A transition Jira allows from the issue's current status. */
export const JiraTransition = z.object({
  id: z.string(),
  /** The transition's own name, e.g. "Start progress". */
  name: z.string(),
  /** The status it leads to: its name and Jira's id (what a board column lists). */
  to: z.string(),
  toId: z.string(),
  toCategory: JiraStatusCategory,
});
export type JiraTransition = z.infer<typeof JiraTransition>;

export const JiraComment = z.object({
  id: z.string(),
  author: z.string(),
  created: z.iso.datetime(),
  /** The comment as Markdown. */
  body: z.string(),
  /** Written by the connected account. */
  mine: z.boolean(),
});
export type JiraComment = z.infer<typeof JiraComment>;

/** An issue as Jira has it right now, for the task page. */
export const JiraIssueDetail = z.object({
  key: z.string(),
  url: z.string(),
  summary: z.string(),
  status: z.string(),
  statusCategory: JiraStatusCategory,
  issueType: z.string(),
  priority: z.string().optional(),
  assignee: z.string().optional(),
  /** As Markdown. */
  description: z.string(),
  /** Oldest first. */
  comments: z.array(JiraComment),
  /** What was written to the issue through Vidar, newest first. */
  actions: z.array(JiraAction),
});
export type JiraIssueDetail = z.infer<typeof JiraIssueDetail>;

/** One of a project's boards in Jira Software. */
export const JiraBoardInfo = z.object({
  id: z.number().int(),
  name: z.string(),
  /** `scrum`, `kanban` or `simple` (a team-managed board). */
  type: z.string(),
});
export type JiraBoardInfo = z.infer<typeof JiraBoardInfo>;

/** A column of a Jira board, in the board's order: an issue is in it when its status id is listed. */
export const JiraBoardColumn = z.object({ name: z.string(), statusIds: z.array(z.string()) });
export type JiraBoardColumn = z.infer<typeof JiraBoardColumn>;

export const JiraSprint = z.object({
  id: z.number().int(),
  name: z.string(),
  startDate: z.iso.datetime().optional(),
  endDate: z.iso.datetime().optional(),
});
export type JiraSprint = z.infer<typeof JiraSprint>;

/** An issue on the board or in the backlog, as the Jira page shows it. */
export const JiraBoardIssue = z.object({
  key: z.string(),
  url: z.string(),
  summary: z.string(),
  project: z.string(),
  issueType: z.string(),
  status: z.string(),
  statusId: z.string(),
  statusCategory: JiraStatusCategory,
  priority: z.string().optional(),
  assignee: z.string().optional(),
  /** Assigned to the connected account. */
  mine: z.boolean(),
  updated: z.iso.datetime(),
  /** The Jira task that mirrors it; absent for an issue not assigned to the owner (read only in Vidar). */
  taskId: z.string().optional(),
});
export type JiraBoardIssue = z.infer<typeof JiraBoardIssue>;

/**
 * The Jira page's board as Jira Software has it now: a project's board, its columns, and the issues of its
 * active sprints (a scrum board) or the not-done and recently done ones (a kanban board). `agile` is false
 * when the site has no Jira Software; then, or without a board, the page shows the issues by status.
 */
export const JiraBoardView = z.object({
  agile: z.boolean(),
  /** The projects the page can show: those of the synced issues and the ones with a default folder. */
  projects: z.array(z.string()),
  project: z.string().optional(),
  boards: z.array(JiraBoardInfo),
  board: JiraBoardInfo.optional(),
  columns: z.array(JiraBoardColumn),
  /** The active sprints shown; empty on a kanban board. */
  sprints: z.array(JiraSprint),
  issues: z.array(JiraBoardIssue),
});
export type JiraBoardView = z.infer<typeof JiraBoardView>;

const Site = z.url({ protocol: /^https?$/ });

/**
 * Connects Jira, or changes the site, e-mail or token (the stored token is kept when `token` is omitted).
 * Jira is asked who the account is first; only then is anything stored and a sync started.
 */
export const JiraConnect = request("jira_connect", {
  site: Site,
  email: z.string().trim().min(3).max(200),
  token: z.string().trim().min(1).max(2000).optional(),
});
/**
 * Like `jira_connect`, with the e-mail and token read on the service's computer from `~/.jira_token.txt`
 * (e-mail on the first line, token on the second). Only from the computer's own app.
 */
export const JiraImportTokenFile = request("jira_import_token_file", { site: Site });
/** Asks Jira who the stored account is; the ack's `text` says it. */
export const JiraTest = request("jira_test", {});
/** Stops syncing and deletes the token; Jira tasks stay on the board. */
export const JiraRemove = request("jira_remove", {});
export const JiraSync = request("jira_sync", {});
export const JiraSetInterval = request("jira_set_interval", {
  intervalMinutes: z.number().int().min(1).max(1440),
});
/** Turns "Ask before writing to Jira" on or off (`JiraView.ask`). */
export const JiraSetAsk = request("jira_set_ask", { ask: z.boolean() });
/**
 * Takes back one write to Jira (`JiraAction.undoable`): deletes the comment, moves the issue back to the
 * status it left, assigns it back, or puts the old field values back. Named by the action's id (`actionId`), or by the
 * agent's tool call (`callId` with its `chatId` or `runId`).
 */
export const JiraUndo = request("jira_undo", {
  actionId: z.number().int().optional(),
  callId: z.string().optional(),
  chatId: z.string().optional(),
  runId: z.string().optional(),
});
/**
 * A Jira project's default folder: its new tasks, and its tasks without a folder, work there. Without
 * `folder` the mapping is removed; tasks keep the folder they have.
 */
export const JiraProjectFolder = request("jira_project_folder", {
  project: z.string().trim().min(1).max(40),
  folder: z.string().trim().min(1).optional(),
});
/**
 * The issue a request is about: a Jira task (`taskId`), or an issue of the board by its key (`key`), for one
 * that has no task because it is not assigned to the owner. Exactly one of them.
 */
const issueRef = { taskId: z.string().optional(), key: z.string().max(40).optional() };
export type JiraIssueRef = { taskId: string } | { key: string };

/**
 * The Jira page's board: the project's chosen board (`jira_board_set`), else its first scrum board, else its
 * first. `project` defaults to the first known one; `mine` keeps the issues assigned to the owner. The ack's
 * `jiraBoard` holds it.
 */
export const JiraBoardOpen = request("jira_board", {
  project: z.string().trim().min(1).max(40).optional(),
  mine: z.boolean(),
});
/** The board's backlog, never part of its columns; the ack's `jiraBacklog` holds it. */
export const JiraBacklogOpen = request("jira_backlog", { boardId: z.number().int(), mine: z.boolean() });
/** Chooses which of a project's boards the Jira page shows; kept in the Jira settings. */
export const JiraBoardSet = request("jira_board_set", {
  project: z.string().trim().min(1).max(40),
  boardId: z.number().int(),
});
/** Reads the issue from Jira now; the ack's `jiraIssue` holds it. */
export const JiraIssueOpen = request("jira_issue", issueRef);
/** Posts a comment (Markdown) on the issue. */
export const JiraCommentAdd = request("jira_comment", {
  ...issueRef,
  text: z.string().trim().min(1).max(20_000),
});
/**
 * Moves a Jira task to a column Jira owns (Todo, In progress, Done) through a transition. With exactly one
 * transition into that column it is applied; with several, nothing changes and the ack's `transitions`
 * lists them to choose from (`jira_transition`); with none the request fails with Jira's reason.
 */
export const JiraMove = request("jira_move", { taskId: z.string(), status: JiraColumn });
/** Lists every transition the issue allows now; the ack's `transitions` holds them. */
export const JiraTransitionsList = request("jira_transitions", issueRef);
/** Applies one transition the issue allows now. */
export const JiraTransitionApply = request("jira_transition", {
  ...issueRef,
  transitionId: z.string(),
});
/**
 * Starts a vidar-engine run in the task's folder that reads the issue, looks at the folder and posts a
 * short progress comment (asking first only with `JiraView.ask` on). The ack's `createdId` is the run.
 */
export const JiraDraftComment = request("jira_draft_comment", { taskId: z.string() });
/**
 * Sets where a Jira task's work goes: its folder (the task's own, checked to be a folder on this computer)
 * and the GitHub repository its pull request goes to (`owner/name`, a github.com address or `git@` form).
 * `null` clears one; an omitted one stays. A repository Vidar's GitHub App is not installed on is kept; the
 * ack's `text` says so.
 */
export const JiraAssign = request("jira_assign", {
  taskId: z.string(),
  folder: z.string().trim().min(1).nullable().optional(),
  repo: z.string().trim().min(1).max(300).nullable().optional(),
});
/**
 * Hands a Jira task to an existing bot (woken with the issue's brief) or to an open chat of the owner's
 * (the brief sent as its next message): exactly one of `botId` and `chatId`. The ack's `createdId` is the
 * chat that got it.
 */
export const JiraHand = request("jira_hand", {
  taskId: z.string(),
  botId: z.string().optional(),
  chatId: z.string().optional(),
});
/** Forgets who a Jira task was handed to; the bot or chat keeps what it was told. */
export const JiraUnhand = request("jira_unhand", { taskId: z.string() });
