/**
 * A subscription's plan windows read from the plan's own usage endpoint, the way Claude Code's `/usage` and
 * Codex's `/status` read them, so the windows are known without a model call and include use made outside
 * Vidar. Claude: `GET https://api.anthropic.com/api/oauth/usage` with the login's bearer token and the
 * `oauth-2025-04-20` beta, answering `limits[]` (kind `session`, `weekly_all`, `weekly_scoped`, `percent`
 * 0–100) or, from older servers, `five_hour` / `seven_day` / `seven_day_<model>` objects (`utilization`
 * 0–100). ChatGPT: `GET https://chatgpt.com/backend-api/wham/usage` with the ChatGPT account id from the
 * token's claims, answering `rate_limit.{primary,secondary}_window` (`used_percent`, `limit_window_seconds`,
 * `reset_at` in epoch seconds). A field the answer lacks is left out, never read as zero use.
 */
import type { OAuthCredential } from "./credentials.ts";
import type { ModelWindow, PlanQuota, PlanWindow } from "./quota.ts";

/** Each provider's plan usage endpoint; providers without one are absent. */
export const USAGE_URL: Partial<Record<string, string>> = {
  anthropic: "https://api.anthropic.com/api/oauth/usage",
  openai: "https://chatgpt.com/backend-api/wham/usage",
};

/** How long one usage read may take. */
const USAGE_TIMEOUT_MS = 15_000;

/** The endpoint refused: its status, and how long it asked to be left alone. */
export class UsageHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | undefined,
  ) {
    super(`The plan's usage endpoint answered HTTP ${status}`);
    this.name = "UsageHttpError";
  }
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

function instant(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

function window(minutes: number, used: number, resetAt: string | undefined): PlanWindow {
  return { minutes, usedPercent: Math.min(100, Math.max(0, used)), ...(resetAt ? { resetAt } : {}) };
}

/** `opus` or `Claude Opus` → `Opus`. */
function modelName(raw: string): string {
  const word = raw.replace(/^claude[\s_-]*/i, "").trim();
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function quota(at: Date, windows: PlanWindow[], modelWindows: ModelWindow[]): PlanQuota | undefined {
  if (windows.length === 0 && modelWindows.length === 0) return undefined;
  return { observedAt: at.toISOString(), windows, ...(modelWindows.length ? { modelWindows } : {}) };
}

/** Claude's answer as plan windows; undefined when it names none. */
export function claudeUsageQuota(payload: unknown, at: Date): PlanQuota | undefined {
  const data = object(payload);
  const windows: PlanWindow[] = [];
  const modelWindows: ModelWindow[] = [];
  const limits = Array.isArray(data?.limits) ? data.limits : [];
  for (const item of limits) {
    const limit = object(item);
    const used = finite(limit?.percent);
    if (!limit || used === undefined) continue;
    const resetAt = instant(limit.resets_at);
    if (limit.kind === "session") windows.push(window(300, used, resetAt));
    else if (limit.kind === "weekly_all") windows.push(window(10_080, used, resetAt));
    else if (limit.kind === "weekly_scoped") {
      const name = object(object(limit.scope)?.model)?.display_name;
      if (typeof name === "string" && name.trim())
        modelWindows.push({ ...window(10_080, used, resetAt), model: modelName(name) });
    }
  }
  if (limits.length === 0) {
    for (const [key, value] of Object.entries(data ?? {})) {
      const used = finite(object(value)?.utilization);
      if (used === undefined) continue;
      const resetAt = instant(object(value)?.resets_at);
      if (key === "five_hour") windows.push(window(300, used, resetAt));
      else if (key === "seven_day") windows.push(window(10_080, used, resetAt));
      // Other `seven_day_*` entries (OAuth apps, overage, internal names) are not a model's limit.
      else if (key === "seven_day_opus" || key === "seven_day_sonnet")
        modelWindows.push({ ...window(10_080, used, resetAt), model: modelName(key.slice(10)) });
    }
  }
  return quota(at, windows.slice(0, 2), modelWindows.slice(0, 4));
}

/** ChatGPT's answer as plan windows; undefined when it names none. */
export function codexUsageQuota(payload: unknown, at: Date): PlanQuota | undefined {
  const limits = object(object(payload)?.rate_limit);
  const windows: PlanWindow[] = [];
  for (const slot of ["primary_window", "secondary_window"]) {
    const entry = object(limits?.[slot]);
    const used = finite(entry?.used_percent);
    const seconds = finite(entry?.limit_window_seconds);
    if (!entry || used === undefined || !seconds || seconds < 60) continue;
    const reset = finite(entry.reset_at);
    const after = finite(entry.reset_after_seconds);
    const resetAt =
      reset !== undefined
        ? new Date(reset * 1000).toISOString()
        : after !== undefined
          ? new Date(at.getTime() + after * 1000).toISOString()
          : undefined;
    windows.push(window(Math.round(seconds / 60), used, resetAt));
  }
  return quota(at, windows, []);
}

/** The ChatGPT account id in an access token's claims; undefined when the token says none. */
function chatgptAccountId(token: string): string | undefined {
  const claims = token.split(".")[1];
  if (!claims) return undefined;
  try {
    const auth = object(
      object(JSON.parse(Buffer.from(claims, "base64url").toString("utf8")))?.["https://api.openai.com/auth"],
    );
    const id = auth?.chatgpt_account_id ?? auth?.account_id;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}

function retryAfterMs(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  const wait = Date.parse(value) - now;
  return Number.isFinite(wait) && wait > 0 ? wait : undefined;
}

/**
 * Reads a subscription login's plan windows. Undefined for a provider without a usage endpoint or an answer
 * without windows; throws `UsageHttpError` when the endpoint refuses.
 */
export async function readPlanUsage(
  provider: string,
  credential: OAuthCredential,
  fetchFn: typeof fetch,
  signal: AbortSignal,
  at = new Date(),
): Promise<PlanQuota | undefined> {
  const url = USAGE_URL[provider];
  if (url === undefined) return undefined;
  let headers: Record<string, string>;
  if (provider === "anthropic") {
    headers = {
      authorization: `Bearer ${credential.access}`,
      "anthropic-beta": "oauth-2025-04-20",
      accept: "application/json",
    };
  } else {
    const account = chatgptAccountId(credential.access);
    headers = {
      authorization: `Bearer ${credential.access}`,
      accept: "application/json",
      ...(account ? { "chatgpt-account-id": account } : {}),
    };
  }
  const response = await fetchFn(url, {
    headers,
    // A redirect is a sign-in wall; the bearer token must not follow it.
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(USAGE_TIMEOUT_MS)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new UsageHttpError(response.status, retryAfterMs(response.headers.get("retry-after"), Date.now()));
  }
  const payload: unknown = await response.json();
  return provider === "anthropic" ? claudeUsageQuota(payload, at) : codexUsageQuota(payload, at);
}
