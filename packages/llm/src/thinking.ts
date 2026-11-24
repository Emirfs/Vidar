import type { ModelSpec } from "./catalog.ts";
import type { ThinkingEffort } from "./messages.ts";

const standard: ThinkingEffort[] = ["low", "medium", "high"];
const lowHigh: ThinkingEffort[] = ["low", "high"];
const high: ThinkingEffort[] = ["high"];
const budget: Record<ThinkingEffort, number> = { low: 1024, medium: 4096, high: 8192 };

/** Advertising reasoning output alone does not mean the provider accepts an effort parameter. */
export function thinkingLevels(provider: string, model: ModelSpec): ThinkingEffort[] | undefined {
  if (!model.reasoning) return undefined;
  switch (model.api) {
    case "openai-responses":
      if (provider === "github-copilot") return undefined;
      if (model.id.includes("-pro")) return high;
      return /^(gpt-\d|o[134])/.test(model.id) ? standard : undefined;
    case "anthropic-messages":
      // Copilot's endpoints are not documented to accept thinking parameters.
      return provider === "anthropic" || provider === "openrouter" ? standard : undefined;
    case "google-generative-ai":
      if (model.id.startsWith("gemini-2.5-")) return standard;
      return /^gemini-[3-9]/.test(model.id) ? lowHigh : undefined;
    case "openai-completions":
      if (provider === "openrouter") return standard;
      return provider === "deepseek" ? high : undefined;
  }
}

/** Model fallbacks re-check capability against the actual destination, not the original picker. */
export function thinkingFields(
  provider: string,
  model: ModelSpec,
  effort: ThinkingEffort | undefined,
  maxTokens: number,
): Record<string, unknown> {
  if (!effort || !thinkingLevels(provider, model)?.includes(effort)) return {};
  switch (model.api) {
    case "openai-responses":
      return { reasoning: { effort } };
    case "openai-completions":
      return provider === "deepseek"
        ? { thinking: { type: "enabled" }, reasoning_effort: effort }
        : { reasoning: { effort } };
    case "google-generative-ai":
      return {
        thinkingConfig: model.id.startsWith("gemini-2.5-")
          ? { thinkingBudget: budget[effort] }
          : { thinkingLevel: effort.toUpperCase() },
      };
    case "anthropic-messages":
      if (/claude-(?:haiku|sonnet|opus)-4[.-][015](?!\d)/.test(model.id)) {
        return maxTokens > 1024
          ? { thinking: { type: "enabled", budget_tokens: Math.min(budget[effort], maxTokens - 1) } }
          : {};
      }
      return { thinking: { type: "adaptive" }, output_config: { effort } };
  }
}
