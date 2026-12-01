import { expect, test } from "bun:test";
import type { Context } from "@cockpit/llm";
import { contextBreakdown } from "./breakdown.ts";

test("splits the prompt into system, notes, tools and messages", () => {
  const context: Context = {
    systemPrompt: `${"s".repeat(400)}${"n".repeat(80)}`,
    tools: [{ name: "read", description: "d".repeat(50), parameters: {} }],
    messages: [
      { role: "user", content: "u".repeat(40), timestamp: 0 },
      {
        role: "toolResult",
        toolCallId: "1",
        toolName: "read",
        content: [{ type: "text", text: "r".repeat(800) }],
        isError: false,
        timestamp: 0,
      },
      {
        role: "toolResult",
        toolCallId: "2",
        toolName: "grep",
        content: [{ type: "text", text: "g".repeat(80) }],
        isError: false,
        timestamp: 0,
      },
    ],
  };
  const breakdown = contextBreakdown(context, 80);
  expect(breakdown.system).toBe(100);
  expect(breakdown.notes).toBe(20);
  expect(breakdown.toolCount).toBe(1);
  expect(breakdown.tools).toBeGreaterThan(12);
  expect(breakdown.user).toBe(10);
  expect(breakdown.assistant).toBe(0);
  expect(Object.keys(breakdown.byTool)).toEqual(["read", "grep"]);
  expect(breakdown.toolResults).toBe((breakdown.byTool.read ?? 0) + (breakdown.byTool.grep ?? 0));
});
