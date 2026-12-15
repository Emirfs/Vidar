/**
 * Tools that read a Jira issue and write to it (ADR 0019): comment, move it through one of Jira's
 * transitions, assign it, edit its summary, description, priority or labels. The service hands a session a
 * `JiraAccess`; the harness never sees the site's credentials. Writes go to Jira unasked: the service logs
 * each where the user sees it (the chat, the issue's panel) and can undo it. With "Ask before writing to
 * Jira" on (`JiraAccess.ask`) each waits for the user's approval instead, which shows exactly what changes.
 * No tool deletes or archives an issue.
 */
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalString, type PreparedCall, stringArg } from "./tools.ts";

/** An issue as the agent reads it. */
export interface JiraIssueForAgent {
  key: string;
  url: string;
  summary: string;
  status: string;
  issueType: string;
  priority?: string;
  assignee?: string;
  labels: string[];
  /** Markdown. */
  description: string;
  /** The most recent comments, oldest first. */
  comments: { author: string; created: string; body: string }[];
  /** Where Jira lets the issue go from its status now. */
  transitions: JiraTransitionForAgent[];
}

/** A transition Jira allows now: its own name and the status it leads to. */
export interface JiraTransitionForAgent {
  id: string;
  name: string;
  to: string;
}

/** The fields `jira_edit` changes; an omitted one stays. */
export interface JiraFieldEdit {
  summary?: string;
  /** Markdown. */
  description?: string;
  /** A priority's name, e.g. "High". */
  priority?: string;
  labels?: string[];
}

/**
 * What the service offers a session: the issues in the synced scope, and the one its task is linked to.
 * Each write takes the call's id so the service's log can point at it; each resolves to what the agent is
 * told was done.
 */
export interface JiraAccess {
  /** The issue the session's task mirrors, looked up when a tool runs; undefined for other sessions. */
  linkedKey(): string | undefined;
  /** Whether the key names an issue in the synced scope (assigned to the user). */
  inScope(key: string): boolean;
  /** "Ask before writing to Jira": each write waits for the user's approval. Off by default. */
  ask(): boolean;
  issue(key: string): Promise<JiraIssueForAgent>;
  transitions(key: string): Promise<JiraTransitionForAgent[]>;
  /** Posts the comment (Markdown). */
  comment(key: string, markdown: string, callId: string | undefined): Promise<string>;
  transition(key: string, transition: JiraTransitionForAgent, callId: string | undefined): Promise<string>;
  /** `who`: "me" (the user), a person's name or e-mail, or null to leave the issue unassigned. */
  assign(key: string, who: string | null, callId: string | undefined): Promise<string>;
  edit(key: string, fields: JiraFieldEdit, callId: string | undefined): Promise<string>;
}

const keyParameter = {
  type: "string",
  description:
    "The issue key, e.g. ABC-12. Omit it to use the issue this run's task is linked to. Only issues assigned to the user (the synced scope) are allowed.",
} as const;

/** Longest summary Jira takes. */
const SUMMARY_MAX = 255;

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

/** How a write is approved: straight through, or asked every time when the user wants that. */
function writing(access: JiraAccess): Pick<PreparedCall, "tier" | "alwaysAsk" | "unasked"> {
  return access.ask() ? { tier: "exec", alwaysAsk: true } : { tier: "exec", unasked: true };
}

const transitionLine = (transition: JiraTransitionForAgent) => `${transition.name} → ${transition.to}`;

