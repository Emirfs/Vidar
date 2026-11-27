import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotRole, Task } from "@cockpit/protocol";
import { openDatabase, type ServiceDatabase } from "./db.ts";
import { type CommandResult, EngineeringManager, execCommand, githubRepository } from "./engineering.ts";
import { BY_USER, FieldManager } from "./field.ts";

let dir: string;
let db: ServiceDatabase;
let field: FieldManager;
let engineering: EngineeringManager;
let calls: string[][];
let runs: unknown[];
let prs: unknown[];
let notified: { botId: string; text: string }[];
let saved: Task[];
let now: number;
const bots = [
  { id: "eng", handle: "engineer", role: "engineer" as BotRole, enabled: true, paused: false, workspace: "" },
  { id: "lead", handle: "lead", role: "lead" as BotRole, enabled: true, paused: false, workspace: "" },
];

const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: "" });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-eng-"));
  for (const bot of bots) bot.workspace = join(dir, "bots", bot.handle);
  db = openDatabase(":memory:");
  now = Date.parse("2026-11-27T12:00:00.000Z");
  calls = [];
  runs = [];
  prs = [];
  notified = [];
  saved = [];
  field = new FieldManager({
    db,
    devices: { list: () => [], get: () => undefined },
    inbox: { add: () => {} },
    bots: { list: () => bots.map((b) => ({ id: b.id, name: b.handle, handle: b.handle })), assign: () => {} },
    changed: () => {},
    now: () => now,
  });
  engineering = new EngineeringManager({
    db,
    field,
    bots: {
      list: () => bots,
      setWorkspace: (botId, path) => {
        const bot = bots.find((b) => b.id === botId);
        if (bot) bot.workspace = path;
      },
      notify: (botId, text) => notified.push({ botId, text }),
    },
    tasks: { set: (task) => saved.push(task), isJira: (id) => id.startsWith("jira-") },
    changed: () => {},
    now: () => now,
    // git runs for real; gh answers from the test's lists.
    exec: async (args, cwd) => {
      calls.push([...args]);
      if (args[0] !== "gh") return execCommand(args, cwd);
      if (args[1] === "repo" && args[2] === "view") return ok("main\n");
      if (args[1] === "run") return ok(JSON.stringify(runs));
      if (args[1] === "pr") return ok(JSON.stringify(prs));
      if (args[1] === "issue" && args[2] === "create") return ok("https://github.com/acme/fw/issues/7\n");
      if (args[1] === "issue" && args[2] === "close") return ok("");
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
  });
  field.onResolved = (incident) => engineering.resolved(incident);
});

