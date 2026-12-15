/**
 * The GitHub page's board (`PrBoard.tsx`) without its looks: where each pull request is on the stage track
 * (open, CI, merged, release, installed; a repository whose releases Vidar does not follow stops at merged),
 * which of the three groups it is in, whose it is, and what waits for the owner.
 */
import type { BotView, GithubPrsView, MyPull, PrRelease } from "@vidar/protocol";

/**
 * What stands at the stage a pull request is in · draft: still a draft · checks: CI runs · approval: a run
 * waits for someone to let it start · failing: a check failed · conflict: it does not merge cleanly ·
 * changes: a reviewer asked for changes · review: the branch wants a review first · ready: nothing left but
 * merging · release: on `main`, waits for the next release · building: its release's installer is being
 * built · installer: that build failed · update: the release is out, Vidar here is older · done: through
 * every stage.
 */
export type Step =
  | "draft"
  | "checks"
  | "approval"
  | "failing"
  | "conflict"
  | "changes"
  | "review"
  | "ready"
  | "release"
  | "building"
  | "installer"
  | "update"
  | "done";

/** How the stage it is in goes: running, waiting for the owner, failed, waiting on something else, a draft. */
export type StepTone = "run" | "you" | "fail" | "idle" | "draft";

/** The stage each step stands at: 0 open, 1 CI, 2 merged, 3 release, 4 installed. */
export const STEP_AT: Record<Exclude<Step, "done">, number> = {
  draft: 0,
  checks: 1,
  approval: 1,
  failing: 1,
  conflict: 2,
  changes: 2,
  review: 2,
  ready: 2,
  release: 3,
  building: 3,
  installer: 3,
  update: 4,
};

export const STEP_TONE: Record<Exclude<Step, "done">, StepTone> = {
  draft: "draft",
  checks: "run",
  approval: "you",
  failing: "fail",
  conflict: "fail",
  changes: "idle",
  review: "idle",
  ready: "you",
  release: "idle",
  building: "run",
  installer: "fail",
  update: "you",
};

export type Group = "open" | "road" | "done";

/** Where a pull request is on its way. `release` is the one it is in or that will carry it. */
export function stepOf(pull: MyPull, release: PrRelease | undefined): Step {
  switch (pull.stage) {
    case "installed":
    case "done":
      return "done";
    case "merged":
      return "release";
    case "released":
      return release?.installer === "passed" ? "update" : "building";
  }
  if (pull.needs.includes("installer")) return "installer";
  if (pull.draft) return "draft";
  const states = new Set(pull.checks.map((check) => check.state));
  if (states.has("failed")) return "failing";
  if (states.has("waiting")) return "approval";
  if (states.has("pending")) return "checks";
  if (pull.needs.includes("conflict")) return "conflict";
  if (pull.review === "changes") return "changes";
  if (pull.review === "required") return "review";
  return "ready";
}

export const groupOf = (pull: MyPull, step: Step): Group =>
  pull.mergedAt === undefined ? "open" : step === "done" ? "done" : "road";

/** The release a pull request is in, or the open release pull request that will carry it. */
export function releaseOf(view: GithubPrsView, pull: MyPull): PrRelease | undefined {
  return pull.release === undefined ? undefined : view.releases.find((r) => r.version === pull.release);
}

/** A release pull request of Vidar's repository: its own row, the owner's to merge. */
export const isReleasePull = (view: GithubPrsView, pull: MyPull): boolean =>
  pull.repo === view.releaseRepo && view.releases.some((release) => release.number === pull.number);

/**
 * The bot working a pull request's branch: GitHub work goes on `vidar/<handle>/<topic>` (`github_checkout`),
 * an engineer's own working copy on `bot/<handle>`.
 */
export function botOf(pull: MyPull, bots: readonly BotView[]): BotView | undefined {
  const [first, handle] = pull.branch.split("/");
  if (first !== "vidar" && first !== "bot") return undefined;
  return bots.find((bot) => bot.handle === handle);
}

/**
 * The owner's own: opened by them (`gh`'s login) or by Vidar's app, worked by one of their bots, or a
 * release of Vidar.
 */
export function isMine(
  view: GithubPrsView,
  pull: MyPull,
  bots: readonly BotView[],
  appLogin: string | undefined,
): boolean {
  return (
    (view.login !== undefined && pull.author === view.login) ||
    (appLogin !== undefined && pull.author === appLogin) ||
    botOf(pull, bots) !== undefined ||
    isReleasePull(view, pull)
  );
}

/** When it last moved: installed, merged or opened. */
export function lastMove(pull: MyPull, release: PrRelease | undefined, step: Step): string {
  if (step === "done" && pull.stage === "installed")
    return release?.installedAt ?? release?.publishedAt ?? pull.mergedAt ?? pull.createdAt;
  return pull.mergedAt ?? pull.createdAt;
}

/** What waits for the owner: pull requests to merge or whose run to let start, and one release to install. */
export function waitingPulls(view: GithubPrsView | undefined): number {
  if (!view) return 0;
  let count = 0;
  let update = false;
  for (const pull of view.pulls) {
    const step = stepOf(pull, releaseOf(view, pull));
    if (step === "ready" || step === "approval") count++;
    else if (step === "update") update = true;
  }
  return count + (update ? 1 : 0);
}

/**
 * How long CI took, or has been running: from the first check's start to the last one's end (to `now` while
 * one runs). Undefined before any check started.
 */
export function ciSpan(pull: MyPull, now: number): number | undefined {
  const starts = pull.checks.flatMap((check) => (check.startedAt ? [Date.parse(check.startedAt)] : []));
  if (starts.length === 0) return undefined;
  const running = pull.checks.some((check) => check.state === "pending" || check.state === "waiting");
  const ends = pull.checks.flatMap((check) => (check.completedAt ? [Date.parse(check.completedAt)] : []));
  const end = running || ends.length === 0 ? now : Math.max(...ends);
  return Math.max(0, end - Math.min(...starts));
}
