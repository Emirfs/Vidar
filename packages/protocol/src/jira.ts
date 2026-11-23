/**
 * Jira Cloud on the board (ADR 0019). The owner connects one Jira site with an e-mail and an API token (the
 * token stays in the OS credential store, never in a frame); the service polls the issues assigned to them
 * and keeps one task per issue. Jira owns the issue's title, description and status; the task's folder,
 * engine, model and labels stay cockpit's.
 */
import { z } from "zod";
import { request } from "./request.ts";

/** The board's columns Jira owns: each matches one status category. Backlog and Review are cockpit's. */
export const JiraColumn = z.enum(["todo", "in_progress", "done"]);
export type JiraColumn = z.infer<typeof JiraColumn>;

/** Jira's status categories (`statusCategory.key`): To Do, In Progress, Done. */
export const JiraStatusCategory = z.enum(["new", "indeterminate", "done"]);
export type JiraStatusCategory = z.infer<typeof JiraStatusCategory>;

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
  /** When cockpit last read it. */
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
});
export type JiraView = z.infer<typeof JiraView>;

/** A transition Jira allows from the issue's current status. */
export const JiraTransition = z.object({
  id: z.string(),
  /** The transition's own name, e.g. "Start progress". */
  name: z.string(),
  /** The status it leads to. */
  to: z.string(),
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
  /** As Markdown. */
  description: z.string(),
  /** Oldest first. */
  comments: z.array(JiraComment),
});
export type JiraIssueDetail = z.infer<typeof JiraIssueDetail>;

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
/**
 * A Jira project's default folder: its new tasks, and its tasks without a folder, work there. Without
 * `folder` the mapping is removed; tasks keep the folder they have.
 */
export const JiraProjectFolder = request("jira_project_folder", {
  project: z.string().trim().min(1).max(40),
  folder: z.string().trim().min(1).optional(),
});
/** Reads the task's issue from Jira now; the ack's `jiraIssue` holds it. */
export const JiraIssueOpen = request("jira_issue", { taskId: z.string() });
/** Posts a comment (Markdown) on the task's issue. */
export const JiraCommentAdd = request("jira_comment", {
  taskId: z.string(),
  text: z.string().trim().min(1).max(20_000),
});
/**
 * Moves a Jira task to a column Jira owns (Todo, In progress, Done) through a transition. With exactly one
 * transition into that column it is applied; with several, nothing changes and the ack's `transitions`
 * lists them to choose from (`jira_transition`); with none the request fails with Jira's reason.
 */
export const JiraMove = request("jira_move", { taskId: z.string(), status: JiraColumn });
/** Lists every transition the issue allows now; the ack's `transitions` holds them. */
export const JiraTransitionsList = request("jira_transitions", { taskId: z.string() });
/** Applies one transition the issue allows now. */
export const JiraTransitionApply = request("jira_transition", {
  taskId: z.string(),
  transitionId: z.string(),
});
/**
 * Starts a cockpit-engine run in the task's folder that reads the issue, looks at the folder and posts a
 * short progress comment, which waits for the user's approval. The ack's `createdId` is the run.
 */
export const JiraDraftComment = request("jira_draft_comment", { taskId: z.string() });
