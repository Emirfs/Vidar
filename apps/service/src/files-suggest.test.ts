import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suggestFiles } from "./files-suggest.ts";

let root: string;

function file(path: string): void {
  const full = join(root, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, "");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vidar-files-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a name that starts with the query comes first, then one that holds it, then a path, then letters in order", async () => {
  for (const path of [
    "main/mqtt_link.c",
    "main/app_main.c",
    "docs/link-notes.md",
    "linker.ld",
    "partitions.csv",
  ])
    file(path);
  expect(await suggestFiles(root, "link")).toEqual(["linker.ld", "docs/link-notes.md", "main/mqtt_link.c"]);
  expect(await suggestFiles(root, "MAIN/")).toEqual(["main/app_main.c", "main/mqtt_link.c"]);
  expect(await suggestFiles(root, "mqlink")).toEqual(["main/mqtt_link.c"]);
  expect(await suggestFiles(root, "nothing-like-it")).toEqual([]);
});

test("version control, dependencies and build output are never listed", async () => {
  for (const path of [".git/config", "node_modules/pkg/index.js", "build/app.bin", "src/index.js"])
    file(path);
  expect(await suggestFiles(root, "")).toEqual(["src/index.js"]);
});

test("the answer is capped, and the walk stops at its budget with the shallow files found first", async () => {
  for (let i = 0; i < 40; i++) file(`a${String(i).padStart(2, "0")}.txt`);
  expect(await suggestFiles(root, "", { limit: 5 })).toEqual([
    "a00.txt",
    "a01.txt",
    "a02.txt",
    "a03.txt",
    "a04.txt",
  ]);
  expect(await suggestFiles(root, "")).toHaveLength(30);

  // A folder wider than the budget: the deeper file is never reached, the shallow one is.
  rmSync(root, { recursive: true, force: true });
  file("deep/x/target-deep.txt");
  file("target-top.txt");
  for (let i = 0; i < 20; i++) file(`wide/${i}`);
  expect(await suggestFiles(root, "target", { budget: 10 })).toEqual(["target-top.txt"]);
  expect(await suggestFiles(root, "target")).toEqual(["target-top.txt", "deep/x/target-deep.txt"]);
});
