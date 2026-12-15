/**
 * A repository's pull requests on their way to the installed app (`github_prs`): opened, checked, merged
 * into `main`, carried by a release pull request, tagged with its installer built, and installed here.
 * Every author's, read through the owner's own `gh` (never written), one repository at a time, each reading
 * kept in memory for two minutes.
 *
 * A merged pull request is in the first release whose release pull request merged after it, because
 * merging the release pull request tags `main` as it stands then (ADR 0044); a release pull request is in
 * its own release. It is installed once the running service is that version or newer.
 */
import type {
  GithubPrsView,
  MyPull,
  PrCheck,
  PrFile,
  PrNeed,
  PrRelease,
  PrReview,
  PrStage,
} from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import { gitArgs, spawnText } from "./git-process.ts";
import { githubSlug } from "./repository.ts";
import { compareVersions } from "./self-update.ts";

/** Vidar's repository, whose releases the installed app updates from (`tauri.conf.json`'s endpoint). */
export const RELEASE_REPO = "Emirfs/Vidar";
/** release-please's branch for the release pull request (its component is the package name, `vidar`). */
const RELEASE_BRANCH = "release-please--branches--main--components--vidar";
const WINDOW_DAYS = 14;
/** How long a reading of GitHub is reused. */
export const PRS_TTL_MS = 120_000;
/** Repositories offered to pick from. */
const MAX_REPOS = 12;
/** Pull requests read from one repository. */
const MAX_PULLS = 60;
/** Files named per pull request. */
const TOP_FILES = 3;
const GH_TIMEOUT_MS = 20_000;
/** `github_state` key: when this computer first ran each version, `{ "0.4.0": iso }` ("" when not known). */
const INSTALLS_KEY = "prs:installs";

/** Runs `gh` with these arguments and gives its output; throws when it fails, `GhMissing` when absent. */
export type Gh = (args: string[]) => Promise<string>;

export class GhMissing extends Error {}

const defaultGh: Gh = async (args) => {
  if (!Bun.which("gh")) throw new GhMissing("gh is not installed on the service computer.");
  const done = await spawnText("gh", args, { signal: AbortSignal.timeout(GH_TIMEOUT_MS) });
  if (done.cancelled) throw new Error("gh took too long.");
  if (done.code !== 0) throw new Error(done.stderr.trim().split("\n")[0] || `gh exited with ${done.code}`);
  return done.stdout;
};

export interface PrTimelineDeps {
  db: ServiceDatabase;
  /** The running service's version. */
  version: string;
  /** Repositories (`owner/name`) of the owner's saved projects; read from their `origin` by default. */
  projectRepos?: () => Promise<string[]>;
  gh?: Gh;
  now?: () => Date;
}

// gh's JSON, the fields asked for.

interface GhCheckRun {
  __typename: "CheckRun";
  name: string;
  status: string;
  conclusion: string | null;
  detailsUrl?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}
interface GhStatusContext {
  __typename: "StatusContext";
  context: string;
  state: string;
  targetUrl?: string | null;
}
interface GhPull {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  state: string;
  createdAt: string;
  mergedAt?: string | null;
  statusCheckRollup?: (GhCheckRun | GhStatusContext)[] | null;
  reviewDecision?: string | null;
  mergeable?: string | null;
  author?: { login: string; is_bot?: boolean } | null;
  headRefName?: string;
  headRefOid?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  files?: PrFile[] | null;
  latestReviews?: { author?: { login: string } | null; state: string }[] | null;
}
interface GhReleasePull {
  number: number;
  title: string;
  url: string;
  state: string;
  mergedAt?: string | null;
  mergeCommit?: { oid: string } | null;
}
interface GhRelease {
  tagName: string;
  publishedAt?: string | null;
  isDraft: boolean;
}
interface GhRun {
  headSha: string;
  status: string;
  conclusion?: string | null;
  url: string;
  updatedAt: string;
}

const PULL_FIELDS = [
  "number,title,url,isDraft,state,createdAt,mergedAt,statusCheckRollup,reviewDecision,mergeable",
  "author,headRefName,headRefOid,additions,deletions,changedFiles,files,latestReviews",
].join(",");

const REVIEW_STATE: Record<string, PrReview["state"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
  PENDING: "pending",
};

const DECISION: Record<string, MyPull["review"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes",
  REVIEW_REQUIRED: "required",
};

const iso = (value: string | null | undefined) => {
  if (!value || value.startsWith("0001-")) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
};

const day = (date: Date) => date.toISOString().slice(0, 10);

