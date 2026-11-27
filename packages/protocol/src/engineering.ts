/**
 * The firmware engineer's repository (ADR 0022, phase 5): a working copy of its own (a git worktree of a
 * local repository, or a clone of a GitHub repository in the bot's folder) on a `bot/<handle>` branch, and a
 * watcher of the repository on GitHub. A failing CI run on the main branch opens an incident for the
 * engineer. A pull request from a `bot/` branch that is merged or closed wakes it. With `issues` on, an
 * incident that lasts or keeps coming back gets a GitHub issue, closed again when it is resolved.
 */
import { z } from "zod";

export const EngineeringSettings = z.object({
  /** Watch the repository at all; off until the owner turns it on. */
  enabled: z.boolean(),
  /** The repository on GitHub, `owner/name`; found from the working copy's remote when linked. */
  repository: z.string().max(200),
  /** The engineer's working copy on this computer. */
  workingCopy: z.string().max(1_000),
  /** The branch whose CI is watched; the repository's default branch when empty. */
  branch: z.string().max(200),
  pollMinutes: z.number().int().min(1).max(120),
  /**
   * Open a GitHub issue for an incident that stays open `issueAfterHours` or is seen 3 times, and close it
   * when the incident is resolved. Issues carry the incident's title, box and evidence, never a site's
   * customer or contact details; keep the repository private.
   */
  issues: z.boolean(),
  issueAfterHours: z.number().min(0.25).max(168),
  /** Hand Jira cards that come onto the board to the engineer bot. */
  jiraToEngineer: z.boolean(),
});
export type EngineeringSettings = z.infer<typeof EngineeringSettings>;

export const DEFAULT_ENGINEERING_SETTINGS: EngineeringSettings = {
  enabled: false,
  repository: "",
  workingCopy: "",
  branch: "",
  pollMinutes: 5,
  issues: false,
  issueAfterHours: 2,
  jiraToEngineer: false,
};

export const CiRun = z.object({
  workflow: z.string(),
  status: z.string(),
  /** success, failure, cancelled, … once it finished. */
  conclusion: z.string().optional(),
  url: z.string(),
  at: z.string(),
  sha: z.string().optional(),
});
export type CiRun = z.infer<typeof CiRun>;

export const BotPullRequest = z.object({
  number: z.number().int(),
  title: z.string(),
  /** OPEN, MERGED or CLOSED. */
  state: z.string(),
  branch: z.string(),
  url: z.string(),
});
export type BotPullRequest = z.infer<typeof BotPullRequest>;

export const EngineeringView = z.object({
  settings: EngineeringSettings,
  /** The branch whose CI is watched, once known. */
  branch: z.string().optional(),
  lastPollAt: z.iso.datetime().optional(),
  /** Why the last look at GitHub failed. */
  error: z.string().optional(),
  /** The latest run of each workflow on the watched branch. */
  ci: z.array(CiRun),
  /** Pull requests from `bot/` branches, newest first. */
  pullRequests: z.array(BotPullRequest),
});
export type EngineeringView = z.infer<typeof EngineeringView>;
