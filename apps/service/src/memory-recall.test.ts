import { expect, test } from "bun:test";
import { recallMessage } from "./memory-recall.ts";

test("recall searches only for an explicit command in a non-forwarded chat owned by the actor", () => {
  const searched: string[] = [];
  const search = (query: string) => {
    searched.push(query);
    return [];
  };
  expect(recallMessage("explain /recall", true, false, search)).toBe("explain /recall");
  for (const [forward, own] of [
    [true, true],
    [false, false],
  ] as const)
    expect(() => recallMessage("/recall readme", forward, own, search)).toThrow("own chat");
  expect(() => recallMessage("/recall", false, true, search)).toThrow("search characters");
  expect(searched).toEqual([]);
  expect(() => recallMessage("/recall readme", false, true, search)).toThrow("No message was sent");
  expect(searched).toEqual(["readme"]);
});

test("a recall turn contains only bounded attributed excerpts, not the rest of the record or store", () => {
  const row = {
    id: crypto.randomUUID(),
    revision: 1,
    title: "One",
    source: "Release review",
    text: "a".repeat(600) + "should not appear",
    updatedAt: new Date().toISOString(),
  };
  const heard: string[][] = [];
  const turn = recallMessage(
    "/recall release",
    false,
    true,
    () => [row, row, row, { ...row, title: "fourth candidate" }],
    (ids) => heard.push(ids),
  );
  // The cards the turn carries are counted as recalled; a design or pool item (no id) is not a card.
  recallMessage(
    "/recall release",
    false,
    true,
    () => [{ title: "Design: fan", text: "card", source: "Design d1" }, row],
    (ids) => heard.push(ids),
  );
  expect(heard).toEqual([[row.id, row.id, row.id], [row.id]]);
  expect(turn).toContain("Release review");
  expect(turn).not.toContain(row.id);
  expect(turn).not.toContain("should not appear");
  expect(turn).not.toContain("fourth candidate");
});
