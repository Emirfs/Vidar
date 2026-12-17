/**
 * The service's half of an update (ADR 0044). Until the service ships inside the installer, it runs from a
 * git checkout of Vidar's repository; to follow the app to a release it fast-forwards that checkout to the
 * release's tag, installs the packages the release locks, and restarts on the new code.
 *
 * It only moves a checkout that is on `main`, and only forward: work that is not in the release is never
 * thrown away. Uncommitted changes under `apps/` and `packages/` (a bot that fixed Vidar's code in place, or
 * the owner's own) go to a stash named for the release (`SET_ASIDE`) instead of blocking the update; Health
 * shows each such stash until it is popped or dropped (`setAsideStashes`). The root `bun.lock` is generated,
 * and the release's lock is what gets installed, so local rewrites of it (an earlier `bun install` updating
 * the workspace versions release-please bumped) are discarded.
 */

import { spawn } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { join, resolve } from "node:path";

/** The checkout the running service was started from (`apps/service/src` is three folders down). */
export const SERVICE_CHECKOUT = resolve(import.meta.dir, "../../..");

export type CheckoutUpdate =
  /** The running service already is this release (or newer): nothing to do. */
  | "current"
  /** The checkout now holds the release; restart to run it. */
  | "restart";

export interface CheckoutUpdateOptions {
  /** The repository folder; the service's own checkout by default. */
  checkout?: string;
  /** The version the running service reports (`apps/service/package.json` when it started). */
  running: string;
  /** Installs the packages the release locks; `bun install --frozen-lockfile` by default. */
  install?: (checkout: string) => Promise<void>;
}

export class SelfUpdateError extends Error {}

/** What the stash an update makes of uncommitted work is called; Health finds them by it. */
export const SET_ASIDE = "Set aside by the Vidar update";

/** A stash an update made: its name for `git stash pop`, the release it made way for, and when. */
export interface SetAside {
  stash: string;
  message: string;
  at: string;
}

/** `a` compared with `b` as `x.y.z` versions: negative, zero or positive. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function git(checkout: string, ...args: string[]): Promise<{ ok: boolean; code: number; out: string }> {
  const child = Bun.spawn(["git", "-C", checkout, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { ok: code === 0, code, out: (code === 0 ? out : err || out).trim() };
}

/**
 * Whether `ancestor` is in `of`'s history. `merge-base --is-ancestor` answers no with exit code 1; any other
 * failure is git's error, said as it is, never read as "no".
 */
async function isAncestor(checkout: string, ancestor: string, of: string): Promise<boolean> {
  const result = await git(checkout, "merge-base", "--is-ancestor", ancestor, of);
  if (result.ok) return true;
  if (result.code === 1) return false;
  throw new SelfUpdateError(
    `Comparing ${ancestor} with ${of}: ${result.out || `git exited with ${result.code}`}`,
  );
}

async function must(checkout: string, what: string, ...args: string[]): Promise<string> {
  const result = await git(checkout, ...args);
  if (!result.ok) throw new SelfUpdateError(`${what}: ${result.out || "git failed"}`);
  return result.out;
}

/** Puts uncommitted work under `apps/` and `packages/`, untracked files included, into a stash for `tag`. */
async function setAside(checkout: string, tag: string): Promise<void> {
  const dirty = await must(
    checkout,
    "Reading the changes",
    "status",
    "--porcelain",
    "--",
    "apps",
    "packages",
  );
  if (!dirty) return;
  // `stash push` refuses a pathspec that matches nothing, so only the folders the checkout has.
  const folders = ["apps", "packages"].filter((folder) => existsSync(join(checkout, folder)));
  await must(
    checkout,
    "Setting the uncommitted changes aside",
    "stash",
    "push",
    "--include-untracked",
    "--quiet",
    "--message",
    `${SET_ASIDE} to ${tag}`,
    "--",
    ...folders,
  );
}

/** The stashes updates made in `checkout`, newest first; none when git cannot say. */
export async function setAsideStashes(checkout: string): Promise<SetAside[]> {
  const listed = await git(checkout, "stash", "list", "--format=%gd%x00%gs%x00%cI");
  if (!listed.ok) return [];
  return listed.out.split("\n").flatMap((line) => {
    const [stash, subject, at] = line.split("\0");
    if (!stash || !at || !subject?.includes(SET_ASIDE)) return [];
    return [{ stash, message: subject.slice(subject.indexOf(SET_ASIDE)), at: new Date(at).toISOString() }];
  });
}

/** The generated lockfile at the checkout's root; local changes to it never block an update. */
const LOCKFILE = "bun.lock";

