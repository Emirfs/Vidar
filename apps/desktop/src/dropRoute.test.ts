import { expect, test } from "bun:test";
import { isClaudeExport, pathsText, planDrop } from "./dropRoute.ts";

test("CAD files become designs wherever they land", () => {
  const paths = ["C:/a/box.STEP", "C:/a/board.kicad_pcb", "C:/a/notes.md", "C:/a/photo.png"];
  expect(planDrop(paths, false)).toEqual({
    designs: ["C:/a/box.STEP", "C:/a/board.kicad_pcb"],
    docs: ["C:/a/notes.md"],
    message: [],
    skipped: ["C:/a/photo.png"],
  });
});

test("on a conversation every other file goes into the message", () => {
  const plan = planDrop(["C:/a/part.stl", "C:/a/notes.md", "C:/a/spec.pdf", "C:/a/folder"], true);
  expect(plan.designs).toEqual(["C:/a/part.stl"]);
  expect(plan.message).toEqual(["C:/a/notes.md", "C:/a/spec.pdf", "C:/a/folder"]);
  expect(plan.docs).toEqual([]);
});

test("paths are quoted one a line", () => {
  expect(pathsText(["C:/My files/a.pdf", "C:/b.txt"])).toBe('"C:/My files/a.pdf"\n"C:/b.txt"');
});

test("a Claude export is the zip or its conversations.json", () => {
  expect(isClaudeExport("data-2026-11-30-12-00-00.zip")).toBe(true);
  expect(isClaudeExport("C:\\Downloads\\conversations.json")).toBe(true);
  expect(isClaudeExport("projects.json")).toBe(false);
  expect(isClaudeExport("notes.md")).toBe(false);
});
