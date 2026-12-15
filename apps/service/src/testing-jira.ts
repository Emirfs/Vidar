/**
 * A fake Jira Cloud for tests and visual checks: a local Bun server with the REST v3 calls Vidar makes
 * (myself, search/jql, issue, comments, transitions, a project's statuses, editing fields, the assignee and
 * the people it may be, deleting a comment), Jira Software's Agile calls
 * (boards, a board's configuration, sprints, a sprint's issues, a board's issues and backlog; all 404 when
 * `agile` is off), Basic auth, and a log of every request. Never a real Jira.
 */
import type { AdfNode } from "./adf.ts";

export interface FakeTransition {
  id: string;
  name: string;
  to: string;
  category: "new" | "indeterminate" | "done";
}

export interface FakeIssue {
  id: string;
  key: string;
  summary: string;
  description?: AdfNode;
  status: string;
  category: "new" | "indeterminate" | "done";
  issueType?: string;
  priority?: string;
  updated?: string;
  /** In the search's scope (assigned to the account, not done long ago). */
  assigned?: boolean;
  /** Who it is assigned to when not the account; unassigned without. */
  otherAssignee?: string;
  labels?: string[];
  /** The sprint it is in; without one (or in a future sprint) it is in its board's backlog unless done. */
  sprint?: number;
  /** What Jira offers from the current status; applying one changes the status. */
  transitions?: FakeTransition[];
  comments?: { id: string; author: string; authorId: string; created: string; body: AdfNode }[];
}

/** A board of a project: its columns name the statuses (by name here, by id in Jira's answer). */
export interface FakeBoard {
  id: number;
  name: string;
  type: "scrum" | "kanban" | "simple";
  project: string;
  columns: { name: string; statuses: string[] }[];
}

export interface FakeSprint {
  id: number;
  boardId: number;
  name: string;
  state: "active" | "closed" | "future";
  startDate?: string;
  endDate?: string;
}

/** One issue type's statuses of a project, as `/project/{key}/statuses` lists them. */
export interface FakeIssueTypeStatuses {
  issueType: string;
  statuses: { name: string; category: "new" | "indeterminate" | "done" }[];
}

export interface FakeRequest {
  method: string;
  path: string;
  authorization: string | null;
  body?: FakeBody;
}

/** What Vidar sends the fake: a search page token, a comment's ADF, a transition, fields, an assignee. */
export interface FakeBody {
  nextPageToken?: string;
  body?: AdfNode;
  transition?: { id?: string };
  fields?: Record<string, unknown>;
  accountId?: string | null;
}

/** The people an issue can be assigned to besides the account. */
export const FAKE_PEOPLE = [
  { accountId: "acc-ayse", displayName: "Ayşe Kaya", emailAddress: "ayse@example.com" },
];

/** The site's priorities: a priority is set by name or id and read back with both. */
const PRIORITIES = ["Highest", "High", "Medium", "Low", "Lowest"];

export const FAKE_ACCOUNT_ID = "acc-me";

export class FakeJira {
  readonly issues = new Map<string, FakeIssue>();
  readonly requests: FakeRequest[] = [];
  /** Issues per search page, to exercise paging. */
  pageSize = 50;
  /**
   * Each project's statuses per issue type. A project not listed here answers with the statuses its issues
   * have or lead to, as one issue type.
   */
  readonly statuses = new Map<string, FakeIssueTypeStatuses[]>();
  readonly boards: FakeBoard[] = [];
  readonly sprints: FakeSprint[] = [];
  /** Off: the site has no Jira Software, and every Agile call answers 404. */
  agile = true;
  /** Jira's status ids, given to each status name as it is first seen. */
  readonly #statusIds = new Map<string, string>();
  #server: ReturnType<typeof Bun.serve> | undefined;
  #nextComment = 100;

  constructor(
    private readonly email: string,
    private readonly token: string,
    private readonly displayName = "Test User",
  ) {}

  get url(): string {
    return `http://127.0.0.1:${this.#server?.port}`;
  }

