/**
 * Model facts Vidar needs for a call and its bill: which wire protocol serves a model, its limits, and its
 * prices. The rows themselves live in `catalog-data.ts`.
 */
import { CATALOG_SECTIONS, PRICE_TIERS } from "./catalog-data.ts";
import type { Usage } from "./messages.ts";

/** The wire protocols Vidar speaks. */
export type WireApi =
  | "anthropic-messages"
  | "openai-completions"
  | "openai-responses"
  | "google-generative-ai";

/** Dollars per million tokens. */
export interface Prices {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Higher rates once a prompt is larger than `above` tokens (input + cache read + cache write). */
  tiers?: readonly (Omit<Prices, "tiers"> & { above: number })[];
}

export interface ModelSpec {
  id: string;
  name: string;
  api: WireApi;
  contextWindow: number;
  /** The most output tokens the model may produce in one answer. */
  maxTokens: number;
  reasoning: boolean;
  /** Accepts images in user messages and tool results. */
  images: boolean;
  /**
   * Takes Anthropic's per-tool `eager_input_streaming`: a tool call's input streams as the model writes it,
   * without the server buffering and checking each parameter first. Anthropic's own endpoint only.
   */
  eagerToolInput?: boolean;
  prices: Prices;
}

export type CatalogRow = readonly [
  id: string,
  name: string,
  contextWindow: number,
  maxTokens: number,
  flags: string,
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number,
];

export interface CatalogSection {
  provider: string;
  api: WireApi;
  models: readonly CatalogRow[];
}

export type PriceTier = readonly [
  above: number,
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number,
];

function buildCatalog(): ReadonlyMap<string, readonly ModelSpec[]> {
  const tiers = new Map<string, Prices["tiers"]>();
  for (const [ref, [above, input, output, cacheRead, cacheWrite]] of PRICE_TIERS) {
    tiers.set(ref, [...(tiers.get(ref) ?? []), { above, input, output, cacheRead, cacheWrite }]);
  }
  const catalog = new Map<string, ModelSpec[]>();
  for (const section of CATALOG_SECTIONS) {
    const models = catalog.get(section.provider) ?? [];
    for (const [
      id,
      name,
      contextWindow,
      maxTokens,
      flags,
      input,
      output,
      cacheRead,
      cacheWrite,
    ] of section.models) {
      const tier = tiers.get(`${section.provider}/${id}`);
      models.push({
        id,
        name,
        api: section.api,
        contextWindow,
        maxTokens,
        reasoning: flags.includes("r"),
        images: flags.includes("i"),
        ...(flags.includes("e") ? { eagerToolInput: true } : {}),
        prices: { input, output, cacheRead, cacheWrite, ...(tier ? { tiers: tier } : {}) },
      });
    }
    catalog.set(section.provider, models);
  }
  return catalog;
}

const CATALOG = buildCatalog();

/** The catalog's models of one provider; empty for providers it does not know. */
export function catalogModels(provider: string): readonly ModelSpec[] {
  return CATALOG.get(provider) ?? [];
}

export type TokenCounts = Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite" | "cacheWrite1h">;

/**
 * Dollars for a call's tokens. `cacheWrite1h` is the part of `cacheWrite` kept for an hour, which Anthropic bills
 * at twice the input price instead of the cache-write price.
 */
export function costOf(prices: Prices, tokens: TokenCounts): Usage["cost"] {
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  let rates: Omit<Prices, "tiers"> = prices;
  let matched = -1;
  for (const tier of prices.tiers ?? []) {
    if (prompt > tier.above && tier.above > matched) {
      rates = tier;
      matched = tier.above;
    }
  }
  const longWrite = Math.min(tokens.cacheWrite1h ?? 0, tokens.cacheWrite);
  const shortWrite = tokens.cacheWrite - longWrite;
  const input = (rates.input * tokens.input) / 1e6;
  const output = (rates.output * tokens.output) / 1e6;
  const cacheRead = (rates.cacheRead * tokens.cacheRead) / 1e6;
  const cacheWrite = (rates.cacheWrite * shortWrite + rates.input * 2 * longWrite) / 1e6;
  return { input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite };
}
