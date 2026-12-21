/**
 * Models a provider started serving after the catalog was written. Each provider's own list says which models
 * an account can use; OpenRouter's public list (`GET /api/v1/models`, no key) gives what Vidar needs to offer
 * one: its limits, list prices, reasoning, images and tool use. A model with no OpenRouter entry is not offered:
 * without prices, budgets and the usage page would count it as free. The catalog's own rows always win.
 */
import type { ModelSpec, Prices, WireApi } from "./catalog.ts";
import type { Credential } from "./credentials.ts";
import { COPILOT_HEADERS, copilotBaseUrl } from "./logins/github-copilot.ts";
import { num, record, str } from "./wire/common.ts";

const OPENROUTER_MODELS = "https://openrouter.ai/api/v1/models";
const LIST_TIMEOUT_MS = 15_000;

/** One model as a provider lists it; what the provider says about it beats OpenRouter's numbers. */
export interface ListedModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  /** Copilot names the vendor (OpenAI, Anthropic, Google, xAI) and the endpoints that serve the model. */
  vendor?: string;
  api?: WireApi;
}

/** OpenRouter's facts about a model, by `vendor/id`. */
export interface OpenRouterModel {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  images: boolean;
  /** Calls tools and answers only in text: what an agent turn needs. */
  agentic: boolean;
  prices: Prices;
}

export type OpenRouterIndex = ReadonlyMap<string, OpenRouterModel>;

/**
 * The key two ids of one model share across OpenRouter and its provider: lower case, dots as dashes, no
 * snapshot date. `claude-opus-5-5` (Anthropic) and `claude-opus-5.5` (OpenRouter, Copilot) meet here.
 */
function matchKey(vendor: string, id: string): string {
  return `${vendor}/${id
    .toLowerCase()
    .replaceAll(".", "-")
    .replace(/-\d{8}$/, "")}`;
}

async function getJson(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await fetchFn(url, {
    headers: { accept: "application/json", ...headers },
    signal: AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)]),
  });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return record(await response.json()) ?? {};
}

/** Dollars per million tokens from OpenRouter's dollars per token, without float noise. */
const perMillion = (value: unknown): number => Math.round(Number(str(value) ?? value ?? 0) * 1e12) / 1e6 || 0;

function pricesOf(pricing: Record<string, unknown> | undefined): Prices {
  const base = (p: Record<string, unknown> | undefined) => ({
    input: perMillion(p?.prompt),
    output: perMillion(p?.completion),
    cacheRead: perMillion(p?.input_cache_read),
    cacheWrite: perMillion(p?.input_cache_write),
  });
  const tiers = (Array.isArray(pricing?.overrides) ? pricing.overrides : [])
    .map(record)
    .filter((o): o is Record<string, unknown> => num(o?.min_prompt_tokens) > 0)
    .map((o) => ({ above: num(o.min_prompt_tokens), ...base(o) }));
  return { ...base(pricing), ...(tiers.length > 0 ? { tiers } : {}) };
}

/** OpenRouter's public model list, keyed by `matchKey`; its own ids (`openai/gpt-…`) are keys too. */
export async function openRouterIndex(fetchFn: typeof fetch, signal: AbortSignal): Promise<OpenRouterIndex> {
  const listed = await getJson(fetchFn, OPENROUTER_MODELS, {}, signal);
  const index = new Map<string, OpenRouterModel>();
  for (const entry of Array.isArray(listed.data) ? listed.data : []) {
    const model = record(entry);
    const id = str(model?.id);
    if (!model || !id) continue;
    const architecture = record(model.architecture);
    const inputs = Array.isArray(architecture?.input_modalities) ? architecture.input_modalities : [];
    const outputs = Array.isArray(architecture?.output_modalities) ? architecture.output_modalities : [];
    const parameters = Array.isArray(model.supported_parameters) ? model.supported_parameters : [];
    const contextWindow = num(model.context_length);
    const facts: OpenRouterModel = {
      id,
      name: str(model.name) ?? id,
      contextWindow,
      maxTokens: num(record(model.top_provider)?.max_completion_tokens) || Math.min(contextWindow, 32_000),
      reasoning: parameters.includes("reasoning"),
      images: inputs.includes("image"),
      agentic: parameters.includes("tools") && outputs.length > 0 && outputs.every((o) => o === "text"),
      prices: pricesOf(record(model.pricing)),
    };
    index.set(id, facts);
    // Variants (`:batch`, `:free`) and moving aliases (`~openai/…-latest`) are no provider's own id.
    const slash = id.indexOf("/");
    if (slash > 0 && !id.includes(":") && !id.startsWith("~")) {
      const key = matchKey(id.slice(0, slash), id.slice(slash + 1));
      if (!index.has(key)) index.set(key, facts);
    }
  }
  return index;
}

