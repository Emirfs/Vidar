/**
 * Jira Cloud on the board (ADR 0019). `JiraClient` speaks Jira's REST API v3 over fetch with the owner's
 * e-mail and API token (Basic auth); `JiraManager` keeps the connection (token in the OS credential store
 * under `jira:main`, settings in the `jira` row of `gateways`), polls the issues assigned to the owner and
 * mirrors each as a task (`jira_issues` links them), and writes back comments and transitions. Jira owns
 * an issue's title, description, priority and status; the task's folder, engine, model and labels stay
 * Vidar's. A task's column follows Jira only when Jira's status category changes, so a card the user put
 * in Review stays there until Jira moves on. Each project's statuses are kept for the Jira board's columns.
 * A Jira task's assignment (its repository, and the bot or chat it was handed to, `jira_assignments`) is
 * Vidar's own and never written to Jira; whoever gets the issue gets its brief (`jira-brief.ts`). The Jira
 * page's board comes from Jira Software's Agile API (`/rest/agile/1.0`), read when the page asks: a
 * project's board, its columns, the issues of its active sprints (or a kanban board's open ones) and its
 * backlog.
 *
 * Agents write to the issues in the synced scope (`access`) without asking unless the owner turned on "Ask
 * before writing to Jira" (`ask`). Every write through Vidar, the owner's too, goes to `jira_activity` with
 * how to take it back (`JiraUndo`): delete the comment, move the issue back, assign it back, put the old
 * field values back. The client has no call that deletes or archives an issue.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { JiraAccess, JiraIssueForAgent } from "@vidar/harness";
import type { SecretStore } from "@vidar/llm";
import {
  type BotState,
  type ChatStatus,
  type EngineId,
  JIRA_DEFAULT_INTERVAL_MINUTES,
  type JiraAction,
  type JiraAssignment,
  type JiraBoardColumn,
  type JiraBoardInfo,
  type JiraBoardIssue,
  type JiraBoardView,
  type JiraColumn,
  type JiraComment,
  type JiraHandoff,
  type JiraIssueDetail,
  type JiraSprint,
  type JiraState,
  type JiraStatusCategory,
  type JiraStatusInfo,
  type JiraTransition,
  type JiraView,
  OWNER_USER_ID,
  type PendingApproval,
  type Task,
  type TaskJira,
  type TaskPriority,
  type TaskStatus,
} from "@vidar/protocol";
import { adfToMarkdown, markdownToAdf } from "./adf.ts";
import type { JiraActivity, JiraActivityRow, JiraAssignmentRow, JiraLinkRow, ServiceDatabase } from "./db.ts";
import { type BriefTarget, cleanRepo, issueBrief } from "./jira-brief.ts";
import { resolveFolder } from "./projects.ts";
import { RequestError, type RunParams } from "./runs.ts";
import type { TaskManager } from "./tasks.ts";

/** Where the site, e-mail and API token are kept, as one JSON entry. */
export const JIRA_SECRET = "jira:main";
const SETTINGS_ID = "jira";
/** Assigned to the owner and not done, plus what they finished in the last two weeks. */
export const JIRA_SCOPE_JQL =
  "assignee = currentUser() AND (statusCategory != Done OR resolved >= -14d) ORDER BY updated DESC";
/** A kanban board's issues: those not done, plus those done in the last two weeks. */
export const JIRA_KANBAN_JQL = "statusCategory != Done OR resolved >= -14d";
const MINE_JQL = "assignee = currentUser()";
/** What the board's cards show; the description is read when an issue is opened. */
const BOARD_FIELDS = ["summary", "status", "issuetype", "priority", "assignee", "updated", "project"];
const FIELDS = [
  "summary",
  "status",
  "issuetype",
  "priority",
  "assignee",
  "updated",
  "description",
  "project",
  "labels",
];
/** The fields `jira_edit` changes, read raw before it so an undo can put them back. */
const EDITABLE = ["summary", "description", "priority", "labels"] as const;
/** Comments the agent reads with an issue: the most recent ones. */
const AGENT_COMMENTS = 8;
/** The writes the issue panel lists. */
const ACTIONS_SHOWN = 30;
/** A project's statuses are asked of Jira again after this long, or sooner when an issue shows a new one. */
const STATUSES_MS = 6 * 60 * 60_000;
const TITLE_MAX = 200;
const DESCRIPTION_MAX = 20_000;
const KEY = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/;

/** The column each status category puts a task in. */
const COLUMN: Record<JiraStatusCategory, JiraColumn> = {
  new: "todo",
  indeterminate: "in_progress",
  done: "done",
};
const COLUMN_NAME: Record<JiraColumn, string> = { todo: "Todo", in_progress: "In progress", done: "Done" };

interface Credentials {
  site: string;
  email: string;
  token: string;
}

interface JiraSettings {
  site?: string;
  email?: string;
  /** Jira's display name and account id of the connected account. */
  account?: string;
  accountId?: string;
  intervalMinutes: number;
  projectFolders: Record<string, string>;
  lastSyncAt?: string;
  error?: string;
  /** Each project's statuses and when Jira listed them. */
  statuses?: Record<string, { at: string; list: JiraStatusInfo[] }>;
  /** The board the Jira page shows for a project, when the owner chose one. */
  boards?: Record<string, number>;
  /** "Ask before writing to Jira": agents' writes wait for approval. Off (absent) by default. */
  ask?: boolean;
}

/** How a write to Jira is taken back, stored with it in `jira_activity.undo`. */
type JiraUndo =
  | { kind: "comment"; commentId: string }
  | { kind: "move"; statusId: string; status: string }
  | { kind: "assign"; accountId: string | null; name: string }
  | { kind: "edit"; fields: Record<string, unknown> };

/** Who wrote: the owner in the app, or an agent's tool call in a chat or run. */
type Writer =
  | { by: "you" }
  | {
      by: "agent";
      callId: string | undefined;
      conversation: { chatId: string } | { runId: string } | undefined;
    };

const YOU: Writer = { by: "you" };

function undoOf(value: unknown): JiraUndo | undefined {
  const undo = obj(value);
  switch (undo.kind) {
    case "comment":
      return typeof undo.commentId === "string" ? { kind: "comment", commentId: undo.commentId } : undefined;
    case "move":
      return typeof undo.statusId === "string" && typeof undo.status === "string"
        ? { kind: "move", statusId: undo.statusId, status: undo.status }
        : undefined;
    case "assign":
      return (typeof undo.accountId === "string" || undo.accountId === null) && typeof undo.name === "string"
        ? { kind: "assign", accountId: undo.accountId, name: undo.name }
        : undefined;
    case "edit":
      return { kind: "edit", fields: obj(undo.fields) };
    default:
      return undefined;
  }
}

/** Jira answered with an error status; `status` tells a missing Jira Software (404) from the rest. */
export class JiraHttpError extends RequestError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// What Vidar reads of Jira's answers; everything is checked on arrival.

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (typeof value === "object" && value !== null ? (value as Json) : {});
const text = (value: unknown): string => (typeof value === "string" ? value : "");

const category = (status: unknown): JiraStatusCategory => {
  const key = text(obj(obj(status).statusCategory).key);
  return key === "indeterminate" || key === "done" ? key : "new";
};