  add(issue: FakeIssue): void {
    this.issues.set(issue.key, {
      assigned: true,
      issueType: "Task",
      transitions: [],
      comments: [],
      ...issue,
    });
  }

  start(port = 0): this {
    this.#server = Bun.serve({ hostname: "127.0.0.1", port, fetch: (request) => this.#handle(request) });
    return this;
  }

  async stop(): Promise<void> {
    await this.#server?.stop(true);
  }

  /** The id Jira gives a status name. */
  statusId(name: string): string {
    let id = this.#statusIds.get(name);
    if (id === undefined) {
      id = String(10_000 + this.#statusIds.size);
      this.#statusIds.set(name, id);
    }
    return id;
  }

  #fields(issue: FakeIssue) {
    return {
      summary: issue.summary,
      description: issue.description ?? null,
      status: {
        id: this.statusId(issue.status),
        name: issue.status,
        statusCategory: { key: issue.category },
      },
      issuetype: { name: issue.issueType ?? "Task" },
      priority: issue.priority
        ? { id: String(PRIORITIES.indexOf(issue.priority) + 1), name: issue.priority }
        : null,
      labels: issue.labels ?? [],
      assignee:
        issue.assigned !== false
          ? { displayName: this.displayName, accountId: FAKE_ACCOUNT_ID }
          : issue.otherAssignee
            ? { displayName: issue.otherAssignee, accountId: `acc-${issue.otherAssignee.toLowerCase()}` }
            : null,
      updated: issue.updated ?? "2026-11-20T09:30:00.000+0300",
      project: { key: issue.key.slice(0, issue.key.indexOf("-")) },
    };
  }

  async #handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // The fake trusts its only client, Vidar's own JiraClient, to post these shapes.
    const body =
      request.method === "POST" || request.method === "PUT"
        ? ((await request.json().catch(() => undefined)) as FakeBody | undefined)
        : undefined;
    const authorization = request.headers.get("authorization");
    this.requests.push({ method: request.method, path: url.pathname + url.search, authorization, body });
    const expected = `Basic ${Buffer.from(`${this.email}:${this.token}`).toString("base64")}`;
    if (authorization !== expected)
      return Response.json({ errorMessages: ["Unauthorized"] }, { status: 401 });

