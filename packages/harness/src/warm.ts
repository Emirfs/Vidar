/**
 * Keeping a conversation's prompt cache warm (ADR 0028), as omp's cache warming does. The provider keeps the
 * cached beginning of the latest request for a while (Anthropic: 5 minutes, or an hour for a Claude
 * subscription; OpenAI GPT-5.6 and later: at least 30 minutes, ADR 0057). Sent again shortly before that runs
 * out, with no answer asked for, the same request reads the cache, which restarts its lifetime at the price
 * of a cache read. Without it, a message after the entry expired has the whole conversation written into the
 * cache again.
 */
import type { Context, Usage } from "@vidar/llm";

export const SHORT_TTL_MS = 5 * 60_000;
export const LONG_TTL_MS = 60 * 60_000;
/** A conversation must have waited this long before it is compacted while idle: a short pause never is. */
export const IDLE_MIN_MS = 2 * 60_000;

/** The main agent's latest real request, as the provider's cache holds it. */
export interface CachedRequest {
  context: Context;
  /** `provider/modelId` that answered it: caches belong to one model. */
  model: string;
  /** The account that answered it: caches belong to one account. */
  accountId?: string;
  /** When it (or its latest refresh) was sent: the cache entry's lifetime counts from there. */
  sentAt: number;
  /** Its prompt tokens, cached or not. */
  promptTokens: number;
  /** Lifetime of its cache entry. */
  ttlMs: number;
  /** Dollars per token of reading and of writing the cache, when the usage showed them. */
  readPrice?: number;
  writePrice?: number;
}

/** What a call's usage says about its cache entry's lifetime; `previous` when it wrote and read nothing. */
export function ttlOf(usage: Usage, previous: number): number {
  // A provider that documents its lifetime says so (`cacheTtlMs`); a read renews it as a write does.
  if (usage.cacheTtlMs !== undefined && usage.cacheWrite + usage.cacheRead > 0) return usage.cacheTtlMs;
  if ((usage.cacheWrite1h ?? 0) > 0) return LONG_TTL_MS;
  if (usage.cacheWrite > 0) return SHORT_TTL_MS;
  return previous;
}

/** Price per token of reading and of writing the cache, as far as this usage shows them. */
export function pricesOf(usage: Usage): { readPrice?: number; writePrice?: number } {
  return {
    ...(usage.cacheRead > 0 && usage.cost.cacheRead > 0
      ? { readPrice: usage.cost.cacheRead / usage.cacheRead }
      : {}),
    ...(usage.cacheWrite > 0 && usage.cost.cacheWrite > 0
      ? { writePrice: usage.cost.cacheWrite / usage.cacheWrite }
      : {}),
  };
}

/** When the entry must be refreshed: at 90 % of its lifetime, and at least ten seconds before it ends. */
export function refreshAt(request: CachedRequest): number {
  return request.sentAt + Math.min(request.ttlMs * 0.9, request.ttlMs - 10_000);
}

/**
 * How many refreshes in a row are worth paying for: past the point where they cost more than writing the
 * conversation into the cache once again, letting it expire is cheaper. Unlimited when prices are unknown.
 */
export function refreshesWorthIt(request: CachedRequest): number {
  const { readPrice, writePrice } = request;
  if (readPrice === undefined || writePrice === undefined || readPrice <= 0) return Number.POSITIVE_INFINITY;
  return Math.floor(writePrice / readPrice);
}
