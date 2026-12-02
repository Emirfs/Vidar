import { expect, test } from "bun:test";
import type { MemoryView } from "@vidar/protocol";
import { buildGraph, cardLabel, matches, nodeAt, step } from "./memoryGraphLayout.ts";

const card = (id: string, text: string, tags: string[], extra: Partial<MemoryView> = {}): MemoryView => ({
  id,
  text,
  tags,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...extra,
});

const cards = [
  card("m-1", "Builds run on GitHub Actions now.", ["ci"], { source: "chat:a" }),
  card("m-2", "Release notes go in CHANGELOG.md.", ["ci", "docs"], { source: "chat:a" }),
  card("m-3", "Builds run on the old CI server.", ["ci"], { supersededBy: "m-1" }),
  card("m-4", "Answer in Turkish.", [], { kind: "preference" }),
];

test("cards link through the tags they share; replaced cards and sessions only when asked", () => {
  const plain = buildGraph(cards);
  expect(plain.nodes.map((node) => node.id).sort()).toEqual(["m-1", "m-2", "m-4", "tag:ci", "tag:docs"]);
  expect(plain.byId.get("tag:ci")?.degree).toBe(2);
  expect([...(plain.neighbours.get("m-1") ?? [])]).toEqual(["tag:ci"]);

  const all = buildGraph(cards, { tags: true, sessions: true, replaced: true });
  expect(all.byId.has("session:chat:a")).toBe(true);
  expect(all.edges).toContainEqual({ from: "m-3", to: "m-1", replaced: true });
});

test("the layout settles and keeps linked cards closer than unlinked ones", () => {
  const graph = buildGraph(cards);
  let moved = Number.POSITIVE_INFINITY;
  for (let tick = 0; tick < 400; tick++) moved = step(graph, Math.max(0.05, 1 - tick / 300));
  expect(moved).toBeLessThan(0.5);
  const distance = (a: string, b: string) => {
    const p = graph.byId.get(a);
    const q = graph.byId.get(b);
    return Math.hypot((p?.x ?? 0) - (q?.x ?? 0), (p?.y ?? 0) - (q?.y ?? 0));
  };
  expect(distance("m-1", "m-2")).toBeLessThan(distance("m-1", "m-4"));
});

test("a node held by the pointer stays where it is", () => {
  const graph = buildGraph(cards);
  const held = graph.byId.get("m-2");
  if (held) held.fixed = true;
  const start = { x: held?.x, y: held?.y };
  for (let tick = 0; tick < 50; tick++) step(graph, 1);
  expect({ x: held?.x, y: held?.y }).toEqual(start);
});

test("a click finds the node under it, and search folds Turkish letters", () => {
  const graph = buildGraph(cards);
  const target = graph.byId.get("m-2");
  expect(nodeAt(graph, target?.x ?? 0, target?.y ?? 0, 1)?.id).toBe("m-2");
  const turkish = buildGraph([card("m-9", "Salondaki IŞIK sensörü.", [])]);
  const node = turkish.byId.get("m-9");
  expect(node && matches(node, "ışık")).toBe(true);
  expect(cardLabel("One sentence here. And another.")).toBe("One sentence here.");
});
