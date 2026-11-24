import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitAction, GitOverview, GitQuery, GitReply } from "@cockpit/protocol";
import { GitOperations, readGit } from "./git.ts";

let root: string;
let repo: string;
const operations = new GitOperations();
const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };

const git = (...args: string[]) => {
  // The environment is passed on purpose: it carries the empty global config set below.
  const result = Bun.spawnSync(["git", "-C", repo, ...args], { env: process.env });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
};
const commitFile = (name: string, text: string, message: string) => {
  writeFileSync(join(repo, name), text);
  git("add", name);
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};
const ask = <Kind extends GitReply["kind"]>(query: GitQuery, kind: Kind) =>
  readGit(repo, query).then((reply) => {
    if (reply.kind !== kind) throw new Error(`expected ${kind}, got ${reply.kind}`);
    return reply as Extract<GitReply, { kind: Kind }>;
  });
const overview = (): Promise<GitOverview> => ask({ kind: "overview" }, "overview");
let ops = 0;
const run = (action: GitAction) => operations.run(repo, `op-${++ops}`, action);

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "cockpit-git-"));
  // The machine's global config (hooks, aliases, signing) must not reach these repositories.
  const empty = join(root, "empty.gitconfig");
  writeFileSync(empty, "");
  process.env.GIT_CONFIG_GLOBAL = empty;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  repo = join(root, "repo");
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo]);
  git("config", "user.name", "Ada");
  git("config", "user.email", "ada@example.invalid");
  git("config", "commit.gpgsign", "false");
  commitFile("app.txt", "one\ntwo\nthree\n", "Start");
});

