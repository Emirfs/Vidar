import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { changeTargets, ResearchTrail } from "./gates.ts";

const root = join(process.platform === "win32" ? "C:\\" : "/", "work", "project");

describe("research trail (read first, ADR 0041 §2)", () => {
  test("nothing read: a change is refused with what to read", () => {
    const trail = new ResearchTrail();
    const refusal = trail.refusal("src/app.ts", root);
    expect(refusal).toContain("Read before you change src/app.ts");
    expect(refusal).toContain(join(root, "src"));
  });

  test("the file itself, its folder or a parent up to the working directory counts", () => {
    const file = new ResearchTrail();
    file.record("read", { path: "src/app.ts" }, root, true);
    expect(file.refusal("src/app.ts", root)).toBeUndefined();
    expect(file.refusal("src/other.ts", root)).toBeDefined();

    const folder = new ResearchTrail();
    folder.record("grep", { pattern: "x", path: "src" }, root, true);
    expect(folder.refusal("src/deep/new.ts", root)).toBeUndefined();
    expect(folder.refusal("docs/a.md", root)).toBeDefined();

    // grep and glob without a path search the project root, which covers the project.
    const whole = new ResearchTrail();
    whole.record("glob", { pattern: "**/*.ts" }, root, true);
    expect(whole.refusal("anything/new.ts", root)).toBeUndefined();
  });

  test("a failed read and other tools do not count; a change the agent made does", () => {
    const trail = new ResearchTrail();
    trail.record("read", { path: "a.ts" }, root, false);
    trail.record("shell", { command: "cat b.ts" }, root, true);
    expect(trail.refusal("a.ts", root)).toBeDefined();
    expect(trail.refusal("b.ts", root)).toBeDefined();
    trail.record("write", { path: "made.ts", content: "" }, root, true);
    expect(trail.refusal("made.ts", root)).toBeUndefined();
  });

  test("paths compare whole, and case only matters off Windows", () => {
    const trail = new ResearchTrail();
    trail.record("read", { path: "src/" }, root, true);
    expect(trail.refusal("src/x.ts", root)).toBeUndefined();
    expect(trail.refusal("srcx/y.ts", root)).toBeDefined();
    if (process.platform === "win32") expect(trail.refusal("SRC/x.ts", root)).toBeUndefined();
  });

  test("reset forgets every read", () => {
    const trail = new ResearchTrail();
    trail.record("read", { path: "a.ts" }, root, true);
    trail.reset();
    expect(trail.refusal("a.ts", root)).toBeDefined();
  });

  test("change targets: a move names both ends", () => {
    expect(changeTargets("edit", { path: "a.ts" })).toEqual(["a.ts"]);
    expect(changeTargets("move", { from: "a.ts", to: "b/a.ts" })).toEqual(["a.ts", "b/a.ts"]);
    expect(changeTargets("read", { path: "a.ts" })).toEqual([]);
    expect(changeTargets("write", { path: " " })).toEqual([]);
  });
});
