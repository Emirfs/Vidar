import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClientMessage } from "@cockpit/protocol";
import { changeRepository, type InspectQuery, inspectRepository } from "./repository.ts";

let repo: string;
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "Ada",
  GIT_AUTHOR_EMAIL: "ada@example.invalid",
  GIT_COMMITTER_NAME: "Ada",
  GIT_COMMITTER_EMAIL: "ada@example.invalid",
};
const git = (...args: string[]) => {
  const result = Bun.spawnSync(["git", "-C", repo, ...args], { env });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
};
const inspect = (query: Partial<InspectQuery> & Pick<InspectQuery, "view">) =>
  inspectRepository(repo, { page: 0, ...query });

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "cockpit-repo-"));
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "one\ntwo\nthree\n");
  git("add", "app.txt");
  git("commit", "-q", "-m", "Start");
  git("switch", "-q", "-c", "side");
  writeFileSync(join(repo, "side.txt"), "call a.b(x)\n");
  git("add", "side.txt");
  git("commit", "-q", "-m", "Side work");
  git("switch", "-q", "main");
  writeFileSync(join(repo, "app.txt"), "one\nTWO\nthree\n");
  git("commit", "-q", "-am", "Shout two");
  git("merge", "-q", "--no-ff", "-m", "Merge side", "side");
  // An uncommitted change for the diff view.
  writeFileSync(join(repo, "app.txt"), "one\nTWO\nthree\nfour\n");
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

test("history rows carry full ids and parents; a merge has two", async () => {
  const history = await inspect({ view: "history" });
  const merge = history.rows.find((row) => row.title === "Merge side");
  expect(merge?.commit).toBe(git("rev-parse", "HEAD"));
  expect(merge?.parents).toEqual([git("rev-parse", "HEAD^1"), git("rev-parse", "HEAD^2")]);
  expect(history.rows.find((row) => row.title === "Start")?.parents).toEqual([]);
});

test("a changed file's diff numbers its lines; a commit shows its message and patch", async () => {
  const changes = await inspect({ view: "changes" });
  expect(changes.rows).toEqual([expect.objectContaining({ title: "app.txt", path: "app.txt" })]);
  const diff = await inspect({ view: "diff", path: "app.txt" });
  expect(diff.rows.filter((row) => row.label === "+")).toEqual([
    { label: "+", title: "four", detail: "new 4" },
  ]);
  expect(diff.rows.some((row) => row.label === "@@")).toBe(true);

  const commit = await inspect({ view: "commit", commit: git("rev-parse", "HEAD~1") });
  expect(commit.rows[0]?.title).toBe(`commit ${git("rev-parse", "HEAD~1")}`);
  expect(commit.rows.filter((row) => row.label === "+" || row.label === "-")).toEqual([
    { label: "-", title: "two", detail: "old 2" },
    { label: "+", title: "TWO", detail: "new 2" },
  ]);
});

test("blame names the commit of every line at a revision", async () => {
  const head = git("rev-parse", "HEAD");
  const blame = await inspect({ view: "blame", commit: head, path: "app.txt" });
  expect(blame.rows.map((row) => [row.title, row.commit])).toEqual([
    ["one", git("rev-parse", "HEAD~2")],
    ["TWO", git("rev-parse", "HEAD^1")],
    ["three", git("rev-parse", "HEAD~2")],
  ]);
  expect(blame.rows[1]?.detail).toContain("line 2 · Ada · ");
});

test("search matches text literally at HEAD and finds nothing without failing", async () => {
  const found = await inspect({ view: "search", text: "a.b(" });
  expect(found.rows).toEqual([
    expect.objectContaining({
      label: "side.txt:1",
      title: "call a.b(x)",
      path: "side.txt",
      commit: git("rev-parse", "HEAD"),
    }),
  ]);
  // The uncommitted line is not at HEAD; an option-like pattern stays a pattern.
  expect((await inspect({ view: "search", text: "four" })).rows).toEqual([]);
  expect((await inspect({ view: "search", text: "--version" })).rows).toEqual([]);
});

test("paths that could leave the work tree or act as options never reach git", () => {
  for (const path of ["../secret", "a/../../b", "-p", "/etc/passwd", "C:/x", "a\\b"]) {
    const frame = { type: "project_inspect", id: "1", projectId: "p", view: "diff", page: 0, path };
    expect(ClientMessage.safeParse(frame).success, path).toBe(false);
  }
  expect(
    ClientMessage.safeParse({
      type: "project_inspect",
      id: "1",
      projectId: "p",
      view: "diff",
      page: 0,
      path: "src/a b.ts",
    }).success,
  ).toBe(true);
});

test("stage, unstage and commit change the index and HEAD exactly as git would", async () => {
  const fresh = mkdtempSync(join(tmpdir(), "cockpit-write-"));
  const run = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", fresh, ...args]);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  try {
    run("init", "-q", "-b", "main");
    run("config", "user.name", "Ada");
    run("config", "user.email", "ada@example.invalid");
    writeFileSync(join(fresh, "a.txt"), "one\n");
    // Before the first commit, unstaging takes the file out of the index.
    await changeRepository(fresh, { action: "stage", path: "a.txt" });
    expect(run("status", "--porcelain")).toBe("A  a.txt");
    await changeRepository(fresh, { action: "unstage", path: "a.txt" });
    expect(run("status", "--porcelain")).toBe("?? a.txt");
    await expect(changeRepository(fresh, { action: "commit", message: "Nothing" })).rejects.toThrow(
      "Nothing is staged",
    );

    await changeRepository(fresh, { action: "stage", path: "a.txt" });
    await changeRepository(fresh, { action: "commit", message: "First file\n\nWith a body." });
    expect(run("log", "-1", "--format=%B")).toBe("First file\n\nWith a body.");
    expect(run("status", "--porcelain")).toBe("");

    // With a HEAD, unstaging restores the index and keeps the edit in the working tree.
    writeFileSync(join(fresh, "a.txt"), "two\n");
    await changeRepository(fresh, { action: "stage", path: "a.txt" });
    expect(run("status", "--porcelain")).toBe("M  a.txt");
    await changeRepository(fresh, { action: "unstage", path: "a.txt" });
    expect([run("diff", "--cached", "--name-only"), run("diff", "--name-only")]).toEqual(["", "a.txt"]);

    // A refusing hook stops the commit with a message that names the likely cause, not git's output.
    writeFileSync(join(fresh, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await changeRepository(fresh, { action: "stage", path: "a.txt" });
    await expect(changeRepository(fresh, { action: "commit", message: "Blocked" })).rejects.toThrow("a hook");
    expect(run("log", "-1", "--format=%s")).toBe("First file");
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
});
