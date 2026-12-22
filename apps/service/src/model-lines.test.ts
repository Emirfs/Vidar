import { expect, test } from "bun:test";
import { currentModels, newestModel } from "@vidar/protocol";

const refs = (provider: string, ids: string) => ids.split(" ").map((id) => ({ ref: `${provider}/${id}` }));
const kept = (provider: string, ids: string, keep?: string) =>
  currentModels(refs(provider, ids), keep)
    .map((m) => m.ref.slice(provider.length + 1))
    .join(" ");

test("each line keeps its newest version; snapshots and previews of it go", () => {
  expect(
    kept(
      "anthropic",
      "claude-fable-5 claude-fable-5-2 claude-haiku-4-5 claude-haiku-4-5-20251001 claude-haiku-5-5 claude-opus-4-8 claude-opus-5 claude-opus-5-5 claude-opus-5-6 claude-sonnet-4-5 claude-sonnet-4-5-20250929 claude-sonnet-5-5 claude-3-7-sonnet-20250219",
    ),
  ).toBe("claude-fable-5-2 claude-haiku-5-5 claude-opus-5-6 claude-sonnet-5-5");
  expect(
    kept(
      "openai",
      "gpt-4.1 gpt-4.1-mini gpt-4o gpt-4o-2024-05-13 gpt-4o-2024-11-20 gpt-5 gpt-5-mini gpt-5.4-mini gpt-5.5 gpt-5.6-sol gpt-6-sol gpt-6.2-sol gpt-6.3-astra o1 o3 o3-mini o4-mini",
    ),
  ).toBe("gpt-4o gpt-5.4-mini gpt-5.5 gpt-6.2-sol gpt-6.3-astra o3 o4-mini");
  expect(
    kept(
      "google",
      "gemini-2.5-flash gemini-2.5-pro gemini-3-flash-preview gemini-3.1-flash-lite gemini-3.1-flash-lite-preview gemini-3.1-pro-preview gemini-3.8-flash gemini-3.8-flash-001 gemini-4-argon gemini-flash-latest deep-research-preview-04-2026",
    ),
  ).toBe(
    "gemini-3.1-flash-lite gemini-3.1-pro-preview gemini-3.8-flash gemini-4-argon gemini-flash-latest deep-research-preview-04-2026",
  );
});

test("an id that shows no version is never left out, and lines do not cross providers or variants", () => {
  expect(kept("local", "llama3.1:8b llama3.2:8b qwen2.5-coder:32b phi4")).toBe(
    "llama3.1:8b llama3.2:8b qwen2.5-coder:32b phi4",
  );
  expect(kept("moonshotai", "kimi-k2.6 kimi-k3 kimi-k2.7-code kimi-k3.1-pro")).toBe(
    "kimi-k3 kimi-k2.7-code kimi-k3.1-pro",
  );
  expect(
    kept(
      "openrouter",
      "anthropic/claude-opus-4.5 anthropic/claude-opus-5.5 anthropic/claude-opus-5.5:batch ~anthropic/claude-opus-latest openai/gpt-5",
    ),
  ).toBe(
    "anthropic/claude-opus-5.5 anthropic/claude-opus-5.5:batch ~anthropic/claude-opus-latest openai/gpt-5",
  );
  const both = [{ ref: "anthropic/claude-opus-5-5" }, { ref: "github-copilot/claude-opus-5.6" }];
  expect(currentModels(both)).toEqual(both);
});

test("the model chosen now stays listed, and a remembered one moves to its line's newest", () => {
  const ids = "claude-opus-4-5 claude-opus-4-5-20251101 claude-opus-5-5 claude-opus-5-6 claude-haiku-5-5";
  expect(kept("anthropic", ids, "anthropic/claude-opus-4-5-20251101")).toBe(
    "claude-opus-4-5-20251101 claude-opus-5-6 claude-haiku-5-5",
  );
  const models = refs("anthropic", ids);
  expect(newestModel(models, "anthropic/claude-opus-5-5")).toBe("anthropic/claude-opus-5-6");
  expect(newestModel(models, "anthropic/claude-opus-5-6")).toBe("anthropic/claude-opus-5-6");
  expect(newestModel(models, "anthropic/claude-haiku-5-5")).toBe("anthropic/claude-haiku-5-5");
  // A version no longer offered still names its line.
  expect(newestModel(models, "anthropic/claude-opus-4-1")).toBe("anthropic/claude-opus-5-6");
  expect(newestModel(models, "openai/gpt-5")).toBeUndefined();
  expect(newestModel([], "anthropic/claude-opus-5-5")).toBeUndefined();
});
