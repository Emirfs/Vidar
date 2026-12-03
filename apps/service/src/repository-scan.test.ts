import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RepositoryScanner, scanRepositories, skippedFolder } from "./repository-scan.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tree(paths: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "vidar-scan-"));
  roots.push(root);
  for (const path of paths) {
    const full = join(root, path);
    if (path.endsWith(".git-file")) {
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(join(full, "..", ".git"), "gitdir: elsewhere");
    } else mkdirSync(full, { recursive: true });
  }
  return root;
}

describe("scanRepositories", () => {
  test("finds repositories at any depth up to the limit, and not inside them", async () => {
    const root = tree([
      "a/.git",
      "a/nested/.git",
      "work/team/b/.git",
      "work/team/worktree/.git-file",
      "deep/1/2/3/4/c/.git",
    ]);
    const found = await scanRepositories([root], { depth: 3 });
    expect(found).toEqual(
      [join(root, "a"), join(root, "work", "team", "b"), join(root, "work", "team", "worktree")].sort(),
    );
  });

  test("skips hidden, system and package folders", async () => {
    const root = tree([
      ".hidden/x/.git",
      "$Recycle.Bin/y/.git",
      "node_modules/z/.git",
      "AppData/Local/w/.git",
      "code/v/.git",
    ]);
    expect(await scanRepositories([root])).toEqual([join(root, "code", "v")]);
    expect(skippedFolder("Program Files")).toBe(true);
    expect(skippedFolder("GitHub")).toBe(false);
  });

  test("overlapping roots list a repository once", async () => {
    const root = tree(["a/b/.git"]);
    expect(await scanRepositories([root, join(root, "a")])).toEqual([join(root, "a", "b")]);
  });
});

describe("RepositoryScanner", () => {
  test("keeps the last list in its file and tells when it changed", async () => {
    const root = tree(["one/.git"]);
    const cacheFile = join(tree([]), "repositories.json");
    let changes = 0;
    const scanner = new RepositoryScanner({ roots: [root], cacheFile, onChange: () => changes++ });
    expect(scanner.repositories()).toEqual([]);
    await scanner.rescan();
    expect(scanner.repositories()).toEqual([join(root, "one")]);
    expect(JSON.parse(readFileSync(cacheFile, "utf8"))).toEqual([join(root, "one")]);
    await scanner.rescan();
    expect(changes).toBe(1);

    const again = new RepositoryScanner({ roots: [root], cacheFile, onChange: () => {} });
    expect(again.repositories()).toEqual([join(root, "one")]);
  });
});
