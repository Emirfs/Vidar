import { expect, test } from "bun:test";
import { daypart } from "./daylight.ts";

test("the day is cut where the greeting cuts it", () => {
  expect([0, 4, 5, 11, 12, 17, 18, 23].map(daypart)).toEqual([
    "night",
    "night",
    "morning",
    "morning",
    "day",
    "day",
    "evening",
    "evening",
  ]);
});