/** OpenRouter's vendor prefix for a Copilot model. */
function copilotVendor(model: ListedModel): string | undefined {
  const vendor = model.vendor?.toLowerCase() ?? "";
  if (vendor.includes("anthropic") || model.id.startsWith("claude")) return "anthropic";
  if (vendor.includes("openai") || /^(gpt|o\d)/.test(model.id)) return "openai";
  if (vendor.includes("google") || model.id.startsWith("gemini")) return "google";
  if (vendor.includes("xai") || model.id.startsWith("grok")) return "x-ai";
  return undefined;
}

/** The wire protocol each provider serves a discovered model with, as the catalog's sections do. */
function apiOf(provider: string, model: ListedModel, vendor: string): WireApi {
  if (model.api) return model.api;
  switch (provider) {
    case "anthropic":
      return "anthropic-messages";
    case "openai":
      return "openai-responses";
    case "google":
      return "google-generative-ai";
    case "openrouter":
      return vendor === "anthropic" ? "anthropic-messages" : "openai-completions";
    case "github-copilot":
      if (vendor === "anthropic") return "anthropic-messages";
      return vendor === "openai" ? "openai-responses" : "openai-completions";
    default:
      return "openai-completions";
  }
}

/** Strips OpenRouter's "OpenAI: " in front of a name the provider did not give. */
const plainName = (name: string) => name.replace(/^[^:]{1,30}:\s+/, "");

/**
 * The listed models the catalog does not have that Vidar can offer: OpenRouter knows their prices and they
 * call tools and answer in text. Sorted by id, so two refreshes that found the same models compare equal.
 */
