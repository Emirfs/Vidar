import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolError } from "./paths.ts";
import { replaceOnce, TOOLS, type ToolArgs } from "./tools.ts";

let root: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "cockpit-tools-")));
  await mkdir(join(root, "src"));
  await mkdir(join(root, "node_modules", "dep"), { recursive: true });
  await writeFile(join(root, "src", "a.ts"), "export const answer = 42;\n// TODO: tidy\n");
  await writeFile(join(root, "src", "b.md"), "TODO in markdown\n");
  await writeFile(join(root, "node_modules", "dep", "index.ts"), "// TODO: not ours\n");
  await writeFile(join(root, "long.txt"), Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function run(name: string, args: ToolArgs) {
  const tool = TOOLS.find((candidate) => candidate.definition.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  const prepared = await tool.prepare(args, { root, signal: new AbortController().signal });
  return prepared.run();
}

describe("tools", () => {
  test("read honours offset and limit and says how to continue", async () => {
    const { output } = await run("read", { path: "long.txt", offset: 3, limit: 2 });
    expect(output).toBe("3\tline 3\n4\tline 4\n[Lines 3-4 of 10. Read again with offset=5 for more.]");
  });

  test("search skips node_modules and filters by glob", async () => {
    expect((await run("search", { pattern: "TODO" })).output).toBe(
      "src/a.ts:2: // TODO: tidy\nsrc/b.md:1: TODO in markdown",
    );
    expect((await run("search", { pattern: "todo", glob: "*.ts", ignore_case: true })).output).toBe(
      "src/a.ts:2: // TODO: tidy",
    );
    await expect(run("search", { pattern: "(" })).rejects.toBeInstanceOf(ToolError);
  });

  test("list marks directories", async () => {
    expect((await run("list", {})).output).toBe("long.txt\nnode_modules/\nsrc/");
  });

  test("edit matches LF text against a CRLF file and keeps its line endings", () => {
    const next = replaceOnce("one\r\ntwo\r\nthree\r\n", "two\nthree", "2\n3", "f.txt");
    expect(next).toBe("one\r\n2\r\n3\r\n");
  });

  test("a non-zero exit code is a failed shell result", async () => {
    const result = await run("shell", { command: process.platform === "win32" ? "cmd /c exit 3" : "exit 3" });
    expect(result).toEqual({ ok: false, output: "[Exit code 3]" });
  }, 30_000);
});