afterAll(() => {
  if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = saved.global;
  if (saved.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  else process.env.GIT_CONFIG_NOSYSTEM = saved.system;
  rmSync(root, { recursive: true, force: true });
});

test("the graph lists every branch's commits, children before parents, with full parent ids", async () => {
  const start = git("rev-parse", "HEAD");
  git("switch", "-q", "-c", "side");
  const side = commitFile("side.txt", "side\n", "Side work");
  git("switch", "-q", "main");
  const shout = commitFile("app.txt", "one\nTWO\nthree\n", "Shout two");
  git("merge", "-q", "--no-ff", "-m", "Merge side", "side");
  const merge = git("rev-parse", "HEAD");
  // An unmerged branch still shows: the graph is every ref, not only HEAD.
  git("switch", "-q", "-c", "lonely", start);
  const lonely = commitFile("lonely.txt", "x\n", "Lonely");
  git("switch", "-q", "main");

  const page = await ask({ kind: "log", skip: 0 }, "log");
  expect(page.more).toBe(false);
  const ids = page.commits.map((row) => row.id);
  expect(new Set(ids)).toEqual(new Set([start, side, shout, merge, lonely]));
  for (const row of page.commits)
    for (const parent of row.parents) expect(ids.indexOf(parent)).toBeGreaterThan(ids.indexOf(row.id));
  const mergeRow = page.commits.find((row) => row.id === merge);
  expect(mergeRow).toMatchObject({ subject: "Merge side", author: "Ada", parents: [shout, side] });

  // Paging: skipping what was loaded gives the rest and nothing twice.
  const rest = await ask({ kind: "log", skip: 2 }, "log");
  expect(rest.commits.map((row) => row.id)).toEqual(ids.slice(2));

  // A file's history follows that file only.
  const history = await ask({ kind: "log", skip: 0, path: "side.txt" }, "log");
  expect(history.commits.map((row) => row.subject)).toEqual(["Side work"]);

  const view = await overview();
  expect(view.head).toEqual({ branch: "main", commit: merge });
  expect(view.branches.map((branch) => [branch.name, branch.current])).toEqual([
    ["lonely", false],
    ["main", true],
    ["side", false],
  ]);
  git("branch", "-q", "-D", "lonely");
});

test("a commit lists its files against the first parent; its diff numbers the lines", async () => {
  const detail = await ask({ kind: "commit", commit: git("rev-parse", "HEAD^1") }, "commit");
  expect(detail.message).toBe("Shout two");
  expect(detail.files).toEqual([{ status: "M", path: "app.txt", additions: 1, deletions: 1 }]);
  const merge = await ask({ kind: "commit", commit: git("rev-parse", "HEAD") }, "commit");
  expect(merge.files.map((file) => file.path)).toEqual(["side.txt"]);

  const diff = await ask({ kind: "diff", path: "app.txt", commit: detail.id }, "diff");
  expect(diff.files).toHaveLength(1);
  const lines = diff.files[0]?.hunks[0]?.lines.filter((line) => line.kind !== " ");
  expect(lines).toEqual([
    { kind: "-", text: "two", old: 2 },
    { kind: "+", text: "TWO", new: 2 },
  ]);

  // An untracked file is shown as entirely new.
  writeFileSync(join(repo, "new.txt"), "a\nb\n");
  const fresh = await ask({ kind: "diff", path: "new.txt", side: "worktree" }, "diff");
  expect(fresh.files[0]?.hunks[0]?.lines).toEqual([
    { kind: "+", text: "a", new: 1 },
    { kind: "+", text: "b", new: 2 },
  ]);
  await run({ action: "discard", paths: ["new.txt"] });
  expect((await overview()).changes).toEqual([]);
});

test("branches are created from any commit, checked out, renamed and deleted", async () => {
  const base = git("rev-parse", "HEAD~1");
  await run({ action: "branch_create", name: "topic", from: base, checkout: false });
  expect(git("rev-parse", "topic")).toBe(base);
  await run({ action: "checkout", branch: "topic" });
  expect((await overview()).head.branch).toBe("topic");
  const topic = commitFile("topic.txt", "t\n", "Topic work");
  await run({ action: "branch_rename", from: "topic", to: "topic-2" });
  await run({ action: "checkout", branch: "main" });
  // Unmerged: a plain delete is refused with Git's own reason, a forced one goes through.
  await expect(run({ action: "branch_delete", name: "topic-2", force: false })).rejects.toThrow(
    "not fully merged",
  );
  await run({ action: "branch_delete", name: "topic-2", force: true });
  expect((await overview()).branches.map((branch) => branch.name)).toEqual(["main", "side"]);
  // A detached checkout and back.
  await run({ action: "checkout_commit", commit: topic });
  expect((await overview()).head).toEqual({ commit: topic });
  await run({ action: "checkout", branch: "main" });
  // Option-like names never reach Git as options.
  await expect(run({ action: "checkout", branch: "--orphan" })).rejects.toThrow();
});

test("merge, a conflict waiting for Abort, cherry-pick and revert", async () => {
  git("switch", "-q", "-c", "feature");
  const feature = commitFile("feature.txt", "f\n", "Feature");
  git("switch", "-q", "main");
  await run({ action: "merge", from: "feature", noFastForward: true });
  expect(git("log", "-1", "--format=%P").split(" ")).toHaveLength(2);
  expect(git("log", "-1", "--format=%P").split(" ")[1]).toBe(feature);

  // A conflicting merge stops; the overview says so until it is aborted.
  git("switch", "-q", "-c", "clash");
  commitFile("app.txt", "clash\n", "Clash");
  git("switch", "-q", "main");
  commitFile("app.txt", "mine\n", "Mine");
  await expect(run({ action: "merge", from: "clash", noFastForward: false })).rejects.toThrow("CONFLICT");
  const stopped = await overview();
  expect(stopped.sequence).toBe("merge");
  expect(stopped.changes).toContainEqual({ path: "app.txt", index: "U", worktree: "U" });
  await run({ action: "sequence", step: "abort" });
  expect((await overview()).sequence).toBeUndefined();
  expect(readFileSync(join(repo, "app.txt"), "utf8")).toBe("mine\n");

  git("switch", "-q", "clash");
  const pick = commitFile("picked.txt", "p\n", "Pick me");
  git("switch", "-q", "main");
  await run({ action: "cherry_pick", commit: pick });
  expect(git("log", "-1", "--format=%s")).toBe("Pick me");
  await run({ action: "revert", commit: git("rev-parse", "HEAD") });
  expect(git("log", "-1", "--format=%s")).toBe('Revert "Pick me"');
});

test("stash save with untracked files, then pop; tags; reset", async () => {
  writeFileSync(join(repo, "app.txt"), "edited\n");
  writeFileSync(join(repo, "loose.txt"), "loose\n");
  await run({ action: "stash_save", message: "Half done", includeUntracked: true });
  let view = await overview();
  expect(view.changes).toEqual([]);
  expect(view.stashes).toEqual([
    { index: 0, commit: git("rev-parse", "stash@{0}"), message: "On main: Half done" },
  ]);
  await run({ action: "stash_pop", index: 0 });
  view = await overview();
  expect(view.stashes).toEqual([]);
  expect(view.changes.map((change) => [change.path, change.index, change.worktree])).toEqual([
    ["app.txt", " ", "M"],
    ["loose.txt", "?", "?"],
  ]);
  await run({ action: "discard", paths: ["app.txt", "loose.txt"] });
  expect((await overview()).changes).toEqual([]);

  const head = git("rev-parse", "HEAD");
  await run({ action: "tag_create", name: "v1.0", commit: head, message: "First release" });
  await run({ action: "tag_create", name: "light", commit: git("rev-parse", "HEAD~1") });
  // An annotated tag is reported at the commit it points to, not at the tag object.
  expect((await overview()).tags).toEqual([
    { name: "light", commit: git("rev-parse", "HEAD~1") },
    { name: "v1.0", commit: head },
  ]);
  await run({ action: "tag_delete", name: "light" });
  expect((await overview()).tags.map((tag) => tag.name)).toEqual(["v1.0"]);

  // Three back is before the merge of `feature`: a soft reset leaves its changes staged.
  const before = git("rev-parse", "HEAD~3");
  await run({ action: "reset", commit: before, mode: "soft" });
  expect(git("rev-parse", "HEAD")).toBe(before);
  expect((await overview()).changes.length).toBeGreaterThan(0);
  await run({ action: "reset", commit: head, mode: "hard" });
  expect(git("rev-parse", "HEAD")).toBe(head);
  expect((await overview()).changes).toEqual([]);
});

test("push sets the upstream; ahead and behind follow it; a running fetch can be cancelled", async () => {
  const remote = join(root, "remote.git");
  Bun.spawnSync(["git", "init", "-q", "--bare", remote]);
  git("remote", "add", "origin", remote);
  await run({ action: "push", remote: "origin", branch: "main", setUpstream: true, forceWithLease: false });
  commitFile("later.txt", "later\n", "Later");
  let main = (await overview()).branches.find((branch) => branch.name === "main");
  expect(main).toMatchObject({ upstream: "origin/main", ahead: 1, behind: 0 });
  expect((await overview()).remotes).toEqual([
    { name: "origin", branches: [{ name: "origin/main", commit: git("rev-parse", "HEAD~1") }] },
  ]);
  await run({ action: "push", remote: "origin", branch: "main", setUpstream: false, forceWithLease: false });
  main = (await overview()).branches.find((branch) => branch.name === "main");
  expect(main).toMatchObject({ ahead: 0, behind: 0 });

  // A remote whose upload-pack never answers: the fetch waits until it is cancelled.
  git("remote", "add", "slow", remote);
  git("config", "remote.slow.uploadpack", "sleep 600; git-upload-pack");
  const fetching = operations.run(repo, "slow-fetch", { action: "fetch", remote: "slow" });
  // `run` has started Git by the time it returns: cancelling now stops a live process tree.
  const started = Date.now();
  operations.cancel("slow-fetch");
  await expect(fetching).rejects.toThrow("Cancelled.");
  expect(Date.now() - started).toBeLessThan(10_000);
});