afterEach(() => {
  engineering.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const run = (workflow: string, conclusion: string, at: string) => ({
  workflowName: workflow,
  status: "completed",
  conclusion,
  url: `https://github.com/acme/fw/actions/runs/${at}`,
  createdAt: at,
  headSha: "abcdef123456",
});

test("a GitHub remote names its repository", () => {
  expect(githubRepository("https://github.com/acme/fw.git")).toBe("acme/fw");
  expect(githubRepository("git@github.com:acme/fw-box.git")).toBe("acme/fw-box");
  expect(githubRepository("https://gitlab.com/acme/fw.git")).toBeUndefined();
});

test("a local repository gives the bot a worktree on its own branch; a plain folder is refused", async () => {
  const repo = join(dir, "fw");
  const git = (...args: string[]) => execCommand(["git", "-C", repo, ...args]);
  await execCommand(["git", "init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, "main.c"), "int main(void) { return 0; }\n");
  await git("add", ".");
  await git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "first");
  await git("remote", "add", "origin", "https://github.com/acme/fw.git");

  const path = await engineering.link("eng", repo);
  expect(path).toBe(join(dir, "bots", "engineer", "fw"));
  expect(existsSync(join(path, "main.c"))).toBe(true);
  expect((await execCommand(["git", "-C", path, "branch", "--show-current"])).stdout.trim()).toBe(
    "bot/engineer",
  );
  // The user's checkout stays on its branch.
  expect((await git("branch", "--show-current")).stdout.trim()).toBe("main");
  expect(engineering.settings()).toMatchObject({ repository: "acme/fw", workingCopy: path });
  expect(bots[0]?.workspace).toBe(path);

  writeFileSync(join(dir, "x"), "");
  await expect(engineering.link("eng", dir)).rejects.toThrow("not a git repository");
  await expect(engineering.link("eng", "not a repo name")).rejects.toThrow("neither a folder");
});

test("failing CI opens an incident for the engineer and passing again resolves it; nothing while off", async () => {
  engineering.setSettings({ repository: "acme/fw" });
  runs = [run("build", "failure", "2026-11-27T11:00:00Z")];
  await engineering.poll();
  expect(calls).toEqual([]);

  engineering.setSettings({ enabled: true });
  await engineering.poll();
  const [incident] = field.openIncidents();
  expect(incident).toMatchObject({ rule: "ci_failed", title: "CI failed on main: build", botId: "eng" });
  expect(engineering.view()).toMatchObject({
    branch: "main",
    ci: [{ workflow: "build", conclusion: "failure" }],
  });

  // A second workflow failing is its own incident; the first passing again resolves its own.
  runs = [run("build", "success", "2026-11-27T11:30:00Z"), run("tests", "failure", "2026-11-27T11:20:00Z")];
  await engineering.poll();
  expect(field.openIncidents().map((i) => i.title)).toEqual(["CI failed on main: tests"]);
  expect(() => engineering.setSettings({ repository: "not a repo" })).toThrow("not owner/name");
});

test("a bot's pull request that is merged wakes the bot; other branches are not followed", async () => {
  engineering.setSettings({ repository: "acme/fw", enabled: true });
  const pr = (state: string, branch = "bot/engineer") => ({
    number: 4,
    title: "Fix the watchdog reset",
    state,
    headRefName: branch,
    url: "https://github.com/acme/fw/pull/4",
  });
  prs = [pr("OPEN"), { ...pr("MERGED", "feature/x"), number: 5 }];
  await engineering.poll();
  expect(notified).toEqual([]);
  expect(engineering.view().pullRequests.map((p) => p.number)).toEqual([4]);
  prs = [pr("MERGED")];
  await engineering.poll();
  expect(notified).toHaveLength(1);
  expect(notified[0]).toMatchObject({ botId: "eng" });
  expect(notified[0]?.text).toContain("#4");
  await engineering.poll();
  expect(notified).toHaveLength(1);
});

test("with issues on, a lasting incident gets an issue without site details, closed when it is resolved", async () => {
  engineering.setSettings({ repository: "acme/fw", enabled: true, issues: true, issueAfterHours: 1 });
  const { incident } = field.open({
    title: "Klima keeps restarting",
    severity: "warning",
    rule: "reboot_loop",
    evidence: "3 restarts in the last hour",
    by: BY_USER,
  });
  await engineering.poll();
  expect(calls.some((c) => c[1] === "issue")).toBe(false);
  now += 2 * 60 * 60_000;
  await engineering.poll();
  const create = calls.find((c) => c[1] === "issue" && c[2] === "create") as string[];
  expect(create.slice(0, 7)).toEqual([
    "gh",
    "issue",
    "create",
    "-R",
    "acme/fw",
    "--title",
    "[cockpit] Klima keeps restarting",
  ]);
  expect(create[8]).toContain("3 restarts in the last hour");
  expect(field.openIncidents()[0]?.issueUrl).toBe("https://github.com/acme/fw/issues/7");

  field.update(incident.id, { status: "resolved", note: "Power supply replaced.", by: BY_USER });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const close = calls.find((c) => c[1] === "issue" && c[2] === "close") as string[];
  expect(close).toEqual([
    "gh",
    "issue",
    "close",
    "https://github.com/acme/fw/issues/7",
    "-R",
    "acme/fw",
    "--comment",
    "Resolved in cockpit: Status: resolved. Power supply replaced.",
  ]);
});

test("new Jira cards go to the engineer when asked", () => {
  const card = (id: string): Task => ({
    id,
    title: "Crash on boot",
    description: "",
    engine: "cockpit",
    model: "fake/echo-1",
    status: "todo",
    priority: "normal",
    labels: [],
  });
  engineering.cardSaved(card("jira-1"), undefined);
  expect(saved).toEqual([]);
  engineering.setSettings({ jiraToEngineer: true });
  engineering.cardSaved(card("local-1"), undefined);
  engineering.cardSaved(card("jira-2"), card("jira-2"));
  engineering.cardSaved(card("jira-3"), undefined);
  expect(saved.map((t) => [t.id, t.botId])).toEqual([["jira-3", "eng"]]);
});
