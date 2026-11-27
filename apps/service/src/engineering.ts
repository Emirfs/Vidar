/**
 * The firmware engineer's repository (ADR 0022, phase 5).
 *
 * - **Working copy:** `link` gives a bot a working copy of its own on a `bot/<handle>` branch. From a local
 *   git repository it is a worktree in the bot's folder, so the user's checkout is never touched; from a
 *   GitHub `owner/name` it is a clone there.
 * - **Watching:** every few minutes the watcher looks at the repository on GitHub with the user's `gh`.
 *   - A failing CI run on the watched branch opens an incident for the engineer bot, resolved by a later
 *     success.
 *   - A pull request from a `bot/` branch that is merged or closed wakes its bot.
 *   - With `issues` on, an incident that lasts (or keeps coming back) gets a GitHub issue, closed with the
 *     incident.
 *   - With `jiraToEngineer`, Jira cards that come onto the board are handed to the engineer.
 */
import { existsSync, mkdirSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import {
  type BotPullRequest,
  type BotRole,
  type CiRun,
  DEFAULT_ENGINEERING_SETTINGS,
  type EngineeringSettings,
  type EngineeringView,
  type Incident,
  type Task,
} from "@cockpit/protocol";
import type { ServiceDatabase } from "./db.ts";
import type { FieldManager } from "./field.ts";
import { BY_SERVICE } from "./field.ts";
import { RequestError } from "./runs.ts";

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const HOUR = 60 * 60_000;
const COMMAND_TIMEOUT_MS = 120_000;
/** The rule of an incident opened for failing CI; told apart by its title (the workflow). */
export const CI_RULE = "ci_failed";

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type Exec = (args: readonly string[], cwd?: string) => Promise<CommandResult>;

/** Runs a command without a shell, with a time limit. */
export const execCommand: Exec = async (args, cwd) => {
  const child = Bun.spawn([...args], {
    ...(cwd ? { cwd } : {}),
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const timer = setTimeout(() => child.kill(), COMMAND_TIMEOUT_MS);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
};

/** `owner/name` from a GitHub remote URL; undefined for another host. */
export function githubRepository(remote: string): string | undefined {
  const match = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remote.trim());
  return match ? `${match[1]}/${match[2]}` : undefined;
}

const OWNER_NAME = /^[\w.-]+\/[\w.-]+$/;

export interface EngineeringDeps {
  db: ServiceDatabase;
  field: Pick<FieldManager, "open" | "update" | "openIncidents">;
  bots: {
    list(): readonly {
      id: string;
      handle: string;
      role: BotRole;
      enabled: boolean;
      paused: boolean;
      workspace: string;
    }[];
    /** Moves the bot into its working copy. */
    setWorkspace(botId: string, path: string): void;
    /** Wakes the bot about its pull request. */
    notify(botId: string, text: string): void;
  };
  tasks: { set(task: Task): void; isJira(taskId: string): boolean };
  changed(): void;
  exec?: Exec;
  now?: () => number;
}

export class EngineeringManager {
  readonly #exec: Exec;
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #view: Omit<EngineeringView, "settings"> = { ci: [], pullRequests: [] };
  #polling: Promise<void> | undefined;

  constructor(private readonly deps: EngineeringDeps) {
    this.#exec = deps.exec ?? execCommand;
    this.#now = deps.now ?? Date.now;
  }

  settings(): EngineeringSettings {
    return { ...DEFAULT_ENGINEERING_SETTINGS, ...this.deps.db.getEngineeringSettings() };
  }

  view(): EngineeringView {
    return { settings: this.settings(), ...this.#view };
  }

  setSettings(change: Partial<EngineeringSettings>): void {
    if (change.repository && !OWNER_NAME.test(change.repository))
      throw new RequestError(`"${change.repository}" is not owner/name.`);
    const before = this.settings();
    const next = { ...before, ...change };
    if (next.repository !== before.repository || next.branch !== before.branch)
      this.#view = { ci: [], pullRequests: [] };
    this.deps.db.saveEngineeringSettings(next);
    this.#arm();
    this.deps.changed();
    if (next.enabled && !before.enabled) void this.poll();
  }

  start(): void {
    this.#arm();
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  #arm(): void {
    clearInterval(this.#timer);
    const settings = this.settings();
    this.#timer = settings.enabled
      ? setInterval(() => void this.poll(), settings.pollMinutes * 60_000)
      : undefined;
    this.#timer?.unref?.();
  }

  async #run(args: readonly string[], cwd?: string): Promise<string> {
    let result: CommandResult;
    try {
      result = await this.#exec(args, cwd);
    } catch (error) {
      throw new RequestError(
        `${args[0]} could not run: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (result.code !== 0)
      throw new RequestError(
        `${args.slice(0, 3).join(" ")} failed: ${(result.stderr || result.stdout).trim().slice(0, 500)}`,
      );
    return result.stdout;
  }

  /** `engineering_link`: the bot's working copy on its own branch; returns where it is. */
  async link(botId: string, source: string): Promise<string> {
    const bot = this.deps.bots.list().find((b) => b.id === botId);
    if (!bot) throw new RequestError("That bot was removed.");
    const branch = `bot/${bot.handle}`;
    const fromLocal = isAbsolute(source) || existsSync(source);
    let path: string;
    let repository: string | undefined;
    if (fromLocal) {
      if (!existsSync(join(source, ".git")))
        throw new RequestError(
          `${source} is not a git repository. Give its GitHub owner/name instead, and the bot gets a clone of its own.`,
        );
      path = join(bot.workspace, basename(source));
      if (!existsSync(path)) {
        mkdirSync(bot.workspace, { recursive: true });
        const branches = await this.#run(["git", "-C", source, "branch", "--list", branch]);
        await this.#run(
          branches.trim()
            ? ["git", "-C", source, "worktree", "add", path, branch]
            : ["git", "-C", source, "worktree", "add", "-b", branch, path],
        );
      }
      repository = githubRepository(
        await this.#run(["git", "-C", path, "remote", "get-url", "origin"]).catch(() => ""),
      );
    } else {
      if (!OWNER_NAME.test(source))
        throw new RequestError(`"${source}" is neither a folder nor a GitHub owner/name.`);
      repository = source;
      path = join(bot.workspace, source.split("/")[1] as string);
      if (!existsSync(path)) {
        mkdirSync(bot.workspace, { recursive: true });
        await this.#run(["gh", "repo", "clone", source, path]);
        await this.#run(["git", "-C", path, "checkout", "-B", branch]);
      }
    }
    this.deps.bots.setWorkspace(botId, path);
    const settings = this.settings();
    this.deps.db.saveEngineeringSettings({
      ...settings,
      workingCopy: path,
      ...(repository ? { repository } : {}),
    });
    this.deps.changed();
    return path;
  }

  /** The engineer bot that is on; the lead when it is off. */
  #bot(): string | undefined {
    const bots = this.deps.bots.list().filter((b) => b.enabled && !b.paused);
    return (bots.find((b) => b.role === "engineer") ?? bots.find((b) => b.role === "lead"))?.id;
  }

  /** Looks at GitHub now; a poll asked for while one runs waits for that one. */
  poll(): Promise<void> {
    this.#polling ??= this.#poll().finally(() => {
      this.#polling = undefined;
    });
    return this.#polling;
  }

  async #poll(): Promise<void> {
    const settings = this.settings();
    if (!settings.enabled || !settings.repository) return;
    const repo = settings.repository;
    try {
      const branch =
        settings.branch ||
        this.#view.branch ||
        (
          await this.#run([
            "gh",
            "repo",
            "view",
            repo,
            "--json",
            "defaultBranchRef",
            "-q",
            ".defaultBranchRef.name",
          ])
        ).trim();
      const runs = JSON.parse(
        await this.#run([
          "gh",
          "run",
          "list",
          "-R",
          repo,
          "--branch",
          branch,
          "--limit",
          "20",
          "--json",
          "workflowName,status,conclusion,url,createdAt,headSha",
        ]),
      ) as {
        workflowName: string;
        status: string;
        conclusion?: string;
        url: string;
        createdAt: string;
        headSha?: string;
      }[];
      // Newest first: the first run of each workflow that finished is its state.
      const latest = new Map<string, CiRun>();
      for (const run of runs) {
        if (latest.has(run.workflowName) || run.status !== "completed") continue;
        latest.set(run.workflowName, {
          workflow: run.workflowName,
          status: run.status,
          ...(run.conclusion ? { conclusion: run.conclusion } : {}),
          url: run.url,
          at: run.createdAt,
          ...(run.headSha ? { sha: run.headSha } : {}),
        });
      }
      this.#ci(branch, [...latest.values()]);
      const prs = (
        JSON.parse(
          await this.#run([
            "gh",
            "pr",
            "list",
            "-R",
            repo,
            "--state",
            "all",
            "--limit",
            "30",
            "--json",
            "number,title,state,headRefName,url",
          ]),
        ) as { number: number; title: string; state: string; headRefName: string; url: string }[]
      ).filter((pr) => pr.headRefName.startsWith("bot/"));
      this.#pullRequests(
        prs.map((pr) => ({
          number: pr.number,
          title: pr.title,
          state: pr.state,
          branch: pr.headRefName,
          url: pr.url,
        })),
      );
      if (settings.issues) await this.#issues(repo, settings);
      this.#view = {
        ...this.#view,
        branch,
        ci: [...latest.values()],
        pullRequests: this.#view.pullRequests,
        lastPollAt: new Date(this.#now()).toISOString(),
      };
      delete this.#view.error;
    } catch (error) {
      this.#view = {
        ...this.#view,
        error: error instanceof Error ? error.message : String(error),
        lastPollAt: new Date(this.#now()).toISOString(),
      };
    }
    this.deps.changed();
  }

  /** Failing workflows open an incident each; one that passes again resolves its incident. */
  #ci(branch: string, runs: readonly CiRun[]): void {
    const open = this.deps.field.openIncidents().filter((i) => i.rule === CI_RULE);
    for (const run of runs) {
      const title = `CI failed on ${branch}: ${run.workflow}`;
      const existing = open.find((i) => i.title === title);
      if (run.conclusion && FAILED.has(run.conclusion)) {
        if (existing) continue;
        const { incident, created } = this.deps.field.open({
          title,
          severity: "warning",
          rule: CI_RULE,
          evidence: `${run.workflow} ended ${run.conclusion} at ${run.at}${run.sha ? ` on ${run.sha.slice(0, 8)}` : ""}: ${run.url}`,
          by: BY_SERVICE,
        });
        const botId = this.#bot();
        if (created && botId) this.deps.field.update(incident.id, { botId, by: BY_SERVICE });
      } else if (existing && run.conclusion === "success")
        this.deps.field.update(existing.id, {
          status: "resolved",
          note: `${run.workflow} passes again: ${run.url}`,
          by: BY_SERVICE,
        });
    }
  }

  /** A bot's pull request that was merged or closed since the last look wakes that bot. */
  #pullRequests(prs: readonly BotPullRequest[]): void {
    for (const pr of prs) {
      const key = `pr:${pr.number}`;
      const before = this.deps.db.getGithubState(key);
      if (before === pr.state) continue;
      this.deps.db.setGithubState(key, pr.state);
      // Seen for the first time (or after a restart without state): only remembered.
      if (before === undefined || (pr.state !== "MERGED" && pr.state !== "CLOSED")) continue;
      const handle = pr.branch.slice("bot/".length).split("/")[0];
      const bot = this.deps.bots.list().find((b) => b.handle === handle);
      if (bot)
        this.deps.bots.notify(
          bot.id,
          pr.state === "MERGED"
            ? `Your pull request #${pr.number} "${pr.title}" was merged: ${pr.url}. Follow it through: when it is a firmware change, build and sign the release into the releases folder and hand the rollout to @tech; close what it fixed.`
            : `Your pull request #${pr.number} "${pr.title}" was closed without merging: ${pr.url}. Read why on GitHub and decide what is next.`,
        );
    }
    this.#view = { ...this.#view, pullRequests: [...prs] };
  }

  /** Issues for incidents that last or keep coming back; closed when their incident is resolved. */
  async #issues(repo: string, settings: EngineeringSettings): Promise<void> {
    const now = this.#now();
    for (const incident of this.deps.field.openIncidents()) {
      if (incident.issueUrl || incident.severity === "info" || incident.rule === CI_RULE) continue;
      const lasting = now - Date.parse(incident.openedAt) >= settings.issueAfterHours * HOUR;
      if (!lasting && incident.count < 3) continue;
      const url = (
        await this.#run([
          "gh",
          "issue",
          "create",
          "-R",
          repo,
          "--title",
          `[cockpit] ${incident.title}`,
          "--body",
          issueBody(incident),
        ])
      ).trim();
      this.deps.db.setGithubState(`issue:${incident.id}`, url);
      this.deps.field.update(incident.id, { issueUrl: url, by: BY_SERVICE });
    }
  }

  /** An incident was resolved: the issue this watcher opened for it is closed with what fixed it. */
  resolved(incident: Incident): void {
    const settings = this.settings();
    const url = this.deps.db.getGithubState(`issue:${incident.id}`);
    if (!settings.enabled || !settings.repository || !url || url.startsWith("closed ")) return;
    const fix = incident.steps.at(-1)?.text ?? "Resolved.";
    void this.#run([
      "gh",
      "issue",
      "close",
      url,
      "-R",
      settings.repository,
      "--comment",
      `Resolved in cockpit: ${fix}`,
    ])
      .then(() => this.deps.db.setGithubState(`issue:${incident.id}`, `closed ${url}`))
      .catch((error: unknown) => {
        this.#view = { ...this.#view, error: error instanceof Error ? error.message : String(error) };
        this.deps.changed();
      });
  }

  /** A new card from Jira goes to the engineer bot, when the owner asked for that. */
  cardSaved(task: Task, before: Task | undefined): void {
    if (before || task.botId || !this.settings().jiraToEngineer || !this.deps.tasks.isJira(task.id)) return;
    const engineer = this.deps.bots.list().find((b) => b.role === "engineer");
    if (engineer) this.deps.tasks.set({ ...task, botId: engineer.id });
  }
}

/** An issue's text: what the incident is about, never a site's customer or contact details. */
function issueBody(incident: Incident): string {
  return [
    `Opened by cockpit for incident ${incident.id} (${incident.severity}, rule ${incident.rule}).`,
    incident.count > 1
      ? `Seen ${incident.count} times since ${incident.openedAt}.`
      : `Open since ${incident.openedAt}.`,
    "",
    "Evidence:",
    "",
    "```",
    incident.evidence.slice(0, 4_000) || "(none)",
    "```",
    "",
    "cockpit closes this issue when the incident is resolved.",
  ].join("\n");
}
