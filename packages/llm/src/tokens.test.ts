import { expect, test } from "bun:test";
import type { ModelSpec } from "./catalog.ts";
import type { Context, ToolResultMessage } from "./messages.ts";
import { estimateContextTokens, IMAGE_TOKENS } from "./tokens.ts";
import { outputBudget } from "./wire/common.ts";

const model: ModelSpec = {
  id: "claude-opus-5-5",
  name: "Claude Opus 5.5",
  api: "anthropic-messages",
  contextWindow: 1_000_000,
  maxTokens: 128_000,
  reasoning: true,
  images: true,
  prices: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

/** A tool result holding one screenshot of about 600 KB of base64, as ui_screenshot returns it. */
const screenshot = (index: number): ToolResultMessage => ({
  role: "toolResult",
  toolCallId: `call-${index}`,
  toolName: "ui_screenshot",
  content: [{ type: "image", data: "A".repeat(600_000), mimeType: "image/png" }],
  isError: false,
  timestamp: 0,
});

const withScreenshots = (count: number): Context => ({
  systemPrompt: "You are an agent.",
  messages: Array.from({ length: count }, (_, index) => screenshot(index)),
});

test("an image counts at its billed size, not at the length of its base64 data", () => {
  const one = estimateContextTokens(withScreenshots(1)) - estimateContextTokens(withScreenshots(0));
  expect(one).toBe(IMAGE_TOKENS);
});

test("screenshots in the conversation leave the full output budget (they once cut it to 1,024)", () => {
  expect(outputBudget(model, withScreenshots(20))).toBe(128_000);
});

test("a prompt that really fills the window still leaves less room for the answer", () => {
  const context: Context = {
    messages: [{ role: "user", content: "x".repeat(3_800_000), timestamp: 0 }],
  };
  expect(outputBudget(model, context)).toBe(1_000_000 - 950_000 - 1024);
});
