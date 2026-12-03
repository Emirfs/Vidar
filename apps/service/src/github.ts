/**
 * Vidar's GitHub App (ADR 0034). `GithubManager` keeps the app (its key in the credential store under
 * `github-app`, what GitHub calls it in `github_state`), knows where it is installed, looks at the bots'
 * repositories every few minutes for what wakes them, and gives sessions a `GithubAccess` limited to the
 * repositories they may reach: the owner's chats and runs every installed one, a bot those in its
 * `github.repositories`.
 */
import { existsSync, mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  type GithubAccess,
  type GithubCommentInfo,
  type GithubItemInfo,
  type GithubItemSummary,
  type GithubRepoInfo,
  untrustedGithub,
} from "@vidar/harness";
import type { LoginInteraction, SecretStore } from "@vidar/llm";
import {
  type Bot,
  DEFAULT_GITHUB_SETTINGS,
  type GithubAppInfo,
  type GithubInstallation,
  type GithubSettings,
  type GithubView,
  type GithubWake,
} from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import {
  type AppKey,
  checkPrivateKey,
  createAppFromManifest,
  type Fetch,
  type Git,
  GithubClient,
  GithubError,
  gitAuthEnv,
  type MadeApp,
  type RawInstallation,
  runGit,
} from "./github-app.ts";
import { RequestError } from "./runs.ts";

export const GITHUB_SECRET = "github-app";
const INFO_KEY = "app:info";
const SETTINGS_KEY = "app:settings";
const cursorKey = (repo: string) => `watch:${repo.toLowerCase()}`;
const draftKey = (repo: string, number: number) => `draft:${repo.toLowerCase()}#${number}`;
const checkoutKey = (path: string) => `checkout:${resolve(path).toLowerCase()}`;
/** Mentions from these wake a bot without being listed (ADR 0034). */
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const WAKE_TEXT_CHARS = 3_000;
const DIFF_CHARS = 200_000;

/** The bot fields the manager reads. */
type BotLike = Pick<Bot, "id" | "handle" | "enabled" | "paused" | "github">;

export interface GithubDeps {
  db: ServiceDatabase;
  secrets: SecretStore;
  bots: { list(): readonly BotLike[]; notify(botId: string, text: string): void };
  /** Called after anything in `view()` changed. */
  onChange: () => void;
  fetch?: Fetch;
  git?: Git;
  now?: () => number;
}

interface StoredKey extends AppKey {
  clientId?: string;
  clientSecret?: string;
}

interface Checkout {
  repo: string;
  branch: string;
  base: string;
}

type Item = {
  number: number;
  title: string;
  state: string;
  draft?: boolean;
  user?: { login: string } | null;
  labels?: ({ name?: string } | string)[];
  comments?: number;
  created_at: string;
  updated_at: string;
  html_url: string;
  body?: string | null;
  pull_request?: { merged_at?: string | null };
  author_association?: string;
};

type RawComment = {
  user?: { login: string } | null;
  author_association?: string;
  body?: string | null;
  created_at: string;
  html_url: string;
  issue_url?: string;
  pull_request_url?: string;
  path?: string;
  line?: number | null;
  original_line?: number | null;
};

function labelNames(labels: Item["labels"]): string[] {
  return (labels ?? []).map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean);
}

function summaryOf(repo: string, item: Item): GithubItemSummary {
  return {
    repo,
    number: item.number,
    kind: item.pull_request ? "pull_request" : "issue",
    title: item.title,
    state: item.pull_request?.merged_at ? "merged" : item.state,
    ...(item.draft ? { draft: true } : {}),
    author: item.user?.login ?? "ghost",
    labels: labelNames(item.labels),
    comments: item.comments ?? 0,
    updatedAt: item.updated_at,
    url: item.html_url,
  };
}

function numberFromUrl(url: string | undefined): number | undefined {
  const match = /\/(\d+)$/.exec(url ?? "");
  return match ? Number(match[1]) : undefined;
}