export function jiraTools(access: JiraAccess): HarnessTool[] {
  const issue: HarnessTool = {
    definition: {
      name: "jira_issue",
      description:
        "Read a Jira issue: summary, status, type, priority, assignee, labels, link, description, the most recent comments (Markdown) and the transitions Jira allows from its status now. Changes nothing.",
      parameters: {
        type: "object",
        properties: { key: keyParameter },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const key = issueKey(access, optionalString(args, "key"));
      return {
        summary: `Read Jira issue ${key}`,
        run: async () => {
          const found = await access.issue(key);
          const head = [
            `${found.key}: ${found.summary}`,
            `Status: ${found.status} · Type: ${found.issueType}${found.priority ? ` · Priority: ${found.priority}` : ""}${found.assignee ? ` · Assignee: ${found.assignee}` : " · Unassigned"}`,
            ...(found.labels.length > 0 ? [`Labels: ${found.labels.join(", ")}`] : []),
            `Link: ${found.url}`,
            `Transitions: ${found.transitions.map(transitionLine).join("; ") || "none from this status"}`,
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
      description:
        "Post a comment on a Jira issue in the user's name. Markdown (paragraphs, lists, code, links, bold). It is logged where the user can delete it again.",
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
    tier: "exec",
    async prepare(args, context) {
      const key = issueKey(access, optionalString(args, "key"));
      const text = stringArg(args, "text").trim();
      if (text === "") throw new ToolError("The comment is empty.");
      return {
        // An approval card and the gateways show this whole: it is exactly what gets posted.
        summary: `Comment on ${key}:\n\n${text}`,
        ...writing(access),
        run: async () => ({ ok: true, output: await access.comment(key, text, context.callId) }),
      };
    },
  };

  const transition: HarnessTool = {
    definition: {
      name: "jira_transition",
      description:
        "Move a Jira issue to another status through one of the transitions Jira allows now (jira_issue lists them). It is logged where the user can move it back.",
      parameters: {
        type: "object",
        properties: {
          key: keyParameter,
          to: {
            type: "string",
            description: 'The status to move to, or the transition\'s name, e.g. "In Progress".',
          },
        },
        required: ["to"],
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args, context) {
      const key = issueKey(access, optionalString(args, "key"));
      const to = stringArg(args, "to").trim().toLowerCase();
      const offered = await access.transitions(key);
      const chosen =
        offered.find((each) => each.to.toLowerCase() === to) ??
        offered.find((each) => each.name.toLowerCase() === to);
      if (!chosen)
        throw new ToolError(
          `Jira offers no transition to "${stringArg(args, "to").trim()}" for ${key} now. It offers: ${offered.map(transitionLine).join("; ") || "none"}.`,
        );
      return {
        summary: `Move ${key} to ${chosen.to} (${chosen.name})`,
        ...writing(access),
        run: async () => ({ ok: true, output: await access.transition(key, chosen, context.callId) }),
      };
    },
  };

  const assign: HarnessTool = {
    definition: {
      name: "jira_assign",
      description:
        'Assign a Jira issue: "me" for the user, a person\'s name or e-mail as Jira knows them, or "nobody" to leave it unassigned. It is logged where the user can assign it back.',
      parameters: {
        type: "object",
        properties: {
          key: keyParameter,
          assignee: { type: "string", description: '"me", a name or e-mail, or "nobody".' },
        },
        required: ["assignee"],
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args, context) {
      const key = issueKey(access, optionalString(args, "key"));
      const given = stringArg(args, "assignee").trim();
      if (given === "") throw new ToolError('Say who: "me", a name or e-mail, or "nobody".');
      const who = given.toLowerCase() === "nobody" ? null : given;
      return {
        summary: who === null ? `Leave ${key} unassigned` : `Assign ${key} to ${who}`,
        ...writing(access),
        run: async () => ({ ok: true, output: await access.assign(key, who, context.callId) }),
      };
    },
  };

  const edit: HarnessTool = {
    definition: {
      name: "jira_edit",
      description:
        "Change a Jira issue's summary, description (Markdown, replaces the whole description), priority or labels (replaces the whole list). Give only what changes. It is logged where the user can put the old values back.",
      parameters: {
        type: "object",
        properties: {
          key: keyParameter,
          summary: { type: "string", description: "The new one-line summary." },
          description: { type: "string", description: "The new description, in Markdown." },
          priority: { type: "string", description: 'A priority\'s name as the site has it, e.g. "High".' },
          labels: {
            type: "array",
            items: { type: "string" },
            description: "Every label the issue should have.",
          },
        },
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args, context) {
      const key = issueKey(access, optionalString(args, "key"));
      const fields: JiraFieldEdit = {};
      const summary = optionalString(args, "summary")?.replace(/\s+/g, " ").trim();
      if (summary !== undefined) {
        if (summary === "" || summary.length > SUMMARY_MAX)
          throw new ToolError(`A summary is one line of 1 to ${SUMMARY_MAX} characters.`);
        fields.summary = summary;
      }
      const description = optionalString(args, "description");
      if (description !== undefined) fields.description = description.trim();
      const priority = optionalString(args, "priority")?.trim();
      if (priority) fields.priority = priority;
      if (args.labels !== undefined) {
        if (!Array.isArray(args.labels) || args.labels.some((label) => typeof label !== "string"))
          throw new ToolError('"labels" must be a list of strings.');
        const labels = (args.labels as string[]).map((label) => label.trim()).filter(Boolean);
        // Jira refuses a label with a space in it.
        if (labels.some((label) => /\s/.test(label))) throw new ToolError("A Jira label has no spaces.");
        fields.labels = [...new Set(labels)];
      }
      const changes = [
        fields.summary === undefined ? [] : [`summary → "${fields.summary}"`],
        fields.priority === undefined ? [] : [`priority → ${fields.priority}`],
        fields.labels === undefined ? [] : [`labels → ${fields.labels.join(", ") || "none"}`],
        fields.description === undefined ? [] : [`description →\n\n${fields.description || "(empty)"}`],
      ].flat();
      if (changes.length === 0)
        throw new ToolError("Nothing to change: give a summary, description, priority or labels.");
      return {
        summary: `Edit ${key}: ${changes.join(", ")}`,
        ...writing(access),
        run: async () => ({ ok: true, output: await access.edit(key, fields, context.callId) }),
      };
    },
  };

  return [issue, comment, transition, assign, edit];
}

/** What the system prompt says once Jira is offered. */
export const JIRA_RULES = [
  "- jira_issue reads the user's Jira issues; jira_comment, jira_transition, jira_assign and jira_edit write to them in the user's name. Each write is shown to the user, who can undo it. Write only what the work or the user calls for: keep comments short and factual, never repeat one that is already there, and do not reassign an issue or rewrite its description unasked. Nothing deletes or archives an issue.",
];
