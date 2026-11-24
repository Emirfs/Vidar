/**
 * Tools that read a Jira issue and comment on it (ADR 0019). The service hands a session a `JiraAccess`;
 * the harness never sees the site's credentials. Reading runs freely; a comment is written in the user's
 * name, so it always waits for their approval, and the approval shows the exact text that will be posted.
 */
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalString, stringArg } from "./tools.ts";

/** An issue as the agent reads it. */
export interface JiraIssueForAgent {
  key: string;
  url: string;
  summary: string;
  status: string;
  issueType: string;
  priority?: string;
  assignee?: string;
  /** Markdown. */
  description: string;
  /** The most recent comments, oldest first. */
  comments: { author: string; created: string; body: string }[];
}

/** What the service offers a session: the issues in the synced scope, and the one its task is linked to. */
export interface JiraAccess {
  /** The issue the session's task mirrors, looked up when a tool runs; undefined for other sessions. */
  linkedKey(): string | undefined;
  /** Whether the key names an issue in the synced scope (assigned to the user). */
  inScope(key: string): boolean;
  issue(key: string): Promise<JiraIssueForAgent>;
  /** Posts the comment (Markdown); resolves to the comment's address. */
  comment(key: string, markdown: string): Promise<string>;
}

/** A Telegram message holds 4096 characters; the approval shows the whole comment with some framing. */
export const JIRA_COMMENT_MAX_CHARS = 3000;

const keyParameter = {
  type: "string",
  description:
    "The issue key, e.g. ABC-12. Omit it to use the issue this run's task is linked to. Only issues assigned to the user (the synced scope) are allowed.",
} as const;

function issueKey(access: JiraAccess, given: string | undefined): string {
  const key = given?.trim().toUpperCase() || access.linkedKey();
  if (key === undefined)
    throw new ToolError(
      "No issue key: this session is not linked to a Jira issue, so give one, e.g. ABC-12.",
    );
  if (!access.inScope(key))
    throw new ToolError(
      `${key} is not among the Jira issues assigned to the user, so it cannot be used here.`,
    );
  return key;
}

export function jiraTools(access: JiraAccess): HarnessTool[] {
  const issue: HarnessTool = {
    definition: {
      name: "jira_issue",
      description:
        "Read a Jira issue: summary, status, type, priority, assignee, link, description and the most recent comments (Markdown). Changes nothing.",
      parameters: {
        type: "object",
        properties: { key: keyParameter },
        additionalProperties: false,
      },
    },
    needsApproval: false,
    async prepare(args) {
      const key = issueKey(access, optionalString(args, "key"));
      return {
        summary: `Read Jira issue ${key}`,
        run: async () => {
          const found = await access.issue(key);
          const head = [
            `${found.key}: ${found.summary}`,
            `Status: ${found.status} · Type: ${found.issueType}${found.priority ? ` · Priority: ${found.priority}` : ""}${found.assignee ? ` · Assignee: ${found.assignee}` : ""}`,
            `Link: ${found.url}`,
          ];
          const comments = found.comments.map(
            (comment) => `Comment by ${comment.author}, ${comment.created.slice(0, 10)}:\n${comment.body}`,
          );
          const output = [
            head.join("\n"),
            `Description:\n${found.description || "(none)"}`,
            ...(comments.length > 0 ? comments : ["No comments yet."]),
          ].join("\n\n");
          return { ok: true, output };
        },
      };
    },
  };

  const comment: HarnessTool = {
    definition: {
      name: "jira_comment",
      description: `Post a comment on a Jira issue in the user's name. Markdown (paragraphs, lists, code, links, bold); at most ${JIRA_COMMENT_MAX_CHARS} characters. The user sees the exact text and must approve it first; a denied comment is not posted.`,
      parameters: {
        type: "object",
        properties: {
          key: keyParameter,
          text: { type: "string", description: "The comment, in Markdown." },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
    needsApproval: true,
    async prepare(args) {
      const key = issueKey(access, optionalString(args, "key"));
      const text = stringArg(args, "text").trim();
      if (text === "") throw new ToolError("The comment is empty.");
      if (text.length > JIRA_COMMENT_MAX_CHARS)
        throw new ToolError(
          `The comment has ${text.length} characters; keep it under ${JIRA_COMMENT_MAX_CHARS} so the user can read it whole before approving.`,
        );
      return {
        // The approval card and the gateways show this whole: it is exactly what gets posted.
        summary: `Comment on ${key}:\n\n${text}`,
        needsApproval: true,
        run: async () => ({
          ok: true,
          output: `Posted the comment on ${key}: ${await access.comment(key, text)}`,
        }),
      };
    },
  };

  return [issue, comment];
}

/** What the system prompt says once Jira is offered. */
export const JIRA_RULES = [
  "- jira_issue reads the user's Jira issues; jira_comment posts a comment in their name after they approve it. Comment only when asked, keep it short and factual, and never repeat a comment that is already there.",
];
