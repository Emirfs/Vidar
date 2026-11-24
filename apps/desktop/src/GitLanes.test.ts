import { expect, test } from "bun:test";
import { graphRows } from "./GitLanes.ts";

test("a merged side branch gets its own lane, which ends where it forked", () => {
  // merge ← (main, side) ; main ← base ; side ← base
  const rows = graphRows([
    { id: "merge", parents: ["main", "side"] },
    { id: "main", parents: ["base"] },
    { id: "side", parents: ["base"] },
    { id: "base", parents: [] },
  ]);
  expect(rows.map((row) => row.column)).toEqual([0, 0, 1, 0]);
  // The tip starts with nothing above it and opens a lane for its second parent.
  expect(rows[0]?.segments).toEqual([
    { half: "bottom", from: 0, to: 0, color: 0 },
    { half: "bottom", from: 0, to: 1, color: 1 },
  ]);
  // `side` leaves its lane towards `base`, which main's lane already waits for.
  expect(rows[2]?.segments).toContainEqual({ half: "bottom", from: 1, to: 0, color: 1 });
  // At `base` both lanes have closed: only main's arrives, from above.
  expect(rows[3]?.segments).toEqual([{ half: "top", from: 0, to: 0, color: 0 }]);
});

test("an unrelated branch tip takes the first free lane", () => {
  const rows = graphRows([
    { id: "a2", parents: ["a1"] },
    { id: "b1", parents: [] },
    { id: "a1", parents: [] },
  ]);
  expect(rows.map((row) => row.column)).toEqual([0, 1, 0]);
});
