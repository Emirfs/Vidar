import type { ModelSpec } from "./catalog.ts";
import type { Message, ThinkingEffort } from "./messages.ts";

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

/**
 * The level a model thinks at when the user picked none: medium where it has one, else its highest (Gemini 3's
 * own default is high; a model with one level has only that). Undefined for a model without levels.
 */
export function defaultThinking(provider: string, model: ModelSpec): ThinkingEffort | undefined {
  const levels = thinkingLevels(provider, model);
  return levels?.includes("medium") ? "medium" : levels?.at(-1);
}

/** The level of `levels` nearest to `level`: itself, else the next one up, else the highest. */
export function nearestLevel(
  level: ThinkingEffort,
  levels: readonly ThinkingEffort[],
): ThinkingEffort | undefined {
  const rank = standard.indexOf(level);
  return levels.includes(level)
    ? level
    : (levels.find((other) => standard.indexOf(other) > rank) ?? levels.at(-1));
}

/**
 * Whether a model takes a change of thinking level in the middle of a conversation without a new request head
 * (ADR 0065): Anthropic's per-message `output_config` (Claude Opus 5 and later, Sonnet 5.5 and later, Haiku
 * 5.5, Fable and Mythos 5.1 and later, on Anthropic's own API) and OpenAI's `configuration_update` input item
 * (GPT-6, not `-pro`). Elsewhere a change of `thinking` rewrites the request's head, and with it the
 * provider's whole cached prompt.
 */
export function takesEffortChanges(provider: string, model: ModelSpec): boolean {
  if (!thinkingLevels(provider, model)) return false;
  if (model.api === "openai-responses")
    return provider === "openai" && /^gpt-6(?:[.-]|$)/.test(model.id) && !model.id.includes("-pro");
  if (model.api !== "anthropic-messages" || provider !== "anthropic") return false;
  const version = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d{1,2}))?(?!\d)/.exec(model.id);
  if (!version) return false;
  const at = Number(version[2]) + Number(version[3] ?? 0) / 10;
  switch (version[1]) {
    case "opus":
      return at >= 5;
    case "sonnet":
      return at >= 5.5;
    case "haiku":
      return at >= 5.5 && at < 6;
    default:
      return at >= 5.1;
  }
}

/**
 * The per-message controls of a conversation whose top-level level is `top` (`Context.thinking`), or undefined
 * when the model takes none (`takesEffortChanges`) or no level is sent. Called once per message in order, it
 * returns the level a control must set before that message: where a user message's recorded `thinking`
 * differs from the level in force. The controls depend only on the messages, so each request repeats the
 * previous one's as a byte prefix.
 */
export function effortControls(
  provider: string,
  model: ModelSpec,
  top: ThinkingEffort | undefined,
): ((message: Message) => ThinkingEffort | undefined) | undefined {
  const levels = thinkingLevels(provider, model);
  if (top === undefined || !levels?.includes(top) || !takesEffortChanges(provider, model)) return undefined;
  let inForce = top;
  return (message) => {
    if (message.role !== "user" || message.thinking === undefined || message.thinking === inForce)
      return undefined;
    if (!levels.includes(message.thinking)) return undefined;
    inForce = message.thinking;
    return inForce;
  };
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
