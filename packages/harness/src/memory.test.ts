import { expect, test } from "bun:test";
import { MEMORY_LIMITS, memoryTool } from "./memory.ts";
import { ToolError } from "./paths.ts";
import type { ToolContext } from "./tools.ts";
import type { MemoryAccess, MemoryItem } from "./turn.ts";

const items: MemoryItem[] = [
  { id: "m-1", text: "The user prefers Bun.", tags: ["tooling"], updatedAt: "2026-11-24T10:00:00Z" },
];
const forgotten: string[] = [];
const access: MemoryAccess = {
  recall: async () => items,
  retain: async (text, tags) => ({ id: "m-2", text, tags, updatedAt: "2026-11-24T11:00:00Z" }),
  forget: async (id) => {
    forgotten.push(id);
  },
  all: async () => items,
};
const context = {} as ToolContext;
const tool = memoryTool(access);

test("reading memory runs unasked; storing and deleting are write calls the user can be asked about", async () => {
  expect((await tool.prepare({ action: "recall", query: "bun" }, context)).tier).toBe("read");
  expect((await tool.prepare({ action: "reflect" }, context)).tier).toBe("read");
  const retain = await tool.prepare(
    { action: "retain", text: "The user likes tabs.", tags: ["style"] },
    context,
  );
  expect(retain.tier).toBe("write");
  expect(retain.summary).toBe("remember: The user likes tabs.");
  const forget = await tool.prepare({ action: "forget", id: "m-1" }, context);
  expect(forget.tier).toBe("write");
  expect(forget.summary).toBe("forget: The user prefers Bun.");
  await forget.run();
  expect(forgotten).toEqual(["m-1"]);
});

test("doomed calls are refused before anyone is asked", async () => {
  await expect(tool.prepare({ action: "forget", id: "m-404" }, context)).rejects.toThrow(ToolError);
  await expect(
    tool.prepare({ action: "retain", text: "x".repeat(MEMORY_LIMITS.textChars + 1) }, context),
  ).rejects.toThrow("keep one fact under");
  await expect(tool.prepare({ action: "retain", text: "   " }, context)).rejects.toThrow("text is empty");
});

test("reflect lists every memory with its id and asks to merge duplicates", async () => {
  const outcome = await (await tool.prepare({ action: "reflect" }, context)).run();
  expect(outcome.output).toContain("- m-1 [tooling] (2026-11-24): The user prefers Bun.");
  expect(outcome.output).toContain("forget the ids it replaces");
});