/** Puts the committed `bun.lock` back when the checkout's copy differs from it. */
async function restoreLockfile(checkout: string): Promise<void> {
  const status = await must(checkout, `Reading ${LOCKFILE}`, "status", "--porcelain", "--", LOCKFILE);
  if (status && !status.startsWith("??"))
    await must(checkout, `Discarding ${LOCKFILE}'s local changes`, "checkout", "HEAD", "--", LOCKFILE);
}

function paths(out: string): string[] {
  return out.split("\0").filter(Boolean);
}

/**
 * Refuses, naming the files, when uncommitted changes (or untracked files) outside `apps/` and `packages/`
 * touch files the release changes, which `merge --ff-only` would refuse in its own words.
 */
async function refuseOverwrites(checkout: string, tag: string): Promise<void> {
  const changed = new Set(
    paths(await must(checkout, `Comparing with ${tag}`, "diff", "--name-only", "-z", "HEAD", tag)),
  );
  const local = [
    ...paths(await must(checkout, "Reading the changes", "diff", "--name-only", "-z", "HEAD")),
    ...paths(await must(checkout, "Reading the changes", "ls-files", "--others", "--exclude-standard", "-z")),
  ];
  const blocked = local.filter((path) => changed.has(path));
  if (blocked.length > 0)
    throw new SelfUpdateError(
      `The service's checkout has uncommitted changes to ${blocked.join(", ")}, which ${tag} also changes; commit, move or discard them first.`,
    );
}

async function bunInstall(checkout: string): Promise<void> {
  const child = Bun.spawn([process.execPath, "install", "--frozen-lockfile"], {
    cwd: checkout,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new SelfUpdateError(`Installing the release's packages failed: ${err.trim()}`);
}

/** Brings the checkout to tag `v<version>`; says whether the service must restart to run it. */
export async function updateCheckout(
  version: string,
  options: CheckoutUpdateOptions,
): Promise<CheckoutUpdate> {
  const checkout = options.checkout ?? SERVICE_CHECKOUT;
  if (compareVersions(version, options.running) <= 0) return "current";
  const tag = `v${version}`;

  const inside = await git(checkout, "rev-parse", "--is-inside-work-tree");
  if (!inside.ok || inside.out !== "true")
    throw new SelfUpdateError(`The service does not run from a git checkout (${checkout}).`);
  const branch = await must(checkout, "Reading the branch", "rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== "main")
    throw new SelfUpdateError(`The service's checkout is on '${branch}', not main; switch it to main first.`);

  await must(checkout, `Fetching ${tag}`, "fetch", "--quiet", "origin", `+refs/tags/${tag}:refs/tags/${tag}`);
  // The checkout may already hold the release (the owner pulled main since); then only a restart is due.
  const holds = await isAncestor(checkout, tag, "HEAD");
  if (!holds && !(await isAncestor(checkout, "HEAD", tag))) {
    const head = await must(checkout, "Reading HEAD", "log", "-1", "--format=%h %s");
    throw new SelfUpdateError(
      `The service's main (${head}) has commits that ${tag} does not; it cannot move forward.`,
    );
  }
  await setAside(checkout, tag);
  await restoreLockfile(checkout);
  if (!holds) {
    await refuseOverwrites(checkout, tag);
    await must(checkout, `Moving to ${tag}`, "merge", "--ff-only", "--quiet", tag);
  }
  await (options.install ?? bunInstall)(checkout);
  // Installing may rewrite the lock; left dirty, it would block the next update's merge.
  await restoreLockfile(checkout);
  return "restart";
}

/**
 * Starts a new service from the same entry with the same settings, which waits for this process to end
 * before it opens the port (`waitForPredecessor`), and writes to `service.log` in the data folder as the
 * sign-in launcher does. The caller then stops this service and exits.
 *
 * The sign-in launcher starts the service under `cmd … >> service.log`, and cmd opens that file without
 * letting anyone else write to it; the running service holds that handle, so opening the log again fails
 * (EBUSY on Windows). The successor then takes this service's own output, which is that same log.
 */
export function spawnSuccessor(entry: string, dataDir: string): void {
  const log = openLog(join(dataDir, "service.log")) ?? "inherit";
  const child = spawn(process.execPath, [entry], {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, VIDAR_RESTART_AFTER: String(process.pid) },
  });
  child.unref();
}

/** The log opened for appending, or nothing when another process holds it shut. */
function openLog(path: string): number | undefined {
  try {
    return openSync(path, "a");
  } catch {
    return undefined;
  }
}

/** A successor started by `spawnSuccessor` waits up to a minute for the service it replaces to end. */
export async function waitForPredecessor(pid: number | undefined): Promise<void> {
  if (!pid) return;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await Bun.sleep(200);
  }
}