/** A check as the timeline shows it. */
export function checkOf(item: GhCheckRun | GhStatusContext): PrCheck {
  if (item.__typename === "StatusContext") {
    const state = item.state.toUpperCase();
    return {
      name: item.context,
      state: state === "SUCCESS" ? "passed" : state === "FAILURE" || state === "ERROR" ? "failed" : "pending",
      ...(item.targetUrl ? { url: item.targetUrl } : {}),
    };
  }
  const status = item.status.toUpperCase();
  const conclusion = (item.conclusion ?? "").toUpperCase();
  const state: PrCheck["state"] =
    status !== "COMPLETED"
      ? status === "WAITING"
        ? "waiting"
        : "pending"
      : conclusion === "SUCCESS"
        ? "passed"
        : conclusion === "NEUTRAL" || conclusion === "SKIPPED"
          ? "skipped"
          : conclusion === "ACTION_REQUIRED"
            ? "waiting"
            : "failed";
  const startedAt = iso(item.startedAt);
  const completedAt = iso(item.completedAt);
  return {
    name: item.name,
    state,
    ...(item.detailsUrl ? { url: item.detailsUrl } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(completedAt && status === "COMPLETED" ? { completedAt } : {}),
  };
}

function runState(run: GhRun): NonNullable<PrRelease["installer"]> {
  const status = run.status.toLowerCase();
  if (status === "completed") return run.conclusion === "success" ? "passed" : "failed";
  return status === "waiting" || status === "action_required" ? "waiting" : "pending";
}

/** What the open pull request is waiting on the owner for. */
function needsOf(pull: GhPull, checks: readonly PrCheck[]): PrNeed[] {
  const needs: PrNeed[] = [];
  if (checks.some((check) => check.state === "failed")) needs.push("failing");
  if (checks.some((check) => check.state === "waiting")) needs.push("approval");
  if (pull.reviewDecision === "CHANGES_REQUESTED") needs.push("changes");
  if (pull.mergeable === "CONFLICTING") needs.push("conflict");
  return needs;
}

/**
 * Vidar's releases from the release pull requests, GitHub's releases and the release workflow's runs,
 * newest first; `installs` says when this computer first ran a version.
 */
export function matchReleases(
  pulls: readonly GhReleasePull[],
  releases: readonly GhRelease[],
  runs: readonly GhRun[],
  version: string,
  installs: Readonly<Record<string, string>>,
): PrRelease[] {
  const out: PrRelease[] = [];
  for (const pull of pulls) {
    const found = /release v?(\d+\.\d+\.\d+)/i.exec(pull.title)?.[1];
    const mergedAt = iso(pull.mergedAt);
    if (!found || (!mergedAt && pull.state.toUpperCase() !== "OPEN")) continue;
    const tag = mergedAt ? releases.find((r) => !r.isDraft && r.tagName === `v${found}`) : undefined;
    const run = pull.mergeCommit ? runs.find((r) => r.headSha === pull.mergeCommit?.oid) : undefined;
    const installer = run ? runState(run) : undefined;
    const installed = mergedAt !== undefined && compareVersions(found, version) <= 0;
    // The first time this computer ran this version or a newer one.
    const installedAt = installed
      ? Object.entries(installs)
          .filter(([v, at]) => at !== "" && compareVersions(v, found) >= 0)
          .map(([, at]) => at)
          .sort()[0]
      : undefined;
    const publishedAt = iso(tag?.publishedAt);
    out.push({
      version: found,
      number: pull.number,
      url: pull.url,
      ...(mergedAt ? { mergedAt } : {}),
      ...(tag ? { tag: tag.tagName } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(installer ? { installer, installerUrl: run?.url } : {}),
      ...(installer === "passed" && run ? { builtAt: iso(run.updatedAt) } : {}),
      installed,
      ...(installedAt ? { installedAt } : {}),
    });
  }
  // Open first, then by merge time, newest first.
  return out.sort((a, b) => (b.mergedAt ?? "9").localeCompare(a.mergedAt ?? "9"));
}

/** The release a pull request merged at `mergedAt` went into: the oldest merged after it, else the open one. */
export function releaseFor(mergedAt: string, releases: readonly PrRelease[]): PrRelease | undefined {
  let match: PrRelease | undefined;
  for (const release of releases) {
    if (release.mergedAt === undefined || release.mergedAt > mergedAt) match = release;
    else break;
  }
  return match;
}

/** A pull request and where it stands. Closed without merging gives none. */
export function pullOf(
  repo: string,
  pull: GhPull,
  releaseRepo: string,
  releases: readonly PrRelease[],
): MyPull | undefined {
  const mergedAt = iso(pull.mergedAt);
  const createdAt = iso(pull.createdAt);
  if (!createdAt) return undefined;
  const open = pull.state.toUpperCase() === "OPEN";
  if (!open && !mergedAt) return undefined;
  const checks = (pull.statusCheckRollup ?? []).map(checkOf);
  const followed = repo === releaseRepo;
  // A release pull request carries its own release, open or merged.
  const own = followed ? releases.find((r) => r.number === pull.number) : undefined;
  let stage: PrStage;
  let needs: PrNeed[] = [];
  let release: PrRelease | undefined = own;
  if (!mergedAt) {
    needs = needsOf(pull, checks);
    stage = needs.length > 0 ? "needs_you" : "open";
  } else if (!followed) {
    stage = "done";
  } else {
    release ??= releaseFor(mergedAt, releases);
    if (!release?.mergedAt) stage = "merged";
    else if (release.installed) stage = "installed";
    else if (release.installer === "failed") {
      stage = "needs_you";
      needs = ["installer"];
    } else stage = "released";
  }
  const review = DECISION[pull.reviewDecision ?? ""];
  return {
    repo,
    number: pull.number,
    title: pull.title,
    url: pull.url,
    draft: pull.isDraft,
    createdAt,
    ...(mergedAt ? { mergedAt } : {}),
    stage,
    needs,
    checks,
    ...(release ? { release: release.version } : {}),
    author: pull.author?.login ?? "",
    authorBot: pull.author?.is_bot === true || (pull.author?.login ?? "").startsWith("app/"),
    branch: pull.headRefName ?? "",
    head: pull.headRefOid ?? "",
    additions: pull.additions ?? 0,
    deletions: pull.deletions ?? 0,
    changedFiles: pull.changedFiles ?? 0,
    files: [...(pull.files ?? [])]
      .sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions))
      .slice(0, TOP_FILES)
      .map(({ path, additions, deletions }) => ({ path, additions, deletions })),
    ...(review ? { review } : {}),
    reviews: (pull.latestReviews ?? []).flatMap((r) => {
      const state = REVIEW_STATE[r.state.toUpperCase()];
      return r.author?.login && state ? [{ author: r.author.login, state }] : [];
    }),
  };
}

