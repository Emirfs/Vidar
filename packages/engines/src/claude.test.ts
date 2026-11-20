import { describe, expect, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { approvalSummary, ClaudeTranslator, truncate } from "./claude.ts";

// Trimmed frames recorded from Claude Code 2.1.329 (SDK 0.3.329) on Windows; only the fields the adapter reads.
const frame = (value: unknown) => value as SDKMessage;

const init = frame({ type: "system", subtype: "init", apiKeySource: "none", model: "claude-haiku-5-5" });
const toolUse = frame({
  type: "assistant",
  parent_tool_use_id: null,
  message: {
    content: [
      { type: "thinking", thinking: "" },
      {
        type: "tool_use",
        id: "toolu_01",
        name: "PowerShell",
        input: { command: "Set-Content -Path allowed.txt -Value hi", description: "Write hi" },
      },
    ],
  },
});
const toolResult = frame({
  type: "user",
  parent_tool_use_id: null,
  message: {
    role: "user",
    content: [
      {
        tool_use_id: "toolu_01",
        type: "tool_result",
        content: "(PowerShell completed with no output)",
        is_error: false,
      },
    ],
  },
});
const usage = (input: number, output: number, read: number, write: number, cost: number) => ({
  "claude-haiku-5-5": {
    inputTokens: input,
    outputTokens: output,
    cacheReadInputTokens: read,
    cacheCreationInputTokens: write,
    costUSD: cost,
    webSearchRequests: 0,
    contextWindow: 1000000,
  },
});
const result = (modelUsage: Record<string, unknown>, queued = 0) =>
  frame({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "ok",
    queued_turn_count: queued,
    errors: null,
    modelUsage,
  });

describe("ClaudeTranslator", () => {
  test("emits the model once, even though every turn starts with system/init", () => {
    const t = new ClaudeTranslator();
    expect(t.translate(init).events).toEqual([
      { kind: "model", model: "claude-haiku-5-5", provider: "anthropic" },
    ]);
    expect(t.translate(init).events).toEqual([]);
  });

  test("maps tool_use and tool_result blocks and skips thinking", () => {
    const t = new ClaudeTranslator();
    expect(t.translate(toolUse).events).toEqual([
      {
        kind: "tool_call",
        callId: "toolu_01",
        name: "PowerShell",
        input: { command: "Set-Content -Path allowed.txt -Value hi", description: "Write hi" },
      },
    ]);
    expect(t.translate(toolResult).events).toEqual([
      { kind: "tool_result", callId: "toolu_01", ok: true, output: "(PowerShell completed with no output)" },
    ]);
  });

  test("ignores subagent traffic", () => {
    const t = new ClaudeTranslator();
    const nested = frame({
      type: "assistant",
      parent_tool_use_id: "toolu_task",
      message: { content: [{ type: "text", text: "inside" }] },
    });
    expect(t.translate(nested).events).toEqual([]);
  });

  test("turns cumulative modelUsage into per-turn usage", () => {
    const t = new ClaudeTranslator();
    t.translate(init);
    const first = t.translate(result(usage(1181, 20, 18488, 12210, 0.003)));
    expect(first.turnEnded).toBe(true);
    expect(first.events).toEqual([
      {
        kind: "usage",
        model: "claude-haiku-5-5",
        provider: "anthropic",
        inputTokens: 1181,
        outputTokens: 20,
        cacheReadTokens: 18488,
        cacheWriteTokens: 12210,
        costUsd: 0.003,
        costIsEstimate: true,
      },
    ]);
    const second = t.translate(result(usage(1183, 66, 38285, 25797, 0.005)));
    expect(second.events).toMatchObject([
      { inputTokens: 2, outputTokens: 46, cacheReadTokens: 19797, cacheWriteTokens: 13587 },
    ]);
    expect(t.translate(result(usage(1183, 66, 38285, 25797, 0.005))).events).toEqual([]);
  });

  test("a result with queued follow-ups does not end the turn", () => {
    expect(new ClaudeTranslator().translate(result(usage(1, 1, 0, 0, 0), 1)).turnEnded).toBe(false);
  });

  test("an error result becomes an error event", () => {
    const failed = frame({
      type: "result",
      subtype: "error_max_turns",
      is_error: true,
      errors: ["Reached maximum number of turns"],
      modelUsage: {},
    });
    expect(new ClaudeTranslator().translate(failed).events).toEqual([
      { kind: "error", message: "Reached maximum number of turns" },
    ]);
  });
});

describe("approvalSummary", () => {
  test("prefers the command, path or url and keeps one line", () => {
    expect(approvalSummary({ command: "echo a\n  echo b", description: "two" })).toBe("echo a echo b");
    expect(approvalSummary({ file_path: "C:/x/a.ts", content: "..." })).toBe("C:/x/a.ts");
    expect(approvalSummary({ url: "https://example.com", prompt: "read" })).toBe("https://example.com");
    expect(approvalSummary({ other: 1 })).toBe('{"other":1}');
  });
});

test("truncate caps tool output", () => {
  expect(truncate("abc", 5)).toBe("abc");
  expect(truncate("abcdefgh", 5)).toBe("abcde\n… [3 more characters]");
});
