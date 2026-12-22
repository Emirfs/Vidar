import { expect, test } from "bun:test";
import type { ModelView } from "@vidar/protocol";
import { offeredModels, startingModel } from "./offeredModels.ts";

const model = (id: string, name: string): ModelView => ({
  ref: `anthropic/${id}`,
  provider: "anthropic",
  id,
  name,
});
const models = [
  model("claude-haiku-4-5", "Claude Haiku 4.5 (latest)"),
  model("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
  model("claude-opus-5", "Claude Opus 5"),
  model("claude-opus-5-5", "Claude Opus 5.5"),
];

test("a list offers each line's newest version once, a (latest) alias under the plain name", () => {
  expect(offeredModels(models).map((m) => [m.id, m.name])).toEqual([
    ["claude-haiku-4-5", "Claude Haiku 4.5"],
    ["claude-opus-5-5", "Claude Opus 5.5"],
  ]);
  // A bot already on the snapshot keeps it, and the alias keeps its "(latest)" beside it.
  expect(offeredModels(models, "anthropic/claude-haiku-4-5-20251001").map((m) => m.name)).toEqual([
    "Claude Haiku 4.5 (latest)",
    "Claude Haiku 4.5",
    "Claude Opus 5.5",
  ]);
  // One on an older version sees it beside the newest.
  expect(offeredModels(models, "anthropic/claude-opus-5").map((m) => m.name)).toEqual([
    "Claude Haiku 4.5",
    "Claude Opus 5",
    "Claude Opus 5.5",
  ]);
});

test("something new starts on the newest version of the line last chosen, else on the first offered", () => {
  expect(startingModel(models, "anthropic/claude-opus-5")).toBe("anthropic/claude-opus-5-5");
  expect(startingModel(models, "anthropic/claude-haiku-4-5-20251001")).toBe("anthropic/claude-haiku-4-5");
  expect(startingModel(models, "openai/gpt-5")).toBe("anthropic/claude-haiku-4-5");
  expect(startingModel(models, null)).toBe("anthropic/claude-haiku-4-5");
  expect(startingModel([], "anthropic/claude-opus-5")).toBeUndefined();
});