    if (url.pathname.startsWith("/rest/agile/1.0/")) return this.#agileCall(request.method, url);
    const path = url.pathname.replace(/^\/rest\/api\/3/, "");
    if (path === "/myself" && request.method === "GET")
      return Response.json({
        accountId: FAKE_ACCOUNT_ID,
        displayName: this.displayName,
        emailAddress: this.email,
      });
    if (path === "/search/jql" && request.method === "POST") {
      const scoped = [...this.issues.values()].filter((issue) => issue.assigned !== false);
      const start = Number(body?.nextPageToken ?? 0);
      const page = scoped.slice(start, start + this.pageSize);
      const next = start + this.pageSize;
      return Response.json({
        issues: page.map((issue) => ({ id: issue.id, key: issue.key, fields: this.#fields(issue) })),
        ...(next < scoped.length ? { nextPageToken: String(next), isLast: false } : { isLast: true }),
      });
    }
    const project = /^\/project\/([^/]+)\/statuses$/.exec(path);
    if (project && request.method === "GET") {
      const key = decodeURIComponent(project[1] ?? "");
      const ofProject = [...this.issues.values()].filter((issue) => issue.key.startsWith(`${key}-`));
      if (!this.statuses.has(key) && ofProject.length === 0)
        return Response.json(
          { errorMessages: [`No project could be found with key '${key}'.`] },
          { status: 404 },
        );
      const derived = new Map<string, FakeTransition["category"]>();
      for (const issue of ofProject) {
        derived.set(issue.status, issue.category);
        for (const t of issue.transitions ?? []) derived.set(t.to, t.category);
      }
      const types = this.statuses.get(key) ?? [
        { issueType: "Task", statuses: [...derived].map(([name, category]) => ({ name, category })) },
      ];
      return Response.json(
        types.map((type, n) => ({
          id: String(n + 1),
          name: type.issueType,
          statuses: type.statuses.map((status, m) => ({
            id: String(m + 1),
            name: status.name,
            statusCategory: { key: status.category },
          })),
        })),
      );
    }
    if (path === "/user/assignable/search" && request.method === "GET") {
      const query = (url.searchParams.get("query") ?? "").toLowerCase();
      return Response.json(
        [
          { accountId: FAKE_ACCOUNT_ID, displayName: this.displayName, emailAddress: this.email },
          ...FAKE_PEOPLE,
        ].filter(
          (person) =>
            person.displayName.toLowerCase().includes(query) ||
            person.emailAddress.toLowerCase().includes(query),
        ),
      );
    }
    const commentOf = /^\/issue\/([^/]+)\/comment\/([^/]+)$/.exec(path);
    if (commentOf && request.method === "DELETE") {
      const issue = this.issues.get(decodeURIComponent(commentOf[1] ?? ""));
      const at = issue?.comments?.findIndex((comment) => comment.id === commentOf[2]) ?? -1;
      if (!issue || at < 0) return Response.json({ errorMessages: ["No such comment."] }, { status: 404 });
      issue.comments?.splice(at, 1);
      return new Response(null, { status: 204 });
    }
    const match = /^\/issue\/([^/]+)(\/comment|\/transitions|\/assignee)?$/.exec(path);
    const issue = match ? this.issues.get(decodeURIComponent(match[1] ?? "")) : undefined;
    if (!match || !issue)
      return Response.json(
        { errorMessages: ["Issue does not exist or you do not have permission to see it."] },
        { status: 404 },
      );
    const comments = issue.comments ?? [];
    switch (`${request.method} ${match[2] ?? ""}`) {
      case "GET ":
        return Response.json({ id: issue.id, key: issue.key, fields: this.#fields(issue) });
      case "PUT ": {
        const fields = body?.fields ?? {};
        if (typeof fields.summary === "string") issue.summary = fields.summary;
        if ("description" in fields) issue.description = (fields.description as AdfNode | null) ?? undefined;
        if (Array.isArray(fields.labels)) issue.labels = fields.labels.map(String);
        if ("priority" in fields) {
          const priority = fields.priority as { id?: string; name?: string } | null;
          issue.priority = priority?.name ?? (priority?.id ? PRIORITIES[Number(priority.id) - 1] : undefined);
        }
        return new Response(null, { status: 204 });
      }
      case "PUT /assignee": {
        const person = FAKE_PEOPLE.find((known) => known.accountId === body?.accountId);
        issue.assigned = body?.accountId === FAKE_ACCOUNT_ID;
        if (person) issue.otherAssignee = person.displayName;
        else delete issue.otherAssignee;
        return new Response(null, { status: 204 });
      }
      case "GET /comment": {
        const startAt = Number(url.searchParams.get("startAt") ?? 0);
        return Response.json({
          startAt,
          total: comments.length,
          comments: comments.slice(startAt, startAt + 100).map((comment) => ({
            id: comment.id,
            author: { accountId: comment.authorId, displayName: comment.author },
            created: comment.created,
            body: comment.body,
          })),
        });
      }
      case "POST /comment": {
        const id = String(this.#nextComment++);
        comments.push({
          id,
          author: this.displayName,
          authorId: FAKE_ACCOUNT_ID,
          created: "2026-11-23T10:00:00.000+0000",
          body: body?.body ?? { type: "doc", content: [] },
        });
        issue.comments = comments;
        return Response.json({ id }, { status: 201 });
      }
      case "GET /transitions":
        return Response.json({
          transitions: (issue.transitions ?? []).map((t) => ({
            id: t.id,
            name: t.name,
            to: { id: this.statusId(t.to), name: t.to, statusCategory: { key: t.category } },
          })),
        });
      case "POST /transitions": {
        const chosen = (issue.transitions ?? []).find((t) => t.id === body?.transition?.id);
        if (!chosen)
          return Response.json(
            { errorMessages: ["Transition id is not valid for this issue."] },
            { status: 400 },
          );
        issue.status = chosen.to;
        issue.category = chosen.category;
        return new Response(null, { status: 204 });
      }
      default:
        return Response.json({ errorMessages: ["Not found."] }, { status: 404 });
    }
  }

  /** The issues a board query's JQL keeps: the account's, and not done; anything else in it is ignored. */
  #jql(issues: FakeIssue[], url: URL): FakeIssue[] {
    const jql = url.searchParams.get("jql") ?? "";
    return issues.filter(
      (issue) =>
        (!jql.includes("assignee = currentUser()") || issue.assigned !== false) &&
        (!jql.includes("statusCategory != Done") || issue.category !== "done"),
    );
  }

  /** One page of a list, by `startAt` and `maxResults` (at most `pageSize`). */
  #page(url: URL, list: "values" | "issues", items: unknown[]): Response {
    const startAt = Number(url.searchParams.get("startAt") ?? 0);
    const maxResults = Math.min(Number(url.searchParams.get("maxResults") ?? 50), this.pageSize);
    const page = items.slice(startAt, startAt + maxResults);
    return Response.json({
      startAt,
      maxResults,
      total: items.length,
      isLast: startAt + maxResults >= items.length,
      [list]: page,
    });
  }

  #agileCall(method: string, url: URL): Response {
    if (!this.agile || method !== "GET")
      return Response.json({ errorMessages: ["Not found."] }, { status: 404 });
    const path = url.pathname.replace(/^\/rest\/agile\/1\.0/, "");
    const issues = (list: FakeIssue[]) =>
      this.#page(
        url,
        "issues",
        this.#jql(list, url).map((issue) => ({ id: issue.id, key: issue.key, fields: this.#fields(issue) })),
      );
    if (path === "/board") {
      const project = url.searchParams.get("projectKeyOrId");
      return this.#page(
        url,
        "values",
        this.boards
          .filter((board) => !project || board.project === project)
          .map((board) => ({
            id: board.id,
            name: board.name,
            type: board.type,
            location: { projectKey: board.project },
          })),
      );
    }
    const sprintIssues = /^\/sprint\/(\d+)\/issue$/.exec(path);
    if (sprintIssues) {
      const id = Number(sprintIssues[1]);
      return issues([...this.issues.values()].filter((issue) => issue.sprint === id));
    }
    const match = /^\/board\/(\d+)\/(configuration|sprint|issue|backlog)$/.exec(path);
    const board = match ? this.boards.find((known) => known.id === Number(match[1])) : undefined;
    if (!match || !board)
      return Response.json({ errorMessages: ["The board does not exist."] }, { status: 404 });
    const ofProject = [...this.issues.values()].filter((issue) => issue.key.startsWith(`${board.project}-`));
    switch (match[2]) {
      case "configuration":
        return Response.json({
          id: board.id,
          name: board.name,
          columnConfig: {
            columns: board.columns.map((column) => ({
              name: column.name,
              statuses: column.statuses.map((name) => ({ id: this.statusId(name) })),
            })),
          },
        });
      case "sprint": {
        if (board.type === "kanban")
          return Response.json({ errorMessages: ["The board does not support sprints"] }, { status: 400 });
        const states = (url.searchParams.get("state") ?? "active,closed,future").split(",");
        return this.#page(
          url,
          "values",
          this.sprints
            .filter((sprint) => sprint.boardId === board.id && states.includes(sprint.state))
            .map(({ boardId, ...sprint }) => ({ ...sprint, originBoardId: boardId })),
        );
      }
      case "issue":
        return issues(ofProject);
      default: {
        const active = new Set(
          this.sprints.filter((sprint) => sprint.state !== "future").map((sprint) => sprint.id),
        );
        return issues(
          ofProject.filter(
            (issue) => issue.category !== "done" && (issue.sprint === undefined || !active.has(issue.sprint)),
          ),
        );
      }
    }
  }
}
