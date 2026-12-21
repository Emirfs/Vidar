import { expect, test } from "bun:test";
import type { ModelSpec } from "./catalog.ts";
import type { Context, ToolResultMessage } from "./messages.ts";
import { estimateContextTokens, IMAGE_TOKENS, imageTokens } from "./tokens.ts";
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

/** Base64 of a PNG whose header says `width`×`height`, padded like a real picture's data. */
const png = (width: number, height: number): string => {
  const header = new Uint8Array(24 + 3_000);
  header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(header.buffer).setUint32(16, width);
  new DataView(header.buffer).setUint32(20, height);
  return Buffer.from(header).toString("base64");
};

test("a picture whose header gives its size counts by its area, scaled down as the provider scales it", () => {
  expect(imageTokens({ type: "image", data: png(1280, 800), mimeType: "image/png" })).toBe(1_366);
  expect(imageTokens({ type: "image", data: png(200, 150), mimeType: "image/png" })).toBe(40);
  // Above about 1.15 megapixels the provider shrinks it first: the count stops near 1,534.
  expect(imageTokens({ type: "image", data: png(3000, 2000), mimeType: "image/png" })).toBe(1_534);
});