/** Jira writes `2024-05-01T10:20:30.000+0300`; the protocol wants ISO 8601 in UTC. */
function isoTime(value: unknown): string {
  const parsed = new Date(text(value).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

/** Jira's five default priorities on Vidar's four. */
function priorityOf(name: string | undefined): TaskPriority {
  switch (name?.toLowerCase()) {
    case "highest":
    case "blocker":
    case "critical":
      return "urgent";
    case "high":
    case "major":
      return "high";
    case "low":
    case "lowest":
    case "minor":
    case "trivial":
      return "low";
    default:
      return "normal";
  }
}

/** One issue as a search or a read returns it. */
interface Issue {
  id: string;
  key: string;
  summary: string;
  description: string;
  project: string;
  issueType: string;
  status: string;
  statusId: string;
  statusCategory: JiraStatusCategory;
  priority?: string;
  assignee?: string;
  assigneeId?: string;
  labels: string[];
  updated: string;
}

function parseIssue(raw: unknown): Issue | undefined {
  const issue = obj(raw);
  const fields = obj(issue.fields);
  const key = text(issue.key);
  if (!KEY.test(key) || text(issue.id) === "") return undefined;
  const priority = text(obj(fields.priority).name);
  const assignee = text(obj(fields.assignee).displayName);
  const assigneeId = text(obj(fields.assignee).accountId);
  return {
    id: text(issue.id),
    key,
    summary: text(fields.summary).replace(/\s+/g, " ").trim(),
    description: adfToMarkdown(fields.description),
    project: text(obj(fields.project).key) || key.slice(0, key.lastIndexOf("-")),
    issueType: text(obj(fields.issuetype).name) || "Issue",
    status: text(obj(fields.status).name) || "Unknown",
    statusId: text(obj(fields.status).id),
    statusCategory: category(fields.status),
    ...(priority ? { priority } : {}),
    ...(assignee ? { assignee } : {}),
    ...(assigneeId ? { assigneeId } : {}),
    labels: Array.isArray(fields.labels) ? fields.labels.filter((label) => typeof label === "string") : [],
    updated: isoTime(fields.updated),
  };
}

/** The issue a request names: a Jira task, or a board issue by key; exactly one (`JiraManager.#target`). */
export interface IssueRef {
  taskId?: string;
  key?: string;
}

/** A board with the project Jira says it belongs to. */
export interface SiteBoard extends JiraBoardInfo {
  project: string;
}

/** Jira's numeric ids (boards, sprints); anything else is dropped. */
const numeric = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) ? value : undefined;

/** A sprint's start or end; Jira leaves them out of a sprint that has not started. */
function sprintDate(value: unknown): string | undefined {
  const parsed = new Date(text(value));
  return text(value) === "" || Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

/** A comment as Jira has it, its body as Markdown. */
interface IssueComment {
  id: string;
  authorId: string;
  author: string;
  created: string;
  body: string;
}

function parseTransition(raw: unknown): JiraTransition | undefined {
  const transition = obj(raw);
  const to = obj(transition.to);
  const id = text(transition.id);
  if (id === "") return undefined;
  return {
    id,
    name: text(transition.name) || text(to.name),
    to: text(to.name),
    toId: text(to.id),
    toCategory: category(to),
  };
}

/**
 * The site's origin: https, or plain http on this computer (a local Jira or the tests' fake). Credentials
 * in the address, a query or a fragment are refused.
 */
export function jiraSite(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new RequestError("The Jira site is not an address, e.g. https://example.atlassian.net.");
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new RequestError("The Jira site must be an https:// address, e.g. https://example.atlassian.net.");
  if (url.username || url.password || url.search || url.hash)
    throw new RequestError("Give the Jira site alone, e.g. https://example.atlassian.net.");
  return url.origin;
}

/**
 * Jira's REST API v3 and Jira Software's Agile API for one account. Errors are `RequestError`s whose text
 * never holds the token.
 */
export class JiraClient {
  readonly #root: string;
  readonly #agile: string;
  readonly #auth: string;

  constructor(
    readonly site: string,
    email: string,
    token: string,
    private readonly timeoutMs = 15_000,
  ) {
    this.#root = `${site}/rest/api/3`;
    this.#agile = `${site}/rest/agile/1.0`;
    this.#auth = `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;
  }

  async #api(
    route: string,
    method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
    body?: unknown,
    root = this.#root,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(root + route, {
        method,
        headers: {
          Authorization: this.#auth,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // A redirect would carry the credentials to another address.
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new RequestError(
        method === "GET"
          ? "Jira could not be reached."
          : "Jira did not answer; the change may have gone through. Check the issue before trying again.",
      );
    }
    if (response.status >= 300 && response.status < 400)
      throw new RequestError("Jira answered with a redirect; check the site address.");
    if (!response.ok) {
      const reply = obj(await response.json().catch(() => ({})));
      const messages = [
        ...(Array.isArray(reply.errorMessages) ? reply.errorMessages.map(text) : []),
        ...Object.values(obj(reply.errors)).map(text),
      ].filter(Boolean);
      const detail = messages.join(" ").slice(0, 300);
      if (response.status === 401) throw new RequestError("Jira refused the e-mail and API token.");
      throw new JiraHttpError(
        `Jira answered HTTP ${response.status}${detail ? `: ${detail}` : "."}`,
        response.status,
      );
    }
    const raw = await response.text();
    return raw === "" ? undefined : JSON.parse(raw);
  }

  async myself(): Promise<{ accountId: string; displayName: string; email?: string }> {
    const me = obj(await this.#api("/myself"));
    const email = text(me.emailAddress);
    return {
      accountId: text(me.accountId),
      displayName: text(me.displayName) || "Jira user",
      ...(email ? { email } : {}),
    };
  }

  /** Every issue the query finds, page by page. */
  async search(jql: string): Promise<Issue[]> {
    const issues: Issue[] = [];
    const seen = new Set<string>();
    let nextPageToken: string | undefined;
    for (;;) {
      const page = obj(
        await this.#api("/search/jql", "POST", {
          jql,
          fields: FIELDS,
          maxResults: 100,
          ...(nextPageToken === undefined ? {} : { nextPageToken }),
        }),
      );
      for (const raw of Array.isArray(page.issues) ? page.issues : []) {
        const issue = parseIssue(raw);
        if (issue) issues.push(issue);
      }
      nextPageToken = text(page.nextPageToken) || undefined;
      if (page.isLast === true || nextPageToken === undefined) return issues;
      if (seen.has(nextPageToken)) throw new RequestError("Jira's search kept returning the same page.");
      seen.add(nextPageToken);
    }
  }

  async issue(key: string): Promise<Issue> {
    const issue = parseIssue(await this.#api(`/issue/${encodeURIComponent(key)}?fields=${FIELDS.join(",")}`));
    if (!issue) throw new RequestError(`Jira's answer for ${key} could not be read.`);
    return issue;
  }

  /** Every comment, oldest first. */
  async comments(key: string): Promise<IssueComment[]> {
    const found: IssueComment[] = [];
    for (;;) {
      const page = obj(
        await this.#api(
          `/issue/${encodeURIComponent(key)}/comment?startAt=${found.length}&maxResults=100&orderBy=created`,
        ),
      );
      const comments = Array.isArray(page.comments) ? page.comments.map(obj) : [];
      for (const comment of comments) {
        const author = obj(comment.author);
        found.push({
          id: text(comment.id),
          authorId: text(author.accountId),
          author: text(author.displayName) || "Someone",
          created: isoTime(comment.created),
          body: adfToMarkdown(comment.body),
        });
      }
      if (comments.length === 0 || found.length >= Number(page.total ?? 0)) return found;
    }
  }

  /** Posts a comment (Markdown, sent as ADF); returns its id. */
  async addComment(key: string, markdown: string): Promise<string> {
    const added = obj(
      await this.#api(`/issue/${encodeURIComponent(key)}/comment`, "POST", { body: markdownToAdf(markdown) }),
    );
    return text(added.id);
  }

  /** Deletes one comment: only to take back a comment posted through Vidar. */
  async deleteComment(key: string, commentId: string): Promise<void> {
    await this.#api(`/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(commentId)}`, "DELETE");
  }

  /** Fields of the issue as Jira stores them (a description as ADF), for putting them back. */
  async rawFields(key: string, names: readonly string[]): Promise<Record<string, unknown>> {
    return obj(obj(await this.#api(`/issue/${encodeURIComponent(key)}?fields=${names.join(",")}`)).fields);
  }

  async editFields(key: string, fields: Record<string, unknown>): Promise<void> {
    await this.#api(`/issue/${encodeURIComponent(key)}`, "PUT", { fields });
  }

  /** Assigns the issue; null leaves it unassigned. */
  async setAssignee(key: string, accountId: string | null): Promise<void> {
    await this.#api(`/issue/${encodeURIComponent(key)}/assignee`, "PUT", { accountId });
  }

  /** The people the issue can be assigned to whose name or e-mail matches `query`. */
  async assignable(
    key: string,
    query: string,
  ): Promise<{ accountId: string; name: string; email?: string }[]> {
    const reply = await this.#api(
      `/user/assignable/search?issueKey=${encodeURIComponent(key)}&query=${encodeURIComponent(query)}&maxResults=20`,
    );
    return (Array.isArray(reply) ? reply.map(obj) : []).flatMap((user) => {
      const accountId = text(user.accountId);
      const email = text(user.emailAddress);
      return accountId
        ? [{ accountId, name: text(user.displayName) || accountId, ...(email ? { email } : {}) }]
        : [];
    });
  }

  /**
   * A project's statuses as Jira lists them per issue type, merged in Jira's order: the names the Jira
   * board's columns carry, each with its category.
   */
  async statuses(project: string): Promise<JiraStatusInfo[]> {
    const reply = await this.#api(`/project/${encodeURIComponent(project)}/statuses`);
    const seen = new Map<string, JiraStatusCategory>();
    for (const type of Array.isArray(reply) ? reply.map(obj) : [])
      for (const status of Array.isArray(type.statuses) ? type.statuses.map(obj) : []) {
        const name = text(status.name);
        if (name && !seen.has(name)) seen.set(name, category(status));
      }
    return [...seen].map(([name, statusCategory]) => ({ name, category: statusCategory }));
  }

  async transitions(key: string): Promise<JiraTransition[]> {
    const reply = obj(await this.#api(`/issue/${encodeURIComponent(key)}/transitions`));
    return (Array.isArray(reply.transitions) ? reply.transitions : []).flatMap(
      (raw) => parseTransition(raw) ?? [],
    );
  }

  async transition(key: string, transitionId: string): Promise<void> {
    await this.#api(`/issue/${encodeURIComponent(key)}/transitions`, "POST", {
      transition: { id: transitionId },
    });
  }

  /** Every item of an Agile API list (`values` or `issues`), page by page with `startAt`. */
  async #agileAll(route: string, list: "values" | "issues"): Promise<unknown[]> {
    const found: unknown[] = [];
    const join = route.includes("?") ? "&" : "?";
    for (;;) {
      const page = obj(
        await this.#api(
          `${route}${join}startAt=${found.length}&maxResults=100`,
          "GET",
          undefined,
          this.#agile,
        ),
      );
      const items = Array.isArray(page[list]) ? (page[list] as unknown[]) : [];
      found.push(...items);
      const total = Number(page.total);
      if (items.length === 0 || page.isLast === true || (Number.isFinite(total) && found.length >= total))
        return found;
    }
  }

  /** A project's boards, or every board the account sees without one. A 404 means no Jira Software. */
  async boards(project?: string): Promise<SiteBoard[]> {
    const query = project ? `?projectKeyOrId=${encodeURIComponent(project)}` : "";
    return (await this.#agileAll(`/board${query}`, "values")).flatMap((raw) => {
      const board = obj(raw);
      const id = numeric(board.id);
      if (id === undefined) return [];
      return [
        {
          id,
          name: text(board.name) || `Board ${id}`,
          type: text(board.type) || "kanban",
          project: text(obj(board.location).projectKey) || (project ?? ""),
        },
      ];
    });
  }

  /** The board's columns in its order, each with the ids of the statuses it holds. */
  async columns(boardId: number): Promise<JiraBoardColumn[]> {
    const config = obj(await this.#api(`/board/${boardId}/configuration`, "GET", undefined, this.#agile));
    const columns = obj(config.columnConfig).columns;
    return (Array.isArray(columns) ? columns.map(obj) : []).map((column) => ({
      name: text(column.name),
      statusIds: (Array.isArray(column.statuses) ? column.statuses.map(obj) : [])
        .map((status) => text(status.id))
        .filter(Boolean),
    }));
  }

  /** The board's active sprints. Jira answers 400 for a board without sprints (kanban). */
  async activeSprints(boardId: number): Promise<JiraSprint[]> {
    return (await this.#agileAll(`/board/${boardId}/sprint?state=active`, "values")).flatMap((raw) => {
      const sprint = obj(raw);
      const id = numeric(sprint.id);
      if (id === undefined || text(sprint.state) !== "active") return [];
      const startDate = sprintDate(sprint.startDate);
      const endDate = sprintDate(sprint.endDate);
      return [
        {
          id,
          name: text(sprint.name) || `Sprint ${id}`,
          ...(startDate ? { startDate } : {}),
          ...(endDate ? { endDate } : {}),
        },
      ];
    });
  }

  async #agileIssues(route: string, jql: string | undefined): Promise<Issue[]> {
    const query = `fields=${BOARD_FIELDS.join(",")}${jql ? `&jql=${encodeURIComponent(jql)}` : ""}`;
    return (await this.#agileAll(`${route}?${query}`, "issues")).flatMap((raw) => parseIssue(raw) ?? []);
  }

  /** A sprint's issues, those the query keeps. */
  sprintIssues(sprintId: number, jql?: string): Promise<Issue[]> {
    return this.#agileIssues(`/sprint/${sprintId}/issue`, jql);
  }

  /** A board's issues (its filter), those the query keeps. */
  boardIssues(boardId: number, jql?: string): Promise<Issue[]> {
    return this.#agileIssues(`/board/${boardId}/issue`, jql);
  }

  /** A board's backlog: what is in no active sprint and not done, those the query keeps. */
  backlog(boardId: number, jql?: string): Promise<Issue[]> {
    return this.#agileIssues(`/board/${boardId}/backlog`, jql);
  }
}

