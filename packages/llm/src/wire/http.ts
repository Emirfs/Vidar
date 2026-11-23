/**
 * Sending a streaming request: retries on short-lived failures before anything streamed, and turns HTTP errors
 * into text that keeps the status, the provider's own message and any wait the server asked for, so
 * `failures.ts` can tell limits, overload and auth problems apart.
 */

/** A request the provider refused or that never reached it; `message` is what the user and `failures.ts` see. */
export class ProviderError extends Error {}

export interface SendOptions {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
  /**
   * The longest server-requested wait to sit out before retrying. Longer waits fail at once, so the call can move
   * to another account. 0 disables retries of rate limits.
   */
  maxRetryDelayMs: number;
  observeHeaders?(headers: Headers): void;
  disallowRedirects?: boolean;
}

const MAX_RETRIES = 2;
const BACKOFF_MS = 1000;
/** Load and gateway failures that usually pass within seconds. */
const TRANSIENT_STATUS = new Set([500, 502, 503, 504, 529]);

/** The wait a response asks for, from `retry-after` (seconds or a date) or Anthropic's plan-limit reset time. */
export function requestedWaitMs(headers: Headers, now = Date.now()): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  const reset = Number(headers.get("anthropic-ratelimit-unified-reset"));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - now);
  return undefined;
}

/** `429 Too Many Requests {"error":…} [the server asked to wait 30s]`, the form `failures.ts` reads. */
async function errorText(response: Response): Promise<string> {
  const body = (await response.text().catch(() => "")).trim();
  const wait = requestedWaitMs(response.headers);
  const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
  const hint = wait === undefined ? "" : ` [the server asked to wait ${Math.ceil(wait / 1000)}s]`;
  return `${status}${body ? ` ${body.slice(0, 2000)}` : ""}${hint}`;
}

/** Waits `ms`, or rejects with the signal's reason as soon as it aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  if (signal.aborted) {
    reject(signal.reason);
    return promise;
  }
  const timer = setTimeout(() => {
    signal.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    reject(signal.reason);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  return promise;
}

/** POSTs JSON and returns the streaming response, or throws `ProviderError` (or the abort reason). */
export async function send(options: SendOptions): Promise<Response> {
  const body = JSON.stringify(options.body);
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(options.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...options.headers },
        body,
        signal: options.signal,
        redirect: options.disallowRedirects ? "manual" : "follow",
      });
    } catch (error) {
      if (options.signal.aborted) throw error;
      const text = `Could not reach ${new URL(options.url).host}: ${error instanceof Error ? error.message : String(error)}`;
      if (attempt >= MAX_RETRIES) throw new ProviderError(text);
      await sleep(BACKOFF_MS * 2 ** attempt, options.signal);
      continue;
    }
    if (response.ok || response.status === 429) options.observeHeaders?.(response.headers);
    if (response.ok) return response;

    const retryable =
      TRANSIENT_STATUS.has(response.status) || (response.status === 429 && options.maxRetryDelayMs > 0);
    const wait = requestedWaitMs(response.headers) ?? BACKOFF_MS * 2 ** attempt;
    if (!retryable || attempt >= MAX_RETRIES || wait > options.maxRetryDelayMs) {
      throw new ProviderError(await errorText(response));
    }
    await response.body?.cancel();
    await sleep(wait, options.signal);
  }
}
