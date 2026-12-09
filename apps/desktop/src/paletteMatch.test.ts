import { expect, test } from "bun:test";
import { rank, unique } from "./paletteMatch.ts";

test("a typed query ranks the exact name, then its start, then a word's start, then anywhere", () => {
  expect(rank({ title: "Open Spend", name: "Spend" }, "spend")).toBe(0);
  expect(rank({ title: "Open Spending report", name: "Spending report" }, "spend")).toBe(1);
  expect(rank({ title: "Open task: Toshiba AC (Backlog)", name: "Toshiba AC" }, "toshiba")).toBe(1);
  expect(rank({ title: "Read device status: AC Toshiba" }, "toshiba")).toBe(2);
  expect(rank({ title: "Open chat: overspending" }, "spend")).toBe(3);
  expect(rank({ title: "Open Board" }, "spend")).toBeUndefined();
});

test("a query with regular-expression characters matches as typed", () => {
  expect(rank({ title: "Git: a.b (c)" }, "(c")).toBe(2);
  expect(rank({ title: "Git: axb" }, "a.b")).toBeUndefined();
});

test("commands with the same target are listed once, the first one kept", () => {
  const listed = unique([
    { id: "tab-open-1", target: "page:spend" },
    { id: "go-spend", target: "page:spend" },
    { id: "git-p1", target: "git:c:/work/repo" },
    { id: "git-found-C:\\work\\repo", target: "git:c:/work/repo" },
    { id: "theme" },
  ]);
  expect(listed.map((command) => command.id)).toEqual(["tab-open-1", "git-p1", "theme"]);
});