export interface JiraManagerOptions {
  /** The file `jira_import_token_file` reads; `~/.jira_token.txt` by default. */
  tokenFile?: string;
  /** Per-request timeout; tests use a short one. */
  timeoutMs?: number;
}

/** A chat as a hand-off needs it. */
export interface JiraChat {
  title: string;
  status: ChatStatus;
  ownerUserId: string;
  approvals: readonly PendingApproval[];
  /** A bot's own chat: the issue goes to the bot instead. */
  bot: boolean;
}

/** The bots and chats a Jira task can be handed to, and where Vidar's GitHub App reaches. */
export interface JiraAgents {
  bot(botId: string): { handle: string; chatId?: string; state: BotState } | undefined;
  /** Wakes the bot with the brief, even when off; resolves with its chat. */
  wakeBot(botId: string, brief: string): Promise<string>;
  chat(chatId: string): JiraChat | undefined;
  /** Sends the brief as the chat's next message. */
  sendChat(chatId: string, brief: string): Promise<void>;
  /** The repositories Vidar's GitHub App is installed on, `owner/name`. */
  repositories(): readonly string[];
}

export interface JiraManagerDeps {
  db: ServiceDatabase;
  secrets: SecretStore;
  tasks: TaskManager;
  agents: JiraAgents;
  homeDir: string;
  /** The Vidar model (and account) used last, for drafting a comment when the task names none. */
  lastModel: () => { model: string; accountId?: string } | undefined;
  changed: () => void;
  options?: JiraManagerOptions;
}

export class JiraManager {
  readonly #deps: JiraManagerDeps;
  #settings: JiraSettings;
  #client: JiraClient | undefined;
  #state: JiraState = "off";
  #syncing: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;

  constructor(deps: JiraManagerDeps) {
    this.#deps = deps;
    const stored = obj(deps.db.getGatewayConfig(SETTINGS_ID));
    const interval = Number(stored.intervalMinutes);
    this.#settings = {
      ...(stored as Partial<JiraSettings>),
      intervalMinutes: Number.isInteger(interval) && interval >= 1 ? interval : JIRA_DEFAULT_INTERVAL_MINUTES,
      projectFolders: Object.fromEntries(
        Object.entries(obj(stored.projectFolders)).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    };
  }

