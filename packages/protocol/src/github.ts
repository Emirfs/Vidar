/**
 * Vidar's own GitHub identity (ADR 0034). The owner makes a GitHub App (in one click through GitHub's
 * manifest flow, or by pasting an app's ID and private key) and installs it on the repositories it may
 * work on; bots then review, triage and contribute as `<slug>[bot]`, not in the owner's name. The private
 * key stays in the OS credential store, never in a frame. Agents reach GitHub through the `github` tool
 * group; a bot only the repositories in its `github.repositories`.
 */
import { z } from "zod";
import { request } from "./request.ts";

/** A repository as GitHub names it, `owner/name`. */
export const GithubRepoName = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{1,39}\/[\w.-]{1,100}$/, "owner/name, e.g. octo-org/website");

/** A GitHub login, e.g. a user allowed to wake bots with a mention. */
export const GithubLogin = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, "A GitHub login");

/**
 * What wakes a bot on GitHub · mention: a comment or review that names the app (`@<slug>`), from the
 * repository's people or an allowed login · pull_request: a pull request opened or marked ready for review
 * · issue: an issue opened.
 */
export const GithubWake = z.enum(["mention", "pull_request", "issue"]);
export type GithubWake = z.infer<typeof GithubWake>;

/**
 * ask: what others will see (comments, reviews, labels, issues, pushes, pull requests) waits for the
 * owner · own: it goes on its own inside the bot's repositories. Approving a pull request always asks.
 */
export const GithubPost = z.enum(["ask", "own"]);
export type GithubPost = z.infer<typeof GithubPost>;

/** A bot's GitHub work: where, what wakes it, and whether it asks before posting. */
export const BotGithub = z.object({
  repositories: z.array(GithubRepoName).max(100),
  wakes: z.array(GithubWake),
  post: GithubPost,
});
export type BotGithub = z.infer<typeof BotGithub>;

/** The app as GitHub made it; never its key. */
export const GithubAppInfo = z.object({
  id: z.number().int().positive(),
  slug: z.string(),
  name: z.string(),
  /** The account it belongs to. */
  owner: z.string(),
  htmlUrl: z.string(),
  /** The app's bot user, the author of its commits. */
  botLogin: z.string(),
  botUserId: z.number().int().positive().optional(),
});
export type GithubAppInfo = z.infer<typeof GithubAppInfo>;

/** One place the app is installed: an account and the repositories it may reach there. */
export const GithubInstallation = z.object({
  id: z.number().int().positive(),
  account: z.string(),
  /** all: every repository of the account, now and later · selected: those listed. */
  selection: z.enum(["all", "selected"]),
  repositories: z.array(z.string()),
});
export type GithubInstallation = z.infer<typeof GithubInstallation>;

export const GithubSettings = z.object({
  /** How often bots' repositories are looked at for what wakes them. */
  pollMinutes: z.number().int().min(1).max(60),
  /** Logins whose mentions wake bots besides the repository's owner, members and collaborators. */
  allowedUsers: z.array(GithubLogin).max(100),
});
export type GithubSettings = z.infer<typeof GithubSettings>;

export const DEFAULT_GITHUB_SETTINGS: GithubSettings = { pollMinutes: 3, allowedUsers: [] };

/** The owner's GitHub App and where it is installed; the owner's only (others get it empty). */
export const GithubView = z.object({
  app: GithubAppInfo.optional(),
  installations: z.array(GithubInstallation),
  settings: GithubSettings,
  /** When the repositories were last looked at, and what went wrong then. */
  lastPollAt: z.iso.datetime().optional(),
  error: z.string().optional(),
});
export type GithubView = z.infer<typeof GithubView>;

