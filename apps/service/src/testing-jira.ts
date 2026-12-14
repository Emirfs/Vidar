/**
 * A fake Jira Cloud for tests and visual checks: a local Bun server with the REST v3 calls Vidar makes
 * (myself, search/jql, issue, comments, transitions, a project's statuses), Basic auth, and a log of every
 * request. Never a real Jira.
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
  /** What Jira offers from the current status; applying one changes the status. */
  transitions?: FakeTransition[];
  comments?: { id: string; author: string; authorId: string; created: string; body: AdfNode }[];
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

/** What Vidar posts to the fake: a search page token, a comment's ADF, a transition. */
export interface FakeBody {
  nextPageToken?: string;
  body?: AdfNode;
  transition?: { id?: string };
}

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

  #fields(issue: FakeIssue) {
    return {
      summary: issue.summary,
      description: issue.description ?? null,
      status: { name: issue.status, statusCategory: { key: issue.category } },
      issuetype: { name: issue.issueType ?? "Task" },
      priority: issue.priority ? { name: issue.priority } : null,
      assignee:
        issue.assigned === false ? null : { displayName: this.displayName, accountId: FAKE_ACCOUNT_ID },
      updated: issue.updated ?? "2026-11-20T09:30:00.000+0300",
      project: { key: issue.key.slice(0, issue.key.indexOf("-")) },
    };
  }

  async #handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // The fake trusts its only client, Vidar's own JiraClient, to post these shapes.
    const body =
      request.method === "POST"
        ? ((await request.json().catch(() => undefined)) as FakeBody | undefined)
        : undefined;
    const authorization = request.headers.get("authorization");
    this.requests.push({ method: request.method, path: url.pathname + url.search, authorization, body });
    const expected = `Basic ${Buffer.from(`${this.email}:${this.token}`).toString("base64")}`;
    if (authorization !== expected)
      return Response.json({ errorMessages: ["Unauthorized"] }, { status: 401 });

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
    const match = /^\/issue\/([^/]+)(\/comment|\/transitions)?$/.exec(path);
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
            to: { name: t.to, statusCategory: { key: t.category } },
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
}