export function discoveredSpecs(
  provider: string,
  listed: readonly ListedModel[],
  index: OpenRouterIndex,
  known: ReadonlySet<string>,
): ModelSpec[] {
  const out = new Map<string, ModelSpec>();
  for (const model of listed) {
    if (known.has(model.id) || out.has(model.id)) continue;
    const vendor =
      provider === "openrouter"
        ? model.id.split("/", 1)[0]?.replace(/^~/, "")
        : provider === "github-copilot"
          ? copilotVendor(model)
          : provider === "moonshotai"
            ? "moonshotai"
            : provider;
    if (!vendor) continue;
    const facts = provider === "openrouter" ? index.get(model.id) : index.get(matchKey(vendor, model.id));
    if (!facts?.agentic) continue;
    out.set(model.id, {
      id: model.id,
      name: model.name ?? (provider === "openrouter" ? facts.name : plainName(facts.name)),
      api: apiOf(provider, model, vendor),
      contextWindow: model.contextWindow || facts.contextWindow,
      maxTokens: model.maxTokens || facts.maxTokens,
      reasoning: facts.reasoning,
      images: facts.images,
      // Anthropic's own endpoint streams every model's tool input eagerly (the catalog's "e" flag).
      ...(provider === "anthropic" ? { eagerToolInput: true } : {}),
      prices: facts.prices,
    });
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
}

const secretOf = (credential: Credential | undefined) =>
  credential?.type === "api_key" ? credential.key : (credential?.access ?? "");

/** `data[].id` of an OpenAI-style list. */
async function idList(
  fetchFn: typeof fetch,
  url: string,
  credential: Credential | undefined,
  signal: AbortSignal,
): Promise<ListedModel[]> {
  const listed = await getJson(fetchFn, url, { authorization: `Bearer ${secretOf(credential)}` }, signal);
  return (Array.isArray(listed.data) ? listed.data : []).flatMap((entry) => {
    const id = str(record(entry)?.id);
    return id ? [{ id }] : [];
  });
}

export type ModelLister = (
  credential: Credential | undefined,
  fetchFn: typeof fetch,
  signal: AbortSignal,
  index: OpenRouterIndex,
) => Promise<ListedModel[]>;

export const listOpenAi: ModelLister = (credential, fetchFn, signal) =>
  idList(fetchFn, "https://api.openai.com/v1/models", credential, signal);

export const listDeepSeek: ModelLister = (credential, fetchFn, signal) =>
  idList(fetchFn, "https://api.deepseek.com/models", credential, signal);

export const listMoonshot: ModelLister = (credential, fetchFn, signal) =>
  idList(fetchFn, "https://api.moonshot.ai/v1/models", credential, signal);

/** Anthropic's list, with the headers its calls use (a subscription login sends Claude Code's). */
export function anthropicLister(subscriptionHeaders: Record<string, string>): ModelLister {
  return async (credential, fetchFn, signal) => {
    const headers: Record<string, string> =
      credential?.type === "oauth"
        ? { authorization: `Bearer ${credential.access}`, ...subscriptionHeaders }
        : { "x-api-key": secretOf(credential) };
    const listed = await getJson(
      fetchFn,
      "https://api.anthropic.com/v1/models?limit=1000",
      { ...headers, "anthropic-version": "2023-06-01" },
      signal,
    );
    return (Array.isArray(listed.data) ? listed.data : []).flatMap((entry) => {
      const model = record(entry);
      const id = str(model?.id);
      if (!id) return [];
      return [
        {
          id,
          ...(str(model?.display_name) ? { name: str(model?.display_name) } : {}),
          ...(num(model?.max_input_tokens) ? { contextWindow: num(model?.max_input_tokens) } : {}),
          ...(num(model?.max_tokens) ? { maxTokens: num(model?.max_tokens) } : {}),
        },
      ];
    });
  };
}

/** Gemini's list: only models that answer `generateContent`, with their token limits. */
export const listGoogle: ModelLister = async (credential, fetchFn, signal) => {
  const listed = await getJson(
    fetchFn,
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    { "x-goog-api-key": secretOf(credential) },
    signal,
  );
  return (Array.isArray(listed.models) ? listed.models : []).flatMap((entry) => {
    const model = record(entry);
    const id = str(model?.name)?.replace(/^models\//, "");
    const methods = Array.isArray(model?.supportedGenerationMethods) ? model.supportedGenerationMethods : [];
    if (!id || !methods.includes("generateContent")) return [];
    return [
      {
        id,
        ...(str(model?.displayName) ? { name: str(model?.displayName) } : {}),
        ...(num(model?.inputTokenLimit) ? { contextWindow: num(model?.inputTokenLimit) } : {}),
        ...(num(model?.outputTokenLimit) ? { maxTokens: num(model?.outputTokenLimit) } : {}),
      },
    ];
  });
};

/**
 * Copilot's list: chat models the account may use (a model whose policy waits for acceptance would only
 * answer with an error), served by the endpoint it names.
 */
export const listCopilot: ModelLister = async (credential, fetchFn, signal) => {
  const base = copilotBaseUrl(credential?.type === "oauth" ? credential : undefined);
  const listed = await getJson(
    fetchFn,
    `${base}/models`,
    { authorization: `Bearer ${secretOf(credential)}`, ...COPILOT_HEADERS },
    signal,
  );
  return (Array.isArray(listed.data) ? listed.data : []).flatMap((entry) => {
    const model = record(entry);
    const id = str(model?.id);
    const capabilities = record(model?.capabilities);
    const policy = str(record(model?.policy)?.state);
    if (!id || str(capabilities?.type) !== "chat" || (policy && policy !== "enabled")) return [];
    const limits = record(capabilities?.limits);
    const endpoints = Array.isArray(model?.supported_endpoints) ? model.supported_endpoints : [];
    const api: WireApi | undefined = endpoints.includes("/v1/messages")
      ? "anthropic-messages"
      : endpoints.includes("/responses")
        ? "openai-responses"
        : endpoints.includes("/chat/completions")
          ? "openai-completions"
          : undefined;
    return [
      {
        id,
        ...(str(model?.name) ? { name: str(model?.name) } : {}),
        ...(str(model?.vendor) ? { vendor: str(model?.vendor) } : {}),
        ...(num(limits?.max_context_window_tokens)
          ? { contextWindow: num(limits?.max_context_window_tokens) }
          : {}),
        ...(num(limits?.max_output_tokens) ? { maxTokens: num(limits?.max_output_tokens) } : {}),
        ...(api ? { api } : {}),
      },
    ];
  });
};

/** OpenRouter serves every model its public list has; no account call is needed. */
export const listOpenRouter: ModelLister = async (_credential, _fetchFn, _signal, index) =>
  [...index].flatMap(([key, model]) => (key === model.id ? [{ id: model.id }] : []));