/** The fields of each GitHub request (the `type` and `id` are added in `index.ts`). All are owner-only. */
export const GITHUB_REQUESTS = {
  /**
   * Makes the app through GitHub's manifest flow in the browser; the ack's `createdId` is the login id,
   * and it goes on as `login_event`s and `login_done` like `account_login`. `organization` makes it under
   * that organisation instead of the owner's account.
   */
  github_app_create: {
    name: z.string().trim().min(1).max(34),
    organization: GithubLogin.optional(),
  },
  /** Uses an app made by hand: its ID and private key (PEM). The key goes to the credential store. */
  github_app_set: {
    appId: z.number().int().positive(),
    privateKey: z.string().trim().min(100).max(10_000),
  },
  /** Forgets the app and deletes its key; the app itself stays on GitHub until the owner deletes it there. */
  github_app_remove: {},
  /** Reads the installations again and looks at the bots' repositories now. */
  github_refresh: {},
  github_settings_set: {
    pollMinutes: GithubSettings.shape.pollMinutes.optional(),
    allowedUsers: GithubSettings.shape.allowedUsers.optional(),
  },
} as const;

/**
 * Where one of the owner's pull requests is on its way to the installed app (the pull request timeline) ·
 * needs_you: open with a failing check, a run held for approval, changes requested or a conflict, or in a
 * release whose installer failed · open · merged: on `main`, not in a release yet · released: in a release
 * this computer does not run yet · installed: the running service is that release or newer · done: merged
 * in a repository Vidar follows no releases of.
 */
export const PrStage = z.enum(["needs_you", "open", "merged", "released", "installed", "done"]);
export type PrStage = z.infer<typeof PrStage>;

/** Why a pull request needs the owner. */
export const PrNeed = z.enum(["failing", "approval", "changes", "conflict", "installer"]);
export type PrNeed = z.infer<typeof PrNeed>;

/** One check on a pull request's latest commit · waiting: a run held until someone approves it. */
export const PrCheck = z.object({
  name: z.string(),
  state: z.enum(["pending", "waiting", "passed", "failed", "skipped"]),
  url: z.string().optional(),
  completedAt: z.iso.datetime().optional(),
});
export type PrCheck = z.infer<typeof PrCheck>;

/** A release of Vidar's repository and how far it got: tagged, its installer built, installed here. */
export const PrRelease = z.object({
  version: z.string(),
  /** The release pull request ("chore: release X.Y.Z"). */
  number: z.number().int().positive(),
  url: z.string(),
  /** When the release pull request was merged, which tags the release; absent while it is open. */
  mergedAt: z.iso.datetime().optional(),
  /** The tag's release on GitHub, once release-please made it. */
  tag: z.string().optional(),
  publishedAt: z.iso.datetime().optional(),
  /** The release workflow's run for the merge: tagging and building the installer. */
  installer: z.enum(["pending", "waiting", "passed", "failed"]).optional(),
  installerUrl: z.string().optional(),
  builtAt: z.iso.datetime().optional(),
  /** The running service is this version or newer; `installedAt` when it first ran it, if seen. */
  installed: z.boolean(),
  installedAt: z.iso.datetime().optional(),
});
export type PrRelease = z.infer<typeof PrRelease>;

export const MyPull = z.object({
  repo: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  draft: z.boolean(),
  createdAt: z.iso.datetime(),
  mergedAt: z.iso.datetime().optional(),
  stage: PrStage,
  needs: z.array(PrNeed),
  checks: z.array(PrCheck),
  /** The release it went into, or the open release pull request that will carry it (`PrRelease.version`). */
  release: z.string().optional(),
});
export type MyPull = z.infer<typeof MyPull>;

/** The owner's pull requests of the last 14 days through their own `gh`, read only (`github_prs`). */
export const GithubPrsView = z.object({
  /** When GitHub was read. */
  at: z.iso.datetime(),
  /** The start of the window. */
  since: z.iso.datetime(),
  /** The running service's version: a release up to it is installed. */
  version: z.string(),
  /** Vidar's repository, whose releases are followed. */
  releaseRepo: z.string(),
  repos: z.array(z.string()),
  pulls: z.array(MyPull),
  /** Vidar's releases, newest first: an open release pull request, then merged ones. */
  releases: z.array(PrRelease),
  /** gh is missing, or these repositories could not be read (no login, no access, rate limit). */
  noGh: z.literal(true).optional(),
  failed: z.array(z.string()).optional(),
});
export type GithubPrsView = z.infer<typeof GithubPrsView>;

/**
 * The owner's pull request timeline (`githubPrs` in the ack). Read from a copy at most two minutes old;
 * `refresh` reads GitHub again now.
 */
export const GithubPrs = request("github_prs", { refresh: z.literal(true).optional() });
