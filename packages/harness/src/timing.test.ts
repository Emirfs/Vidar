import { describe, expect, test } from "bun:test";
import type { RunEvent } from "@vidar/protocol";
import { describeTiming, timingOf } from "./timing.ts";

const usage = (model: string, ms?: number, firstMs?: number, cacheWarm = false): RunEvent => ({
  kind: "usage",
  model,
  inputTokens: 10,
  outputTokens: 5,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costIsEstimate: false,
  ...(ms === undefined ? {} : { ms }),
  ...(firstMs === undefined ? {} : { firstMs }),
  ...(cacheWarm ? { cacheWarm } : {}),
});
const call = (callId: string, name: string): RunEvent => ({ kind: "tool_call", callId, name, input: {} });
const result = (callId: string, ms?: number): RunEvent => ({
  kind: "tool_result",
  callId,
  ok: true,
  output: "",
  ...(ms === undefined ? {} : { ms }),
});

describe("timingOf", () => {
  test("adds up model calls, first pieces and tool calls by name", () => {
    const timing = timingOf([
      usage("strong", 4000, 900),
      call("a", "read"),
      result("a", 20),
      call("b", "shell"),
      result("b", 3000),
      usage("strong", 2000, 700),
      call("c", "read"),
      result("c", 40),
      usage("fast", 500, 100),
    ]);
    expect(timing.model).toMatchObject({ calls: 3, timed: 3, totalMs: 6500, medianMs: 2000, maxMs: 4000 });
    expect(timing.firstToken).toMatchObject({ calls: 3, totalMs: 1700, medianMs: 700 });
    expect(timing.tools).toMatchObject({ calls: 3, totalMs: 3060, maxMs: 3000 });
    expect(timing.byTool.map((tool) => [tool.name, tool.times.totalMs])).toEqual([
      ["shell", 3000],
      ["read", 60],
    ]);
    expect(timing.byModel.map((entry) => [entry.model, entry.times.calls])).toEqual([
      ["strong", 2],
      ["fast", 1],
    ]);
  });

  test("counts steps without a time and leaves keep-warm refreshes out", () => {
    const timing = timingOf([
      usage("old"),
      usage("old", 1000, 200),
      usage("old", 50, 50, true),
      result("lost"),
    ]);
    expect(timing.model).toMatchObject({ calls: 2, timed: 1, totalMs: 1000 });
    expect(timing.tools).toMatchObject({ calls: 1, timed: 0, totalMs: 0 });
    expect(timing.byTool[0]?.name).toBe("unknown");
    expect(describeTiming(timing)).toContain("Model calls: 2 calls, 1.0 s in all");
    expect(describeTiming(timing)).toContain("Tool calls: 1 calls, none timed");
  });

  test("is empty for a conversation without steps", () => {
    const timing = timingOf([]);
    expect(timing.model.calls).toBe(0);
    expect(timing.byTool).toEqual([]);
  });
});
