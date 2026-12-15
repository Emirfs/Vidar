import { expect, test } from "bun:test";
import { type JiraAccess, type JiraFieldEdit, jiraTools } from "./jira.ts";
import { ToolError } from "./paths.ts";
import type { HarnessTool, ToolContext } from "./tools.ts";

const context = { root: "/work", callId: "call-7" } as ToolContext;

function fakeAccess(ask: boolean): { access: JiraAccess; writes: string[] } {
  const writes: string[] = [];
  const access: JiraAccess = {
    linkedKey: () => "ABC-1",
    inScope: (key) => key === "ABC-1",
    ask: () => ask,
    issue: async () => {
      throw new Error("not used");
    },
    transitions: async () => [
      { id: "11", name: "Start progress", to: "In Progress" },
      { id: "31", name: "Close", to: "Done" },
    ],
    comment: async (key, text, callId) => {
      writes.push(`comment ${key} ${text} ${callId}`);
      return "posted";
    },
    transition: async (key, transition, callId) => {
      writes.push(`move ${key} ${transition.id} ${callId}`);
      return "moved";
    },
    assign: async (key, who, callId) => {
      writes.push(`assign ${key} ${who} ${callId}`);
      return "assigned";
    },
    edit: async (key, fields: JiraFieldEdit, callId) => {
      writes.push(`edit ${key} ${JSON.stringify(fields)} ${callId}`);
      return "edited";
    },
  };
  return { access, writes };
}

function tool(access: JiraAccess, name: string): HarnessTool {
  const found = jiraTools(access).find((each) => each.definition.name === name);
  if (!found) throw new Error(name);
  return found;
}

const WRITES: [string, Record<string, unknown>][] = [
  ["jira_comment", { text: "Fixed in main." }],
  ["jira_transition", { to: "in progress" }],
  ["jira_assign", { assignee: "nobody" }],
  ["jira_edit", { priority: "High", labels: ["ui", "ui", " login "] }],
];

test("Jira writes go through unasked by default, each tied to its call", async () => {
  const { access, writes } = fakeAccess(false);
  for (const [name, args] of WRITES) {
    const prepared = await tool(access, name).prepare(args, context);
    expect(prepared).toMatchObject({ tier: "exec", unasked: true });
    expect(prepared.alwaysAsk).toBeUndefined();
    await prepared.run();
  }
  expect(writes).toEqual([
    "comment ABC-1 Fixed in main. call-7",
    "move ABC-1 11 call-7",
    "assign ABC-1 null call-7",
    'edit ABC-1 {"priority":"High","labels":["ui","login"]} call-7',
  ]);
});

test("with Ask before writing to Jira on, every write waits for approval and shows what changes", async () => {
  const { access } = fakeAccess(true);
  for (const [name, args] of WRITES) {
    const prepared = await tool(access, name).prepare(args, context);
    expect(prepared.alwaysAsk).toBe(true);
    expect(prepared.unasked).toBeUndefined();
  }
  expect((await tool(access, "jira_transition").prepare({ to: "Close" }, context)).summary).toBe(
    "Move ABC-1 to Done (Close)",
  );
  // Reading never asks.
  expect(tool(access, "jira_issue").tier).toBe("read");
});

test("no Jira tool deletes or archives an issue", () => {
  const names = jiraTools(fakeAccess(false).access).map((each) => each.definition.name);
  expect(names).toEqual(["jira_issue", "jira_comment", "jira_transition", "jira_assign", "jira_edit"]);
  for (const each of jiraTools(fakeAccess(false).access))
    expect(`${each.definition.name} ${each.definition.description}`).not.toMatch(
      /\b(delete|archive)s? (an|the) issue/i,
    );
});

test("a write Jira cannot do, or outside the user's issues, fails before anything is written", async () => {
  const { access, writes } = fakeAccess(false);
  const refused = async (name: string, args: Record<string, unknown>) =>
    tool(access, name)
      .prepare(args, context)
      .then(
        () => undefined,
        (error: unknown) => (error instanceof ToolError ? error.message : String(error)),
      );
  expect(await refused("jira_transition", { to: "Review" })).toBe(
    'Jira offers no transition to "Review" for ABC-1 now. It offers: Start progress → In Progress; Close → Done.',
  );
  expect(await refused("jira_edit", {})).toContain("Nothing to change");
  expect(await refused("jira_edit", { labels: ["two words"] })).toBe("A Jira label has no spaces.");
  expect(await refused("jira_comment", { key: "XYZ-9", text: "Hi" })).toContain("not among the Jira issues");
  expect(writes).toEqual([]);
});