/** The repositories of saved projects, from each one's `origin`; a folder without a GitHub origin gives none. */
async function originRepos(db: ServiceDatabase): Promise<string[]> {
  const repos = await Promise.all(
    db.listProjects().map(async (project) => {
      try {
        const done = await spawnText("git", gitArgs(project.path, ["remote", "get-url", "origin"]), {
          signal: AbortSignal.timeout(5_000),
        });
        return done.code === 0 ? githubSlug(done.stdout) : undefined;
      } catch {
        return undefined;
      }
    }),
  );
  return repos.filter((repo): repo is string => repo !== undefined);
}

export class PrTimeline {
  readonly #deps: PrTimelineDeps;
  readonly #gh: Gh;
  /** The last reading of each repository, and the one under way. */
  readonly #cached = new Map<string, GithubPrsView>();
  readonly #reading = new Map<string, Promise<GithubPrsView>>();
  /** The login gh is signed in as, once read. */
  #login: string | undefined;

  constructor(deps: PrTimelineDeps) {
    this.#deps = deps;
    this.#gh = deps.gh ?? defaultGh;
    // Remember when this computer first ran this version: where a pull request's bar ends. The version
    // it ran when this was first kept came earlier, at a time not known ("").
    const installs = this.#installs();
    if (installs[deps.version] === undefined) {
      installs[deps.version] = Object.keys(installs).length === 0 ? "" : this.#now().toISOString();
      deps.db.setGithubState(INSTALLS_KEY, JSON.stringify(installs));
    }
  }