  /** Reads the stored credentials and syncs once if Jira is connected. */
  async start(): Promise<void> {
    const stored = await this.#stored();
    if (this.#stopped || !text(stored.site) || !text(stored.email) || !text(stored.token)) return;
    this.#client = this.#newClient({
      site: text(stored.site),
      email: text(stored.email),
      token: text(stored.token),
    });
    this.#state = this.#settings.error ? "error" : "ok";
    this.#deps.changed();
    void this.sync().catch(() => {});
  }

  /** The credential store's entry; an unreadable one counts as none. */
  async #stored(): Promise<Json> {
    try {
      return obj(JSON.parse((await this.#deps.secrets.get(JIRA_SECRET)) ?? "{}"));
    } catch {
      return {};
    }
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }

  get connected(): boolean {
    return this.#client !== undefined;
  }

  view(): JiraView {
    const s = this.#settings;
    const projects = new Set(this.#deps.db.listJiraLinks().map((link) => link.jira.project));
    return {
      state: this.#state,
      ...(this.#client && s.site ? { site: s.site } : {}),
      ...(this.#client && s.email ? { email: s.email } : {}),
      ...(this.#client && s.account ? { account: s.account } : {}),
      ...(s.error ? { error: s.error } : {}),
      ...(s.lastSyncAt ? { lastSyncAt: s.lastSyncAt } : {}),
      intervalMinutes: s.intervalMinutes,
      projectFolders: s.projectFolders,
      projects: [...projects].sort(),
      statuses: Object.fromEntries(
        Object.entries(s.statuses ?? {}).map(([project, known]) => [project, known.list]),
      ),
      ask: s.ask === true,
    };
  }

  /**
   * Asks Jira who the account is, then stores the credentials and syncs. Without a token the stored one is
   * used (changing the site or e-mail).
   */
  async connect(params: { site: string; email: string; token?: string }): Promise<void> {
    const site = jiraSite(params.site);
    let token = params.token?.trim();
    if (!token) {
      const stored = await this.#stored();
      token = text(stored.token);
      if (!token) throw new RequestError("Give the Jira API token.");
    }
    const credentials: Credentials = { site, email: params.email.trim(), token };
    const client = this.#newClient(credentials);
    const me = await client.myself();
    await this.#deps.secrets.set(JIRA_SECRET, JSON.stringify(credentials));
    this.#client = client;
    const { error: _error, ...settings } = this.#settings;
    this.#settings = {
      ...settings,
      site,
      email: credentials.email,
      account: me.displayName,
      accountId: me.accountId,
    };
    this.#save();
    this.#state = "ok";
    this.#deps.changed();
    void this.sync().catch(() => {});
  }

  /** `connect` with the e-mail and token from the Tern plugin's file: e-mail first, token second. */
  async importTokenFile(site: string): Promise<void> {
    const path = this.#deps.options?.tokenFile ?? join(this.#deps.homeDir, ".jira_token.txt");
    let lines: string[];
    try {
      lines = (await readFile(path, "utf8"))
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      throw new RequestError(`No token file at ${path}.`);
    }
    const [email, token] = lines;
    // The file's content is never repeated in an error: it holds the token.
    if (lines.length !== 2 || !email?.includes("@") || !token)
      throw new RequestError(`${path} must hold the Jira e-mail and the API token, on two lines.`);
    await this.connect({ site, email, token });
  }

  async test(): Promise<string> {
    const me = await this.#require().myself();
    return `Connected as ${me.displayName}${me.email ? ` (${me.email})` : ""}.`;
  }

  /** Forgets the token and stops syncing; Jira tasks stay on the board, their links too. */
  async remove(): Promise<void> {
    clearTimeout(this.#timer);
    await this.#deps.secrets.delete(JIRA_SECRET);
    this.#client = undefined;
    const { intervalMinutes, projectFolders, ask } = this.#settings;
    this.#settings = { intervalMinutes, projectFolders, ...(ask ? { ask } : {}) };
    this.#save();
    this.#state = "off";
    this.#deps.changed();
  }

  /** "Ask before writing to Jira"; a session's tools read it at each call. */
  setAsk(ask: boolean): void {
    if (ask) this.#settings.ask = true;
    else delete this.#settings.ask;
    this.#save();
    this.#deps.changed();
  }

  setInterval(minutes: number): void {
    this.#settings.intervalMinutes = minutes;
    this.#save();
    if (this.#client && !this.#syncing) this.#schedule();
    this.#deps.changed();
  }

  /**
   * A project's default folder, checked and stored canonical; Jira tasks of that project without a folder
   * take it at once. Without a folder the mapping goes.
   */
  setProjectFolder(project: string, folder: string | undefined): void {
    const key = project.trim().toUpperCase();
    if (folder === undefined) {
      delete this.#settings.projectFolders[key];
    } else {
      const canonical = resolveFolder(folder);
      this.#settings.projectFolders[key] = canonical;
      for (const link of this.#deps.db.listJiraLinks()) {
        const row = link.jira.project === key ? this.#deps.db.getTask(link.taskId) : undefined;
        if (row && row.task.cwd === undefined && row.task.machineId === undefined)
          this.#deps.db.saveTask({
            ...row,
            task: { ...row.task, cwd: canonical },
            updatedAt: new Date().toISOString(),
          });
      }
    }
    this.#save();
    this.#deps.changed();
  }

  /** One sync at a time: a request during a sync waits for it. Rejects with why it failed. */
  sync(): Promise<void> {
    this.#syncing ??= this.#sync().finally(() => {
      this.#syncing = undefined;
      if (this.#client) this.#schedule();
    });
    return this.#syncing;
  }

  async #sync(): Promise<void> {
    const client = this.#require();
    clearTimeout(this.#timer);
    this.#state = "syncing";
    this.#deps.changed();
    try {
      const issues = await client.search(JIRA_SCOPE_JQL);
      if (this.#client !== client) return;
      const now = new Date().toISOString();
      const links = new Map(this.#deps.db.listJiraLinks().map((link) => [link.issueId, link]));
      const defaults = this.#newTaskDefaults();
      for (const issue of issues) {
        this.#mirror(client.site, issue, links.get(issue.id), now, true, defaults);
        links.delete(issue.id);
      }
      // Left the scope: the task stays, marked as no longer assigned.
      for (const link of links.values())
        if (link.jira.inScope)
          this.#deps.db.saveJiraLink({ ...link, jira: { ...link.jira, inScope: false } });
      await this.#syncStatuses(client, issues);
      if (this.#client !== client) return;
      delete this.#settings.error;
      this.#settings.lastSyncAt = now;
      this.#state = "ok";
    } catch (error) {
      this.#settings.error =
        error instanceof RequestError ? error.message : "The sync hit an unexpected error.";
      if (!(error instanceof RequestError))
        console.error("Jira sync failed:", error instanceof Error ? error.message : error);
      this.#state = this.#client ? "error" : "off";
      throw error;
    } finally {
      this.#save();
      this.#deps.changed();
    }
  }

  /** Each project's statuses: asked again every few hours, or when an issue shows one not known yet. */
  async #syncStatuses(client: JiraClient, issues: readonly Issue[]): Promise<void> {
    const stored = this.#settings.statuses ?? {};
    const now = Date.now();
    for (const project of new Set(issues.map((issue) => issue.project))) {
      const known = stored[project];
      const unseen = issues.some(
        (issue) => issue.project === project && !known?.list.some((status) => status.name === issue.status),
      );
      if (known && !unseen && now - Date.parse(known.at) < STATUSES_MS) continue;
      try {
        const list = await client.statuses(project);
        if (list.length > 0) stored[project] = { at: new Date(now).toISOString(), list };
      } catch (error) {
        // Without the project's statuses the board shows the ones its issues have.
        if (!(error instanceof RequestError)) throw error;
      }
    }
    this.#settings.statuses = stored;
  }

  /** What a new Jira task works with: the engine, model and account of the newest task on this computer. */
  #newTaskDefaults(): Pick<Task, "engine" | "model" | "accountId"> {
    const template = this.#deps.db.listTasks().find((row) => row.task.machineId === undefined)?.task;
    if (!template) return { engine: "claude" satisfies EngineId };
    return {
      engine: template.engine,
      ...(template.model === undefined ? {} : { model: template.model }),
      ...(template.accountId === undefined ? {} : { accountId: template.accountId }),
    };
  }

  /** Creates or updates the task of an issue. Jira's fields win; the column moves only with the category. */
  #mirror(
    site: string,
    issue: Issue,
    link: JiraLinkRow | undefined,
    now: string,
    inScope: boolean,
    defaults: Pick<Task, "engine" | "model" | "accountId">,
  ): void {
    const { db } = this.#deps;
    const jira: TaskJira = {
      key: issue.key,
      url: `${site}/browse/${issue.key}`,
      project: issue.project,
      issueType: issue.issueType,
      status: issue.status,
      statusCategory: issue.statusCategory,
      ...(issue.priority ? { priority: issue.priority } : {}),
      ...(issue.assignee ? { assignee: issue.assignee } : {}),
      updated: issue.updated,
      syncedAt: now,
      inScope,
    };
    const title = issue.summary.slice(0, TITLE_MAX).trim() || issue.key;
    const description = issue.description.slice(0, DESCRIPTION_MAX);
    const priority = priorityOf(issue.priority);
    const row = link && db.getTask(link.taskId);
    let taskId: string;
    if (row) {
      taskId = row.task.id;
      const status: TaskStatus =
        link.jira.statusCategory === issue.statusCategory ? row.task.status : COLUMN[issue.statusCategory];
      const { task } = row;
      if (
        task.title !== title ||
        task.description !== description ||
        task.priority !== priority ||
        task.status !== status
      )
        db.saveTask({ ...row, task: { ...task, title, description, priority, status }, updatedAt: now });
    } else {
      taskId = crypto.randomUUID();
      const folder = this.#settings.projectFolders[issue.project];
      db.saveTask({
        task: {
          id: taskId,
          title,
          description,
          ...defaults,
          ...(folder === undefined ? {} : { cwd: folder }),
          status: COLUMN[issue.statusCategory],
          priority,
          labels: [],
        },
        ownerUserId: OWNER_USER_ID,
        createdAt: now,
        updatedAt: now,
      });
    }
    db.saveJiraLink({ taskId, issueId: issue.id, jira });
  }

  /** Reads the task's issue again and mirrors it, keeping whether it is in scope. */
  async #refresh(link: JiraLinkRow): Promise<Issue> {
    const client = this.#require();
    const issue = await client.issue(link.jira.key);
    this.#mirror(
      client.site,
      issue,
      link,
      new Date().toISOString(),
      link.jira.inScope,
      this.#newTaskDefaults(),
    );
    this.#deps.changed();
    return issue;
  }

  /**
   * The issue a request names: a Jira task's (its link), or a board issue by key (linked when a task
   * mirrors it).
   */
  #target(ref: IssueRef): { key: string; link?: JiraLinkRow } {
    if ((ref.taskId === undefined) === (ref.key === undefined))
      throw new RequestError("Name the issue by its task or by its key.");
    if (ref.taskId !== undefined) {
      const link = this.#linked(ref.taskId);
      return { key: link.jira.key, link };
    }
    const key = (ref.key as string).trim().toUpperCase();
    if (!KEY.test(key)) throw new RequestError(`${ref.key} is not a Jira issue key.`);
    const link = this.#deps.db.listJiraLinks().find((known) => known.jira.key === key);
    return link ? { key, link } : { key };
  }

  async issue(ref: IssueRef): Promise<JiraIssueDetail> {
    const target = this.#target(ref);
    const client = this.#require();
    const [issue, comments] = await Promise.all([
      target.link ? this.#refresh(target.link) : client.issue(target.key),
      client.comments(target.key),
    ]);
    return {
      key: issue.key,
      url: `${this.#require().site}/browse/${issue.key}`,
      summary: issue.summary,
      status: issue.status,
      statusCategory: issue.statusCategory,
      issueType: issue.issueType,
      ...(issue.priority ? { priority: issue.priority } : {}),
      ...(issue.assignee ? { assignee: issue.assignee } : {}),
      description: issue.description,
      comments: comments.map(
        ({ id, authorId, author, created, body }): JiraComment => ({
          id,
          author,
          created,
          body,
          mine: authorId !== "" && authorId === this.#settings.accountId,
        }),
      ),
      actions: this.#deps.db.day.jiraActions(issue.key, ACTIONS_SHOWN).map(actionView),
    };
  }

  async comment(ref: IssueRef, markdown: string): Promise<void> {
    await this.#comment(this.#target(ref).key, markdown, YOU);
  }

  async #comment(key: string, markdown: string, writer: Writer): Promise<string> {
    const commentId = await this.#require().addComment(key, markdown);
    this.#record(key, "comment", markdown, writer, commentId ? { kind: "comment", commentId } : undefined);
    return commentId;
  }

  /**
   * What was written to Jira and how to take it back: the issue panel's log, the chat's undo, and the Today
   * page (Jira keeps no list of what the user did on a day).
   */
  #record(key: string, kind: JiraActivity["kind"], text: string, writer: Writer, undo?: JiraUndo): void {
    this.#deps.db.day.addJiraActivity({
      at: new Date().toISOString(),
      key,
      kind,
      text,
      by: writer.by,
      ...(writer.by === "agent"
        ? { ...writer.conversation, ...(writer.callId ? { callId: writer.callId } : {}) }
        : {}),
      ...(undo ? { undo } : {}),
    });
  }

  /**
   * Takes back one write: deletes the comment (only one posted through Vidar, so only the account's own),
   * moves the issue back to the status it left, assigns it back, or puts the old field values back.
   */
  async undo(ref: {
    actionId?: number | undefined;
    callId?: string | undefined;
    chatId?: string | undefined;
    runId?: string | undefined;
  }): Promise<void> {
    const { day } = this.#deps.db;
    const conversation =
      ref.chatId !== undefined
        ? { chatId: ref.chatId }
        : ref.runId !== undefined
          ? { runId: ref.runId }
          : undefined;
    if (ref.actionId === undefined && (ref.callId === undefined || conversation === undefined))
      throw new RequestError("Name the Jira write by its id, or by the tool call with its chat or run.");
    const found =
      ref.actionId !== undefined
        ? day.jiraAction(ref.actionId)
        : ref.callId !== undefined && conversation !== undefined
          ? day.jiraActionOfCall(ref.callId, conversation)
          : undefined;
    if (!found) throw new RequestError("No such write to Jira.");
    if (found.undoneAt !== undefined) throw new RequestError("This was already taken back.");
    const undo = undoOf(found.undo);
    if (!undo) throw new RequestError("Jira does not let Vidar take this one back; change it in Jira.");
    const client = this.#require();
    const { key } = found;
    switch (undo.kind) {
      case "comment":
        await client.deleteComment(key, undo.commentId);
        break;
      case "move": {
        const back = (await client.transitions(key)).find(
          (transition) => transition.toId === undo.statusId || transition.to === undo.status,
        );
        if (!back)
          throw new RequestError(
            `Jira allows no transition back to "${undo.status}" for ${key} now; move it in Jira.`,
          );
        await client.transition(key, back.id);
        break;
      }
      case "assign":
        await client.setAssignee(key, undo.accountId);
        break;
      case "edit":
        await client.editFields(key, undo.fields);
        break;
    }
    day.markJiraUndone(found.id, new Date().toISOString());
    const link = this.#deps.db.listJiraLinks().find((known) => known.jira.key === key);
    if (link && undo.kind !== "comment") await this.#refresh(link);
    this.#deps.changed();
  }

  async transitions(ref: IssueRef): Promise<JiraTransition[]> {
    return this.#require().transitions(this.#target(ref).key);
  }

  /**
   * Moves a Jira task into one of Jira's columns: already there in Jira, only the card moves; one transition
   * into it is applied; several are returned to choose from; none is refused.
   */
  async move(taskId: string, column: JiraColumn): Promise<JiraTransition[] | undefined> {
    const link = this.#linked(taskId);
    if (COLUMN[link.jira.statusCategory] === column) {
      const row = this.#deps.db.getTask(taskId);
      if (row && row.task.status !== column) {
        this.#deps.db.saveTask({
          ...row,
          task: { ...row.task, status: column },
          updatedAt: new Date().toISOString(),
        });
        this.#deps.changed();
      }
      return undefined;
    }
    const all = await this.#require().transitions(link.jira.key);
    const into = all.filter((transition) => COLUMN[transition.toCategory] === column);
    if (into.length === 0) {
      const offered = all.map((transition) => `${transition.name} → ${transition.to}`).join(", ");
      throw new RequestError(
        `Jira allows no transition from "${link.jira.status}" to ${COLUMN_NAME[column]} for ${link.jira.key}${offered ? ` (it offers: ${offered})` : ""}.`,
      );
    }
    if (into.length > 1) return into;
    await this.#apply({ key: link.jira.key, link }, into[0] as JiraTransition);
    return undefined;
  }

  async transition(ref: IssueRef, transitionId: string): Promise<void> {
    const target = this.#target(ref);
    const chosen = (await this.#require().transitions(target.key)).find(
      (transition) => transition.id === transitionId,
    );
    if (!chosen) throw new RequestError("Jira no longer offers this transition; the issue may have changed.");
    await this.#apply(target, chosen);
  }

  /** Applies a transition and, for a Jira task, reads its issue back. */
  async #apply(
    target: { key: string; link?: JiraLinkRow },
    transition: { id: string; to: string },
    writer: Writer = YOU,
  ): Promise<void> {
    const client = this.#require();
    const before = await client.issue(target.key);
    await client.transition(target.key, transition.id);
    this.#record(target.key, "move", transition.to, writer, {
      kind: "move",
      statusId: before.statusId,
      status: before.status,
    });
    if (target.link) await this.#refresh(target.link);
  }

  /** The projects the Jira page offers: those of the synced issues and those with a default folder. */
  #projects(): string[] {
    const projects = new Set(this.#deps.db.listJiraLinks().map((link) => link.jira.project));
    for (const project of Object.keys(this.#settings.projectFolders)) projects.add(project);
    return [...projects].sort();
  }

  /** Board issues as the page shows them, with the Jira task that mirrors each, if any. */
  #boardIssues(site: string, issues: readonly Issue[]): JiraBoardIssue[] {
    const tasks = new Map(this.#deps.db.listJiraLinks().map((link) => [link.issueId, link.taskId]));
    const seen = new Set<string>();
    return issues.flatMap((issue): JiraBoardIssue[] => {
      if (seen.has(issue.id)) return [];
      seen.add(issue.id);
      const taskId = tasks.get(issue.id);
      return [
        {
          key: issue.key,
          url: `${site}/browse/${issue.key}`,
          summary: issue.summary,
          project: issue.project,
          issueType: issue.issueType,
          status: issue.status,
          statusId: issue.statusId,
          statusCategory: issue.statusCategory,
          ...(issue.priority ? { priority: issue.priority } : {}),
          ...(issue.assignee ? { assignee: issue.assignee } : {}),
          mine: issue.assigneeId !== undefined && issue.assigneeId === this.#settings.accountId,
          updated: issue.updated,
          ...(taskId === undefined ? {} : { taskId }),
        },
      ];
    });
  }

  /**
   * The Jira page's board, read from Jira Software now: the project's chosen board, else its first scrum
   * board, else its first; its columns; the issues of its active sprints (issues of closed sprints never
   * show), or a kanban board's not-done and recently done ones. `mine` keeps the owner's. Without Jira
   * Software (the Agile API answers 404) `agile` is false.
   */
  async board(params: { project?: string; mine: boolean }): Promise<JiraBoardView> {
    const client = this.#require();
    const projects = this.#projects();
    const asked = params.project?.trim().toUpperCase();
    const project = asked || projects[0];
    const empty = {
      projects,
      ...(project ? { project } : {}),
      boards: [],
      columns: [],
      sprints: [],
      issues: [],
    };
    let found: SiteBoard[];
    try {
      found = await client.boards(project);
    } catch (error) {
      if (error instanceof JiraHttpError && error.status === 404) return { agile: false, ...empty };
      throw error;
    }
    const boards = found.map(({ id, name, type }) => ({ id, name, type }));
    const stored = project ? this.#settings.boards?.[project] : undefined;
    const board =
      boards.find((known) => known.id === stored) ??
      boards.find((known) => known.type === "scrum") ??
      boards[0];
    if (!board) return { agile: true, ...empty };
    const shown = project ?? found.find((known) => known.id === board.id)?.project;
    const mine = params.mine ? MINE_JQL : undefined;
    const columns = await client.columns(board.id);
    let sprints: JiraSprint[] | undefined;
    if (board.type !== "kanban")
      try {
        sprints = await client.activeSprints(board.id);
      } catch (error) {
        // A board without sprints (a team-managed kanban board) shows its issues like a kanban board's.
        if (!(error instanceof JiraHttpError && error.status === 400)) throw error;
      }
    const issues = sprints
      ? (await Promise.all(sprints.map((sprint) => client.sprintIssues(sprint.id, mine)))).flat()
      : await client.boardIssues(board.id, mine ? `${mine} AND (${JIRA_KANBAN_JQL})` : JIRA_KANBAN_JQL);
    return {
      agile: true,
      projects,
      ...(shown ? { project: shown } : {}),
      boards,
      board,
      columns,
      sprints: sprints ?? [],
      issues: this.#boardIssues(client.site, issues),
    };
  }

  /** The board's backlog: never in its columns. `mine` keeps the owner's. */
  async backlog(boardId: number, mine: boolean): Promise<JiraBoardIssue[]> {
    const client = this.#require();
    return this.#boardIssues(client.site, await client.backlog(boardId, mine ? MINE_JQL : undefined));
  }

  /** Which of a project's boards the Jira page shows. */
  setBoard(project: string, boardId: number): void {
    this.#settings.boards = { ...this.#settings.boards, [project.trim().toUpperCase()]: boardId };
    this.#save();
    this.#deps.changed();
  }

  /**
   * Starts a vidar-engine run in the task's folder that reads the issue, looks at the folder and posts a
   * short progress comment (asked first only with `ask` on). Model and account: the task's, else the last used.
   */
  draftComment(taskId: string): string {
    const link = this.#linked(taskId);
    const row = this.#deps.db.getTask(taskId);
    if (!row) throw new RequestError("This task no longer exists.");
    const { task } = row;
    if (task.machineId !== undefined)
      throw new RequestError("Comments are drafted on this computer; this task works on another machine.");
    const chosen =
      task.engine === "vidar" && task.model !== undefined
        ? { model: task.model, ...(task.accountId === undefined ? {} : { accountId: task.accountId }) }
        : this.#deps.lastModel();
    if (!chosen)
      throw new RequestError(
        "No model to use yet: give the task Vidar's engine and a model, or start a chat first.",
      );
    const params: RunParams = {
      engine: "vidar",
      prompt: draftPrompt(link.jira.key, task.title),
      model: chosen.model,
      ...(chosen.accountId === undefined ? {} : { accountId: chosen.accountId }),
      ...(task.cwd === undefined ? {} : { cwd: task.cwd }),
      ownerUserId: OWNER_USER_ID,
    };
    return this.#deps.tasks.startQuiet(taskId, params);
  }

  /**
   * Sets a Jira task's folder (the task's own, checked) and the repository its pull request goes to; `null`
   * clears one. Returns a warning when Vidar's GitHub App is not installed on that repository.
   */
  assign(taskId: string, change: { folder?: string | null; repo?: string | null }): string | undefined {
    this.#linked(taskId);
    const row = this.#deps.db.getTask(taskId);
    if (!row) throw new RequestError("This task no longer exists.");
    const repo = change.repo === undefined || change.repo === null ? change.repo : cleanRepo(change.repo);
    if (change.folder !== undefined) {
      const { cwd: _cwd, ...task } = row.task;
      // `set` checks the folder on this computer and keeps what Jira owns.
      this.#deps.tasks.set(change.folder === null ? task : { ...task, cwd: change.folder });
    }
    if (repo !== undefined) {
      const { repo: _repo, ...kept } = this.#assignment(taskId);
      this.#deps.db.saveJiraAssignment(repo === null ? kept : { ...kept, repo });
      this.#deps.changed();
    }
    if (typeof repo !== "string") return undefined;
    const installed = this.#deps.agents
      .repositories()
      .some((known) => known.toLowerCase() === repo.toLowerCase());
    return installed
      ? undefined
      : `Vidar's GitHub App is not installed on ${repo}: an agent cannot push there or open a pull request until it is (Settings › GitHub).`;
  }

  /**
   * The brief for whoever gets the task's issue: read from Jira now, else from the last sync (and the brief
   * says so).
   */
  async brief(taskId: string, target: BriefTarget): Promise<string> {
    const link = this.#linked(taskId);
    const row = this.#deps.db.getTask(taskId);
    if (!row) throw new RequestError("This task no longer exists.");
    let live: { issue: Issue; comments: IssueComment[] } | undefined;
    try {
      const [issue, comments] = await Promise.all([
        this.#refresh(link),
        this.#require().comments(link.jira.key),
      ]);
      live = { issue, comments };
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
    }
    const { jira } = link;
    const priority = live ? live.issue.priority : jira.priority;
    const repo = this.#deps.db.getJiraAssignment(taskId)?.repo;
    return issueBrief({
      key: live?.issue.key ?? jira.key,
      summary: live?.issue.summary ?? row.task.title,
      url: jira.url,
      status: live?.issue.status ?? jira.status,
      issueType: live?.issue.issueType ?? jira.issueType,
      ...(priority ? { priority } : {}),
      description: live?.issue.description ?? row.task.description,
      comments: live?.comments ?? [],
      ...(row.task.cwd === undefined || row.task.machineId !== undefined ? {} : { folder: row.task.cwd }),
      ...(repo ? { repo } : {}),
      target,
      live: live !== undefined,
    });
  }

  /** Starts a new session for the Jira task on its engine, model and account, the brief as its prompt. */
  async startSession(taskId: string, startedBy?: string): Promise<string> {
    const row = this.#deps.db.getTask(taskId);
    if (!row) throw new RequestError("This task no longer exists.");
    const prompt = await this.brief(taskId, { to: "session", engine: row.task.engine });
    return this.#deps.tasks.start(taskId, startedBy, prompt);
  }

  /**
   * Hands the Jira task to a bot (the card becomes the bot's and it wakes with the brief) or to an open chat
   * of the owner's (the brief is its next message), and records it. Resolves with the chat that got it.
   */
  async hand(taskId: string, to: { botId?: string; chatId?: string }): Promise<string> {
    if ((to.botId === undefined) === (to.chatId === undefined))
      throw new RequestError("Hand the issue to one bot or one chat.");
    this.#linked(taskId);
    const row = this.#deps.db.getTask(taskId);
    if (!row) throw new RequestError("This task no longer exists.");
    if (row.task.machineId !== undefined)
      throw new RequestError(
        "This task works on another computer; bots and chats work on this one. Clear its machine first.",
      );
    const { agents } = this.#deps;
    if (to.botId !== undefined && !agents.bot(to.botId)) throw new RequestError("This bot no longer exists.");
    if (to.chatId !== undefined) {
      const chat = agents.chat(to.chatId);
      if (!chat || chat.ownerUserId !== OWNER_USER_ID) throw new RequestError("This chat no longer exists.");
      if (chat.bot) throw new RequestError("This chat is a bot's: hand the issue to the bot instead.");
    }
    const brief = await this.brief(taskId, { to: to.botId === undefined ? "chat" : "bot" });
    const now = new Date().toISOString();
    // The card is the bot's (its card tool moves it), or no bot's once it goes to a chat. Saved without
    // `tasks.set`: that would wake the bot a second time, with the card's text.
    const current = this.#deps.db.getTask(taskId);
    if (current && current.task.botId !== to.botId) {
      const { botId: _botId, ...task } = current.task;
      this.#deps.db.saveTask({
        ...current,
        task: to.botId === undefined ? task : { ...task, botId: to.botId },
        updatedAt: now,
      });
    }
    let chatId: string;
    if (to.botId !== undefined) chatId = await agents.wakeBot(to.botId, brief);
    else {
      chatId = to.chatId as string;
      await agents.sendChat(chatId, brief);
    }
    const { agent: _agent, ...kept } = this.#assignment(taskId);
    this.#deps.db.saveJiraAssignment({
      ...kept,
      agent:
        to.botId === undefined
          ? { kind: "chat", id: chatId, handedAt: now }
          : { kind: "bot", id: to.botId, handedAt: now },
    });
    this.#deps.changed();
    return chatId;
  }

  /** Forgets who the task was handed to, its bot too; what the bot or chat was told stays with it. */
  unhand(taskId: string): void {
    this.#linked(taskId);
    const { agent: _agent, ...kept } = this.#assignment(taskId);
    this.#deps.db.saveJiraAssignment(kept);
    const row = this.#deps.db.getTask(taskId);
    if (row?.task.botId !== undefined) {
      const { botId: _botId, ...task } = row.task;
      this.#deps.db.saveTask({ ...row, task, updatedAt: new Date().toISOString() });
    }
    this.#deps.changed();
  }

  #assignment(taskId: string): JiraAssignmentRow {
    return this.#deps.db.getJiraAssignment(taskId) ?? { taskId };
  }

  /**
   * The assignments of Jira tasks as the board shows them. The card's bot is the task's `botId` (set by a
   * hand-off, the engineer's auto-hand or the task dialog); a chat comes from the hand-off alone. A bot
   * that was removed (which frees its cards) shows as gone; one taken off the card in the task dialog not.
   */
  assignments(linked: readonly { task: Task; jira: TaskJira }[]): Map<string, JiraAssignment> {
    const stored = new Map(this.#deps.db.listJiraAssignments().map((row) => [row.taskId, row]));
    const found = new Map<string, JiraAssignment>();
    for (const { task, jira } of linked) {
      const row = stored.get(task.id);
      const handed: { kind: "bot" | "chat"; id: string; handedAt?: string } | undefined =
        task.botId !== undefined
          ? {
              kind: "bot",
              id: task.botId,
              ...(row?.agent?.kind === "bot" && row.agent.id === task.botId
                ? { handedAt: row.agent.handedAt }
                : {}),
            }
          : row?.agent?.kind === "chat" ||
              (row?.agent?.kind === "bot" && !this.#deps.agents.bot(row.agent.id))
            ? row.agent
            : undefined;
      const agent = handed && this.#handoff(handed, jira.key);
      if (row?.repo || agent)
        found.set(task.id, { ...(row?.repo ? { repo: row.repo } : {}), ...(agent ? { agent } : {}) });
    }
    return found;
  }

  #handoff(handed: { kind: "bot" | "chat"; id: string; handedAt?: string }, key: string): JiraHandoff {
    const { agents } = this.#deps;
    // An approval concerns the issue when it names it: with "Ask before writing to Jira" on, a `jira_comment`
    // says "Comment on ABC-1".
    const about = (chat: JiraChat | undefined) =>
      chat ? chat.approvals.filter((approval) => approval.summary.includes(key)) : [];
    const base = {
      id: handed.id,
      ...(handed.handedAt === undefined ? {} : { handedAt: handed.handedAt }),
    };
    if (handed.kind === "bot") {
      const bot = agents.bot(handed.id);
      const chat = bot?.chatId === undefined ? undefined : agents.chat(bot.chatId);
      return {
        kind: "bot",
        ...base,
        gone: bot === undefined,
        name: bot ? `@${bot.handle}` : handed.id,
        ...(bot ? { state: bot.state } : {}),
        ...(chat && bot?.chatId ? { chatId: bot.chatId } : {}),
        approvals: about(chat),
      };
    }
    const chat = agents.chat(handed.id);
    return {
      kind: "chat",
      ...base,
      gone: chat === undefined,
      title: chat?.title ?? "",
      ...(chat ? { status: chat.status } : {}),
      approvals: about(chat),
    };
  }

  /**
   * The tools' view of Jira for one session: `linkedKey` names the issue its task mirrors, `conversation` the
   * chat or run whose calls write (so the chat can offer each write's undo). Only issues in the synced scope
   * can be read or written. Every write is recorded with its undo.
   */
  access(
    linkedKey: () => string | undefined,
    conversation?: { chatId: string } | { runId: string },
  ): JiraAccess {
    const inScope = (key: string) =>
      this.#deps.db.listJiraLinks().some((link) => link.jira.key === key && link.jira.inScope);
    // Checked again at each write: the issue may have left the scope while an approval waited.
    const scoped = (key: string) => {
      if (!inScope(key)) throw new RequestError(`${key} is no longer assigned to the user.`);
      return this.#require();
    };
    const writer = (callId: string | undefined): Writer => ({ by: "agent", callId, conversation });
    const transitions = async (key: string) =>
      (await this.#require().transitions(key)).map(({ id, name, to }) => ({ id, name, to }));
    return {
      linkedKey,
      inScope,
      ask: () => this.#settings.ask === true,
      transitions,
      issue: async (key): Promise<JiraIssueForAgent> => {
        const client = this.#require();
        const [issue, comments, offered] = await Promise.all([
          client.issue(key),
          client.comments(key),
          transitions(key),
        ]);
        return {
          key: issue.key,
          url: `${client.site}/browse/${issue.key}`,
          summary: issue.summary,
          status: issue.status,
          issueType: issue.issueType,
          ...(issue.priority ? { priority: issue.priority } : {}),
          ...(issue.assignee ? { assignee: issue.assignee } : {}),
          labels: issue.labels,
          description: issue.description,
          comments: comments
            .slice(-AGENT_COMMENTS)
            .map(({ author, created, body }) => ({ author, created, body })),
          transitions: offered,
        };
      },
      comment: async (key, markdown, callId) => {
        const client = scoped(key);
        const id = await this.#comment(key, markdown, writer(callId));
        return `Posted the comment on ${key}: ${client.site}/browse/${key}${id ? `?focusedCommentId=${id}` : ""}`;
      },
      transition: async (key, transition, callId) => {
        scoped(key);
        const link = this.#deps.db.listJiraLinks().find((known) => known.jira.key === key);
        await this.#apply({ key, ...(link ? { link } : {}) }, transition, writer(callId));
        return `Moved ${key} to ${transition.to}.`;
      },
      assign: async (key, who, callId) => {
        const client = scoped(key);
        const to =
          who === null
            ? { accountId: null, name: "nobody" }
            : who.toLowerCase() === "me"
              ? { accountId: this.#me(), name: this.#settings.account ?? "the user" }
              : await this.#person(client, key, who);
        const before = await client.issue(key);
        await client.setAssignee(key, to.accountId);
        this.#record(key, "assign", to.name, writer(callId), {
          kind: "assign",
          accountId: before.assigneeId ?? null,
          name: before.assignee ?? "nobody",
        });
        return to.accountId === null ? `${key} is unassigned now.` : `Assigned ${key} to ${to.name}.`;
      },
      edit: async (key, fields, callId) => {
        const client = scoped(key);
        const before = await client.rawFields(key, EDITABLE);
        const sent: Record<string, unknown> = {
          ...(fields.summary === undefined ? {} : { summary: fields.summary }),
          ...(fields.description === undefined ? {} : { description: markdownToAdf(fields.description) }),
          ...(fields.priority === undefined ? {} : { priority: { name: fields.priority } }),
          ...(fields.labels === undefined ? {} : { labels: fields.labels }),
        };
        await client.editFields(key, sent);
        const old: Record<string, unknown> = {};
        for (const name of Object.keys(sent)) {
          const value = before[name] ?? null;
          // A priority goes back by its id: its name may be translated.
          old[name] = name === "priority" && value !== null ? { id: text(obj(value).id) } : value;
        }
        const changed = [
          fields.summary === undefined ? [] : [`summary "${fields.summary}"`],
          fields.priority === undefined ? [] : [`priority ${fields.priority}`],
          fields.labels === undefined ? [] : [`labels ${fields.labels.join(", ") || "none"}`],
          fields.description === undefined ? [] : ["description"],
        ].flat();
        // The log names the fields only (the app says them in the user's language); Jira has the values.
        this.#record(key, "edit", Object.keys(sent).join(", "), writer(callId), {
          kind: "edit",
          fields: old,
        });
        const link = this.#deps.db.listJiraLinks().find((known) => known.jira.key === key);
        if (link) await this.#refresh(link);
        return `Changed ${key}'s ${changed.join(", ")}.`;
      },
    };
  }

  #me(): string {
    if (!this.#settings.accountId)
      throw new RequestError("Jira's account is not known yet: sync Jira first.");
    return this.#settings.accountId;
  }

  /** The one assignable person a name or e-mail means; several or none is the agent's to sort out. */
  async #person(client: JiraClient, key: string, who: string): Promise<{ accountId: string; name: string }> {
    const found = await client.assignable(key, who);
    const wanted = who.toLowerCase();
    const exact = found.filter(
      (user) => user.name.toLowerCase() === wanted || user.email?.toLowerCase() === wanted,
    );
    const chosen = exact.length === 1 ? exact[0] : found.length === 1 ? found[0] : undefined;
    if (chosen) return chosen;
    throw new RequestError(
      found.length === 0
        ? `No one Jira lets ${key} be assigned to matches "${who}".`
        : `Several people match "${who}": ${found.map((user) => user.name).join(", ")}. Give the full name or e-mail.`,
    );
  }

  /** The Jira key of the task a run was started for, if that task is a Jira task. */
  keyOfRun(runId: string): string | undefined {
    const taskId = this.#deps.db.taskForRun(runId);
    return taskId === undefined ? undefined : this.#deps.db.getJiraLink(taskId)?.jira.key;
  }

  #linked(taskId: string): JiraLinkRow {
    const link = this.#deps.db.getJiraLink(taskId);
    if (!link) throw new RequestError("This task is not linked to a Jira issue.");
    return link;
  }

  #require(): JiraClient {
    if (!this.#client) throw new RequestError("Jira is not connected: connect it on the Jira page.");
    return this.#client;
  }

  #newClient(credentials: Credentials): JiraClient {
    return new JiraClient(
      credentials.site,
      credentials.email,
      credentials.token,
      this.#deps.options?.timeoutMs,
    );
  }

  #schedule(): void {
    clearTimeout(this.#timer);
    if (this.#stopped) return;
    this.#timer = setTimeout(() => void this.sync().catch(() => {}), this.#settings.intervalMinutes * 60_000);
    this.#timer.unref?.();
  }

  #save(): void {
    this.#deps.db.setGatewayConfig(SETTINGS_ID, this.#settings);
  }
}

/** What the drafting run is asked to do. */
export function draftPrompt(key: string, title: string): string {
  return [
    `Write a progress comment for Jira issue ${key} ("${title}").`,
    `1. Read the issue and its recent comments with jira_issue (key ${key}).`,
    "2. Look at this folder, the repository the issue is worked on in: recent commits, uncommitted changes and the files the issue is about. Change nothing.",
    `3. Post one concise comment with jira_comment (key ${key}): what is done, what is next, open questions. Markdown, at most about 120 words, no greeting, nothing the earlier comments already say. The user sees it on the issue and can take it back.`,
  ].join("\n");
}

/** A stored write as the issue panel lists it. */
function actionView(row: JiraActivityRow): JiraAction {
  return {
    id: row.id,
    at: row.at,
    key: row.key,
    kind: row.kind,
    text: row.text,
    by: row.by,
    ...(row.chatId === undefined ? {} : { chatId: row.chatId }),
    ...(row.runId === undefined ? {} : { runId: row.runId }),
    ...(row.callId === undefined ? {} : { callId: row.callId }),
    undoable: row.undoneAt === undefined && undoOf(row.undo) !== undefined,
    ...(row.undoneAt === undefined ? {} : { undoneAt: row.undoneAt }),
  };
}