function sameRepo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export class GithubManager {
  #client: GithubClient | undefined;
  #installations: GithubInstallation[] = [];
  #timer: ReturnType<typeof setInterval> | undefined;
  #polling: Promise<void> | undefined;
  #lastPollAt: string | undefined;
  #error: string | undefined;
  readonly #git: Git;
  readonly #now: () => number;

  constructor(private readonly deps: GithubDeps) {
    this.#git = deps.git ?? runGit;
    this.#now = deps.now ?? Date.now;
  }

  /** Reads the stored app, where it is installed, and starts looking at the bots' repositories. */
  async start(): Promise<void> {
    const raw = await this.deps.secrets.get(GITHUB_SECRET);
    if (raw !== null && this.info() !== undefined) {
      try {
        const key = JSON.parse(raw) as StoredKey;
        this.#client = this.#newClient(key);
      } catch {
        this.#error = "The stored app key cannot be read; set the app again.";
      }
    }
    await this.refresh().catch(() => undefined);
    this.#arm();
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  #newClient(key: AppKey): GithubClient {
    return new GithubClient(key, {
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
      now: this.#now,
    });
  }

  info(): GithubAppInfo | undefined {
    const raw = this.deps.db.getGithubState(INFO_KEY);
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as GithubAppInfo;
    } catch {
      return undefined;
    }
  }

  settings(): GithubSettings {
    const raw = this.deps.db.getGithubState(SETTINGS_KEY);
    let stored: Partial<GithubSettings> = {};
    try {
      stored = raw ? (JSON.parse(raw) as Partial<GithubSettings>) : {};
    } catch {}
    return { ...DEFAULT_GITHUB_SETTINGS, ...stored };
  }

  /** True when the app is set; sessions get the GitHub tools only then. */
  get connected(): boolean {
    return this.#client !== undefined && this.info() !== undefined;
  }

  view(): GithubView {
    const app = this.info();
    return {
      ...(app && this.#client ? { app } : {}),
      installations: this.#installations,
      settings: this.settings(),
      ...(this.#lastPollAt ? { lastPollAt: this.#lastPollAt } : {}),
      ...(this.#error ? { error: this.#error } : {}),
    };
  }

  setSettings(change: Partial<GithubSettings>): void {
    const next = { ...this.settings(), ...change };
    if (change.allowedUsers) next.allowedUsers = [...new Set(change.allowedUsers.map((u) => u.trim()))];
    this.deps.db.setGithubState(SETTINGS_KEY, JSON.stringify(next));
    this.#arm();
    this.deps.onChange();
  }

  #arm(): void {
    clearInterval(this.#timer);
    this.#timer = this.connected
      ? setInterval(() => void this.poll(), this.settings().pollMinutes * 60_000)
      : undefined;
    this.#timer?.unref?.();
  }

  #require(): GithubClient {
    if (this.#client === undefined)
      throw new RequestError("Vidar's GitHub App is not set up. Set it up in Settings › GitHub.");
    return this.#client;
  }

  /** Stores a made or pasted app after GitHub confirmed its key works. */
  async #adopt(key: StoredKey, made?: MadeApp): Promise<void> {
    const client = this.#newClient(key);
    const app = await client.app<{
      id: number;
      slug: string;
      name: string;
      owner?: { login?: string };
      html_url: string;
    }>("/app", { what: "Reading the app" });
    const botLogin = `${app.slug}[bot]`;
    let botUserId: number | undefined;
    try {
      const user = await client.app<{ id: number }>(`/users/${encodeURIComponent(botLogin)}`, {
        what: "Reading the app's bot user",
      });
      botUserId = user.id;
    } catch {
      // Commits then carry the plain noreply address; GitHub still shows the app.
    }
    const info: GithubAppInfo = {
      id: app.id,
      slug: app.slug,
      name: app.name,
      owner: app.owner?.login ?? made?.owner ?? "",
      htmlUrl: app.html_url,
      botLogin,
      ...(botUserId ? { botUserId } : {}),
    };
    await this.deps.secrets.set(GITHUB_SECRET, JSON.stringify(key));
    this.deps.db.setGithubState(INFO_KEY, JSON.stringify(info));
    this.#client = client;
    this.#error = undefined;
    await this.refresh().catch(() => undefined);
    this.#arm();
    this.deps.onChange();
  }

  /** `github_app_create`: GitHub's manifest flow in the browser; resolves to the app's slug. */
  async create(
    params: { name: string; organization?: string },
    interaction: LoginInteraction,
  ): Promise<string> {
    const made = await createAppFromManifest(params, interaction, this.deps.fetch);
    interaction.notify({ type: "progress", message: "Checking the app's key…" });
    await this.#adopt(
      {
        appId: made.id,
        privateKey: made.pem,
        ...(made.clientId ? { clientId: made.clientId } : {}),
        ...(made.clientSecret ? { clientSecret: made.clientSecret } : {}),
      },
      made,
    );
    interaction.notify({
      type: "info",
      message: `Install it on the repositories Vidar may work on: ${made.htmlUrl}/installations/new`,
    });
    return made.slug;
  }

  /** `github_app_set`: an app made by hand, from its ID and private key. */
  async set(appId: number, privateKey: string): Promise<void> {
    const pem = privateKey.trim().replace(/\r\n/g, "\n");
    try {
      checkPrivateKey(pem);
    } catch (error) {
      throw new RequestError(
        `That is not a usable private key: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      await this.#adopt({ appId, privateKey: pem });
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
  }

  /** `github_app_remove`: forgets the app and its key; the app stays on GitHub. */
  async remove(): Promise<void> {
    await this.deps.secrets.delete(GITHUB_SECRET);
    this.deps.db.setGithubState(INFO_KEY, "");
    this.#client = undefined;
    this.#installations = [];
    this.#error = undefined;
    this.#arm();
    this.deps.onChange();
  }

  /** Reads where the app is installed and which repositories each installation reaches. */
  async refresh(): Promise<void> {
    const client = this.#client;
    if (client === undefined) {
      this.#installations = [];
      return;
    }
    try {
      const raw = await client.app<RawInstallation[]>("/app/installations?per_page=100", {
        what: "Listing the app's installations",
      });
      const installations: GithubInstallation[] = [];
      for (const installation of raw) {
        const repos = await client.pages<{ full_name: string }>(
          installation.id,
          "/installation/repositories",
          "Listing an installation's repositories",
          1_000,
          (page) => (page as { repositories: { full_name: string }[] }).repositories,
        );
        installations.push({
          id: installation.id,
          account: installation.account.login,
          selection: installation.repository_selection,
          repositories: repos.map((r) => r.full_name).sort(),
        });
      }
      this.#installations = installations;
      this.#error = undefined;
    } catch (error) {
      this.#error = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.deps.onChange();
    }
  }

  #installationOf(repo: string): number {
    const found = this.#installations.find((i) => i.repositories.some((r) => sameRepo(r, repo)));
    if (found === undefined)
      throw new RequestError(
        `Vidar's app is not installed on ${repo}. Install it there from Settings › GitHub, then refresh.`,
      );
    return found.id;
  }

  /** Every repository the app reaches, `owner/name`. */
  repositories(): string[] {
    return this.#installations.flatMap((i) => i.repositories);
  }

  // ── Watching ────────────────────────────────────────────────────────────────────────────────────────────

  /** Looks at the bots' repositories now; a look asked for while one runs waits for that one. */
  poll(): Promise<void> {
    this.#polling ??= this.#poll().finally(() => {
      this.#polling = undefined;
    });
    return this.#polling;
  }

  #watchers(): BotLike[] {
    return this.deps.bots.list().filter((b) => b.enabled && !b.paused && (b.github?.wakes.length ?? 0) > 0);
  }

  async #poll(): Promise<void> {
    const client = this.#client;
    const app = this.info();
    if (client === undefined || app === undefined) return;
    const watchers = this.#watchers();
    const repos = new Map<string, string>();
    for (const bot of watchers)
      for (const repo of bot.github?.repositories ?? []) repos.set(repo.toLowerCase(), repo);
    const start = new Date(this.#now()).toISOString();
    const errors: string[] = [];
    for (const repo of repos.values()) {
      try {
        await this.#look(client, app, repo, start, watchers);
      } catch (error) {
        errors.push(`${repo}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.#lastPollAt = start;
    this.#error = errors.length > 0 ? errors.join(" · ") : undefined;
    this.deps.onChange();
  }

  async #look(client: GithubClient, app: GithubAppInfo, repo: string, start: string, watchers: BotLike[]) {
    const installation = this.#installationOf(repo);
    const since = this.deps.db.getGithubState(cursorKey(repo));
    // The first look only sets where the next one starts: nothing from before wakes anyone.
    if (!since) {
      this.deps.db.setGithubState(cursorKey(repo), start);
      return;
    }
    const from = Date.parse(since);
    const until = Date.parse(start);
    const fresh = (at: string) => {
      const t = Date.parse(at);
      return t > from && t <= until;
    };
    const self = (login: string | undefined) => login?.toLowerCase() === app.botLogin.toLowerCase();
    const wake = (kind: GithubWake, text: string) => {
      for (const bot of watchers)
        if (bot.github?.wakes.includes(kind) && bot.github.repositories.some((r) => sameRepo(r, repo)))
          this.deps.bots.notify(bot.id, text);
    };

    const items = await client.pages<Item>(
      installation,
      `/repos/${repo}/issues?state=all&sort=updated&direction=desc&since=${encodeURIComponent(since)}`,
      "Looking at issues and pull requests",
      300,
    );
    for (const item of items) {
      if (self(item.user?.login)) continue;
      const pr = item.pull_request !== undefined;
      const name = `${repo}#${item.number}`;
      const title = untrustedGithub(repo, String(item.number), item.title);
      if (pr) {
        const before = this.deps.db.getGithubState(draftKey(repo, item.number));
        const opened = fresh(item.created_at);
        if (item.draft) {
          if (opened || before === undefined)
            this.deps.db.setGithubState(draftKey(repo, item.number), "draft");
          continue;
        }
        if (opened || before === "draft") {
          this.deps.db.setGithubState(draftKey(repo, item.number), "ready");
          wake(
            "pull_request",
            `On GitHub, ${item.user?.login ?? "someone"} ${opened ? "opened" : "marked ready for review"} pull request ${name}: ${item.html_url}\n${title}\nRead it with github_read and do your job.`,
          );
        }
      } else if (fresh(item.created_at) && item.state === "open")
        wake(
          "issue",
          `On GitHub, ${item.user?.login ?? "someone"} opened issue ${name}: ${item.html_url}\n${title}\nRead it with github_read and do your job.`,
        );
    }

    const settings = this.settings();
    const allowed = new Set(settings.allowedUsers.map((u) => u.toLowerCase()));
    const mention = new RegExp(
      `(^|[^\\w/-])@${app.slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\[bot\\])?(?![\\w-])`,
      "i",
    );
    const comments = [
      ...(await client.pages<RawComment>(
        installation,
        `/repos/${repo}/issues/comments?sort=created&direction=asc&since=${encodeURIComponent(since)}`,
        "Looking at comments",
        300,
      )),
      ...(await client.pages<RawComment>(
        installation,
        `/repos/${repo}/pulls/comments?sort=created&direction=asc&since=${encodeURIComponent(since)}`,
        "Looking at review comments",
        300,
      )),
    ];
    for (const comment of comments) {
      const login = comment.user?.login;
      if (!fresh(comment.created_at) || self(login) || !mention.test(comment.body ?? "")) continue;
      const trusted =
        TRUSTED.has(comment.author_association ?? "") || allowed.has(login?.toLowerCase() ?? "");
      if (!trusted) continue;
      const number = numberFromUrl(comment.issue_url ?? comment.pull_request_url);
      const where = number ? `${repo}#${number}` : repo;
      const line = comment.path ? ` on ${comment.path}${comment.line ? `:${comment.line}` : ""}` : "";
      wake(
        "mention",
        `On GitHub, ${login} mentioned you on ${where}${line}: ${comment.html_url}\n${untrustedGithub(repo, String(number ?? ""), (comment.body ?? "").slice(0, WAKE_TEXT_CHARS))}\nRead the thread with github_read and answer there if your job covers it.`,
      );
    }
    this.deps.db.setGithubState(cursorKey(repo), start);
  }

  // ── What sessions reach ─────────────────────────────────────────────────────────────────────────────────

  /**
   * The GitHub tools' view of the app for one session. `repos` gives the repositories it may reach ("all":
   * every installed one), read at each call so a bot's page takes effect at once; `post` whether posting
   * waits for the user; `who` names its contribution branches.
   */
  access(
    repos: () => readonly string[] | "all",
    post: () => "ask" | "own" | "mode",
    who: string,
  ): GithubAccess {
    const allowed = (repo: string): string => {
      const scope = repos();
      const installed = this.repositories();
      const name = installed.find((r) => sameRepo(r, repo));
      if (name === undefined)
        throw new RequestError(
          `Vidar's app is not installed on ${repo}. Installed: ${installed.join(", ") || "none"}.`,
        );
      if (scope !== "all" && !scope.some((r) => sameRepo(r, repo)))
        throw new RequestError(
          `${repo} is not one of your repositories. Yours: ${scope.join(", ") || "none"}.`,
        );
      return name;
    };
    const as = <T>(repo: string, path: string, call: Parameters<GithubClient["as"]>[2]) =>
      this.#require().as<T>(this.#installationOf(repo), path, call);
    const identity = () => {
      const app = this.info();
      return { login: app?.botLogin ?? "the app", mention: app ? `@${app.slug}` : "" };
    };

    return {
      identity,
      post,
      repos: async () => {
        const scope = repos();
        const names = this.repositories().filter((r) => scope === "all" || scope.some((s) => sameRepo(s, r)));
        const out: GithubRepoInfo[] = [];
        for (const name of names) {
          const data = await as<{ private: boolean; default_branch: string; description?: string | null }>(
            name,
            `/repos/${name}`,
            { what: "Reading a repository" },
          );
          out.push({
            name,
            private: data.private,
            defaultBranch: data.default_branch,
            ...(data.description ? { description: data.description } : {}),
          });
        }
        return out;
      },
      list: async (query) => {
        const repo = allowed(query.repo);
        const q = [
          `repo:${repo}`,
          query.kind === "pull_request" ? "is:pr" : query.kind === "issue" ? "is:issue" : "",
          query.state && query.state !== "all" ? `is:${query.state}` : "",
          ...(query.labels ?? []).map((l) => `label:"${l.replace(/"/g, "")}"`),
          query.text ?? "",
        ]
          .filter(Boolean)
          .join(" ");
        const data = await as<{ items: Item[] }>(
          repo,
          `/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=${query.limit}`,
          { what: "Searching issues and pull requests" },
        );
        return data.items.map((item) => summaryOf(repo, item));
      },
      read: async (repoName, number, diff) => {
        const repo = allowed(repoName);
        const item = await as<Item>(repo, `/repos/${repo}/issues/${number}`, { what: "Reading the item" });
        const comments = await this.#require().pages<RawComment>(
          this.#installationOf(repo),
          `/repos/${repo}/issues/${number}/comments`,
          "Reading comments",
          200,
        );
        const thread: GithubCommentInfo[] = comments.map((c) => ({
          kind: "comment",
          author: c.user?.login ?? "ghost",
          ...(c.author_association ? { association: c.author_association } : {}),
          body: c.body ?? "",
          at: c.created_at,
        }));
        const info: GithubItemInfo = { ...summaryOf(repo, item), body: item.body ?? "", thread };
        if (item.pull_request === undefined) return info;
        const pr = await as<{
          draft?: boolean;
          merged?: boolean;
          head: { ref: string; sha: string; repo?: { full_name: string } | null };
          base: { ref: string };
        }>(repo, `/repos/${repo}/pulls/${number}`, { what: "Reading the pull request" });
        const reviews = await this.#require().pages<{
          user?: { login: string } | null;
          author_association?: string;
          state: string;
          body?: string | null;
          submitted_at?: string;
        }>(this.#installationOf(repo), `/repos/${repo}/pulls/${number}/reviews`, "Reading reviews", 100);
        const lines = await this.#require().pages<RawComment>(
          this.#installationOf(repo),
          `/repos/${repo}/pulls/${number}/comments`,
          "Reading review comments",
          300,
        );
        const files = await this.#require().pages<{
          filename: string;
          status: string;
          additions: number;
          deletions: number;
        }>(this.#installationOf(repo), `/repos/${repo}/pulls/${number}/files`, "Reading changed files", 300);
        let checks: string[] = [];
        try {
          const runs = await as<{
            check_runs: { name: string; status: string; conclusion: string | null }[];
          }>(repo, `/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`, {
            what: "Reading checks",
          });
          checks = runs.check_runs.map((r) => `${r.name}: ${r.conclusion ?? r.status}`);
        } catch {
          // Checks are a help, not a need.
        }
        info.thread = [
          ...thread,
          ...reviews
            .filter((r) => r.state !== "PENDING")
            .map(
              (r): GithubCommentInfo => ({
                kind: "review",
                author: r.user?.login ?? "ghost",
                ...(r.author_association ? { association: r.author_association } : {}),
                state: r.state,
                body: r.body ?? "",
                at: r.submitted_at ?? "",
              }),
            ),
          ...lines.map(
            (c): GithubCommentInfo => ({
              kind: "line",
              author: c.user?.login ?? "ghost",
              ...(c.author_association ? { association: c.author_association } : {}),
              ...(c.path ? { path: c.path } : {}),
              ...((c.line ?? c.original_line) ? { line: (c.line ?? c.original_line) as number } : {}),
              body: c.body ?? "",
              at: c.created_at,
            }),
          ),
        ].sort((a, b) => a.at.localeCompare(b.at));
        info.head =
          pr.head.repo && !sameRepo(pr.head.repo.full_name, repo)
            ? `${pr.head.repo.full_name}:${pr.head.ref}`
            : pr.head.ref;
        info.base = pr.base.ref;
        info.headSha = pr.head.sha;
        if (pr.draft) info.draft = true;
        info.files = files.map((f) => ({
          path: f.filename,
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
        }));
        if (checks.length > 0) info.checks = checks;
        if (diff) {
          const text = await as<string>(repo, `/repos/${repo}/pulls/${number}`, {
            what: "Reading the diff",
            accept: "application/vnd.github.diff",
          });
          info.diff = text.slice(0, DIFF_CHARS);
        }
        return info;
      },
      comment: async (repoName, number, body) => {
        const repo = allowed(repoName);
        const made = await as<{ html_url: string }>(repo, `/repos/${repo}/issues/${number}/comments`, {
          method: "POST",
          body: { body },
          what: "Commenting",
        });
        return `Commented on ${repo}#${number}: ${made.html_url}`;
      },
      review: async (repoName, number, review) => {
        const repo = allowed(repoName);
        const made = await as<{ html_url: string }>(repo, `/repos/${repo}/pulls/${number}/reviews`, {
          method: "POST",
          body: {
            event: review.event,
            body: review.body,
            comments: review.comments.map((c) => ({
              path: c.path,
              line: c.line,
              side: "RIGHT",
              body: c.body,
            })),
          },
          what: "Reviewing",
        });
        return `Reviewed ${repo}#${number} (${review.event}, ${review.comments.length} line comment(s)): ${made.html_url}`;
      },
      label: async (repoName, number, add, remove) => {
        const repo = allowed(repoName);
        if (add.length > 0)
          await as(repo, `/repos/${repo}/issues/${number}/labels`, {
            method: "POST",
            body: { labels: add },
            what: "Adding labels",
          });
        for (const name of remove)
          await as(repo, `/repos/${repo}/issues/${number}/labels/${encodeURIComponent(name)}`, {
            method: "DELETE",
            what: `Removing the label ${name}`,
          }).catch((error: unknown) => {
            if (!(error instanceof Error && /HTTP 404|found nothing/.test(error.message))) throw error;
          });
        return `Labels on ${repo}#${number}: ${[...add.map((l) => `+${l}`), ...remove.map((l) => `−${l}`)].join(", ")}`;
      },
      issue: async (repoName, change) => {
        const repo = allowed(repoName);
        if (change.action === "open") {
          const made = await as<{ number: number; html_url: string }>(repo, `/repos/${repo}/issues`, {
            method: "POST",
            body: {
              title: change.title,
              body: change.body,
              ...(change.labels.length > 0 ? { labels: change.labels } : {}),
            },
            what: "Opening an issue",
          });
          return `Opened ${repo}#${made.number}: ${made.html_url}`;
        }
        if (change.comment)
          await as(repo, `/repos/${repo}/issues/${change.number}/comments`, {
            method: "POST",
            body: { body: change.comment },
            what: "Commenting",
          });
        const done = await as<{ html_url: string }>(repo, `/repos/${repo}/issues/${change.number}`, {
          method: "PATCH",
          body: { state: change.action === "close" ? "closed" : "open" },
          what: change.action === "close" ? "Closing" : "Reopening",
        });
        return `${change.action === "close" ? "Closed" : "Reopened"} ${repo}#${change.number}: ${done.html_url}`;
      },
      merge: async (repoName, number, merge) => {
        const repo = allowed(repoName);
        const done = await as<{ sha?: string }>(repo, `/repos/${repo}/pulls/${number}/merge`, {
          method: "PUT",
          body: {
            merge_method: merge.method,
            ...(merge.sha ? { sha: merge.sha } : {}),
            ...(merge.title ? { commit_title: merge.title } : {}),
          },
          what: `Merging ${repo}#${number}`,
        }).catch((error: unknown) => {
          // GitHub's own reason (a required check, a missing review, a moved head) is the useful part.
          if (error instanceof GithubError && error.status === 409)
            throw new RequestError(
              `${error.message} The head is not the commit you reviewed: read it again.`,
            );
          if (error instanceof GithubError && error.status === 405)
            throw new RequestError(
              `${error.message} GitHub will not merge it now (branch protection, checks or reviews).`,
            );
          throw error;
        });
        return `Merged ${repo}#${number} (${merge.method})${done?.sha ? ` as ${done.sha.slice(0, 7)}` : ""}: https://github.com/${repo}/pull/${number}`;
      },
      checkout: async (repoName, topic, folder) => {
        const repo = allowed(repoName);
        const installation = this.#installationOf(repo);
        const token = await this.#require().token(installation);
        const meta = await as<{ default_branch: string }>(repo, `/repos/${repo}`, {
          what: "Reading the repository",
        });
        const base = meta.default_branch;
        const branch = `vidar/${who}/${topic}`;
        const name = repo.split("/")[1] as string;
        mkdirSync(folder, { recursive: true });
        // A folder of its own per checkout: one left from an earlier change keeps its work.
        let path = join(folder, name);
        for (let n = 2; existsSync(path); n++) path = join(folder, `${name}-${n}`);
        await this.#run(["clone", "--quiet", `https://github.com/${repo}.git`, path], folder, token);
        await this.#run(["checkout", "--quiet", "-b", branch], path);
        const app = this.info();
        if (app) {
          await this.#run(["config", "user.name", app.botLogin], path);
          await this.#run(
            [
              "config",
              "user.email",
              app.botUserId
                ? `${app.botUserId}+${app.botLogin}@users.noreply.github.com`
                : `${app.botLogin}@users.noreply.github.com`,
            ],
            path,
          );
        }
        this.deps.db.setGithubState(
          checkoutKey(path),
          JSON.stringify({ repo, branch, base } satisfies Checkout),
        );
        return { path, branch, base };
      },
      push: async (path) => {
        const checkout = this.#checkout(path);
        allowed(checkout.repo);
        const head = (await this.#run(["rev-parse", "--abbrev-ref", "HEAD"], path)).trim();
        if (head !== checkout.branch)
          throw new RequestError(
            `${basename(path)} is on ${head}, not ${checkout.branch}; switch back to push.`,
          );
        const ahead = (
          await this.#run(["rev-list", "--count", `origin/${checkout.base}..HEAD`], path)
        ).trim();
        if (ahead === "0") throw new RequestError("There is nothing to push: commit your change first.");
        const token = await this.#require().token(this.#installationOf(checkout.repo));
        await this.#run(["push", "--quiet", "origin", `HEAD:refs/heads/${checkout.branch}`], path, token);
        return `Pushed ${checkout.branch} to ${checkout.repo} (${ahead} commit(s) on ${checkout.base}).`;
      },
      pullRequest: async (path, input) => {
        const checkout = this.#checkout(path);
        const repo = allowed(checkout.repo);
        const made = await as<{ number: number; html_url: string }>(repo, `/repos/${repo}/pulls`, {
          method: "POST",
          body: {
            title: input.title,
            body: input.body,
            head: checkout.branch,
            base: checkout.base,
            draft: input.draft,
          },
          what: "Opening the pull request",
        });
        return `Opened pull request ${repo}#${made.number}: ${made.html_url}`;
      },
    };
  }

  #checkout(path: string): Checkout {
    const raw = this.deps.db.getGithubState(checkoutKey(path));
    if (!raw) throw new RequestError(`${path} is not a folder github_checkout made.`);
    return JSON.parse(raw) as Checkout;
  }

  /** Runs `git`; with a token, only this command's environment carries it, and no error text repeats it. */
  async #run(args: readonly string[], cwd: string, token?: string): Promise<string> {
    const result = await this.#git(args, { cwd, ...(token ? { env: gitAuthEnv(token) } : {}) });
    if (result.code !== 0) {
      let text = (result.stderr || result.stdout).trim();
      if (token) text = text.split(token).join("***");
      throw new RequestError(`git ${args[0]} failed: ${text.slice(0, 500)}`);
    }
    return result.stdout;
  }
}
