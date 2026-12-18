import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterCall, beforeCall, hookFolder, hookFrom, loadHooks, pathRules, pathsOf } from "./hooks.ts";

const rule = (front: string, body = "Rule text.") => `---\n${front}\n---\n${body}\n`;

let base: string | undefined;
afterEach(async () => {
  if (base) await rm(base, { recursive: true, force: true });
  base = undefined;
});

describe("owner's rules", () => {
  test("a file becomes a rule, and a wrong one says why", () => {
    const deny = hookFrom(
      rule('when: before\ntools: [shell]\nmatch: "git push.*--force"\naction: deny', "No force-push."),
      "/r/no-force.md",
    );
    expect(deny).toMatchObject({
      name: "no-force",
      when: "before",
      tools: ["shell"],
      action: "deny",
      text: "No force-push.",
    });
    expect(deny.match?.test('{"command":"git push origin main --force"}')).toBe(true);
    expect(hookFrom(rule('when: path\npaths: [apps/desktop/**/*.tsx, "*.css"]'), "/r/ui.md").paths).toEqual([
      "apps/desktop/**/*.tsx",
      "*.css",
    ]);
    expect(() => hookFrom(rule("when: sometimes"), "/r/x.md")).toThrow('"when" must be');
    expect(() => hookFrom(rule("when: after\naction: deny"), "/r/x.md")).toThrow("only works with");
    expect(() => hookFrom(rule("when: stream"), "/r/x.md")).toThrow('needs "match"');
    expect(() => hookFrom(rule("when: path"), "/r/x.md")).toThrow('needs "paths"');
    expect(() => hookFrom(rule('when: before\nmatch: "("'), "/r/x.md")).toThrow("not a regular expression");
    expect(() => hookFrom(rule("when: before", ""), "/r/x.md")).toThrow("no text");
  });

  test("before, after and path rules meet the calls they are about", () => {
    const rules = [
      hookFrom(rule('when: before\ntools: [shell]\nmatch: "rm -rf"\naction: deny'), "/r/a.md"),
      hookFrom(rule('when: before\ntools: [shell]\nmatch: "npm publish"\naction: ask'), "/r/b.md"),
      hookFrom(rule("when: before\ntools: [write]"), "/r/c.md"),
      hookFrom(rule('when: after\nmatch: "deprecated"'), "/r/d.md"),
      hookFrom(rule("when: path\npaths: [src/**/*.ts]"), "/r/e.md"),
    ];
    expect(beforeCall(rules, "shell", { command: "rm -rf /" }).deny?.name).toBe("a");
    expect(beforeCall(rules, "shell", { command: "npm publish" }).ask.map((r) => r.name)).toEqual(["b"]);
    expect(beforeCall(rules, "write", { path: "x" }).notes.map((r) => r.name)).toEqual(["c"]);
    expect(beforeCall(rules, "read", { path: "x" })).toEqual({ ask: [], notes: [] });
    expect(afterCall(rules, "shell", "warning: deprecated API").map((r) => r.name)).toEqual(["d"]);
    expect(pathsOf({ path: "src/a.ts:10-20", to: "b.ts" })).toEqual(["src/a.ts", "b.ts"]);
    expect(pathRules(rules, "/work", ["src/deep/a.ts"]).map((r) => r.name)).toEqual(["e"]);
    expect(pathRules(rules, "/work", ["docs/a.md"])).toEqual([]);
  });

  test("the folder's rules hide yours of the same name; broken files are problems, not failures", async () => {
    base = await mkdtemp(join(tmpdir(), "vidar-hooks-"));
    const project = join(base, "project");
    const home = join(base, "home");
    await mkdir(hookFolder(project), { recursive: true });
    await mkdir(hookFolder(home), { recursive: true });
    await writeFile(
      join(hookFolder(project), "style.md"),
      rule('when: path\npaths: ["*.ts"]', "Project style."),
    );
    await writeFile(join(hookFolder(home), "style.md"), rule('when: path\npaths: ["*.ts"]', "My style."));
    await writeFile(join(hookFolder(home), "mine.md"), rule("when: after", "Mine."));
    await writeFile(join(hookFolder(home), "broken.md"), rule("when: never"));
    const { rules, problems } = await loadHooks(project, home);
    expect(rules.map((r) => `${r.name}:${r.text}`)).toEqual(["style:Project style.", "mine:Mine."]);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.path).toEndWith("broken.md");
  });
});