  #now(): Date {
    return this.#deps.now?.() ?? new Date();
  }

  #installs(): Record<string, string> {
    const raw = this.#deps.db.getGithubState(INSTALLS_KEY);
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, string>;
    } catch {
      return {};
    }
  }

  /**
   * A repository's pull requests (Vidar's by default), read again when `refresh` or when the last reading
   * is older than two minutes.
   */
  async view(repo = RELEASE_REPO, refresh = false): Promise<GithubPrsView> {
    const key = repo.toLowerCase();
    const cached = this.#cached.get(key);
    if (!refresh && cached && this.#now().getTime() - Date.parse(cached.at) < PRS_TTL_MS) return cached;
    let reading = this.#reading.get(key);
    if (!reading) {
      reading = this.#read(repo).finally(() => this.#reading.delete(key));
      this.#reading.set(key, reading);
    }
    return reading;
  }

  /** Drops a repository's reading, after the page changed something there. */
  forget(repo: string): void {
    this.#cached.delete(repo.toLowerCase());
  }

  async #json<T>(args: string[]): Promise<T> {
    return JSON.parse(await this.#gh(args)) as T;
  }

  async #read(asked: string): Promise<GithubPrsView> {
    const followed = asked.toLowerCase() === RELEASE_REPO.toLowerCase();
    const repo = followed ? RELEASE_REPO : asked;
    const now = this.#now();
    const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
    const { version } = this.#deps;
    const failed = new Set<string>();
    let noGh = false;
    const attempt = async <T>(where: string, read: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await read();
      } catch (error) {
        if (error instanceof GhMissing) noGh = true;
        else failed.add(where);
        return fallback;
      }
    };
    const searched = attempt(
      "",
      () =>
        this.#json<{ repository: { nameWithOwner: string } }[]>([
          "search",
          "prs",
          "--author",
          "@me",
          "--updated",
          `>=${day(since)}`,
          "--limit",
          "100",
          "--json",
          "repository",
        ]),
      [],
    );
    const login = this.#login
      ? Promise.resolve(this.#login)
      : attempt("", () => this.#gh(["api", "user", "--jq", ".login"]), "").then((read) => {
          this.#login = read.trim() || undefined;
          return this.#login;
        });
    const releaseReads = followed
      ? this.#releases(attempt)
      : Promise.resolve([[], [], []] as [GhReleasePull[], GhRelease[], GhRun[]]);
    const pullRead = attempt(
      repo,
      () =>
        this.#json<GhPull[]>([
          "pr",
          "list",
          "--repo",
          repo,
          "--state",
          "all",
          "--search",
          `updated:>=${day(since)}`,
          "--limit",
          String(MAX_PULLS),
          "--json",
          PULL_FIELDS,
        ]),
      [],
    );
    const [projectRepos, found, me, [releasePulls, tags, runs], pulls] = await Promise.all([
      (this.#deps.projectRepos ?? (() => originRepos(this.#deps.db)))().catch(() => []),
      searched,
      login,
      releaseReads,
      pullRead,
    ]);
    failed.delete("");
    const repos = [
      ...new Set([
        RELEASE_REPO,
        repo,
        ...projectRepos,
        ...found.map((pull) => pull.repository.nameWithOwner),
      ]),
    ].slice(0, MAX_REPOS);
    const releases = matchReleases(releasePulls, tags, runs, version, this.#installs());
    const shown = pulls
      .map((pull) => pullOf(repo, pull, RELEASE_REPO, releases))
      .filter((pull): pull is MyPull => pull !== undefined)
      .sort((a, b) => (b.mergedAt ?? b.createdAt).localeCompare(a.mergedAt ?? a.createdAt));
    const view: GithubPrsView = {
      at: now.toISOString(),
      since: since.toISOString(),
      version,
      releaseRepo: RELEASE_REPO,
      repo,
      ...(me ? { login: me } : {}),
      repos,
      pulls: shown,
      releases,
      ...(noGh ? { noGh: true as const } : {}),
      ...(failed.size > 0 ? { failed: [...failed] } : {}),
    };
    this.#cached.set(repo.toLowerCase(), view);
    return view;
  }

  /** Vidar's release pull requests, its releases and the release workflow's runs. */
  #releases(
    attempt: <T>(repo: string, read: () => Promise<T>, fallback: T) => Promise<T>,
  ): Promise<[GhReleasePull[], GhRelease[], GhRun[]]> {
    return Promise.all([
      attempt(
        RELEASE_REPO,
        () =>
          this.#json<GhReleasePull[]>([
            "pr",
            "list",
            "--repo",
            RELEASE_REPO,
            "--head",
            RELEASE_BRANCH,
            "--state",
            "all",
            "--limit",
            "15",
            "--json",
            "number,title,url,state,mergedAt,mergeCommit",
          ]),
        [],
      ),
      attempt(
        RELEASE_REPO,
        () =>
          this.#json<GhRelease[]>([
            "release",
            "list",
            "--repo",
            RELEASE_REPO,
            "--limit",
            "15",
            "--json",
            "tagName,publishedAt,isDraft",
          ]),
        [],
      ),
      attempt(
        RELEASE_REPO,
        () =>
          this.#json<GhRun[]>([
            "run",
            "list",
            "--repo",
            RELEASE_REPO,
            "--workflow",
            "release.yml",
            "--limit",
            "40",
            "--json",
            "headSha,status,conclusion,url,updatedAt",
          ]),
        [],
      ),
    ]);
  }
}
