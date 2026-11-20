import type { AssistantMessage } from "@earendil-works/pi-ai";

/** Why an account could not serve a call, when that is a property of the account rather than of the request. */
export type AccountFailure =
  | { kind: "limit"; reason: string; retryAfterMs: number }
  | { kind: "auth"; reason: string };

const MINUTE = 60_000;
export const DEFAULT_LIMIT_MS = 15 * MINUTE;
export const OVERLOAD_LIMIT_MS = 5 * MINUTE;

/** pi-ai surfaces collection-level auth failures as stream errors with these `ModelsError` texts, HTTP auth as 401. */
const AUTH_PATTERN =
  /OAuth refresh failed|OAuth auth derivation failed|OAuth refresh returned a token|Provider is not configured|API key auth failed|(?<![a-z0-9])401(?![a-z0-9])|authentication_error|invalid.?(?:x-)?api.?key|incorrect api key|api key not valid/i;

/** Account-scoped limits: HTTP 429 and the quota/usage-limit wording pi-ai and providers use. */
const LIMIT_PATTERN =
  /(?<![a-z0-9])429(?![a-z0-9])|rate.?limit|too many requests|usage.?limit|quota|resource.?exhausted|insufficient_quota|out of budget|billing|Server requested \d+s retry delay|"code"\s*:\s*"?1308(?![0-9])/i;

/** Provider-wide transient load: worth moving on, but it clears quickly. */
const OVERLOAD_PATTERN =
  /overloaded|server_busy|servers are currently busy|high demand|at capacity|(?<![a-z0-9])(?:503|529)(?![a-z0-9])|service.?(?:is.?)?(?:temporarily.?)?unavailable/i;

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: MINUTE, h: 60 * MINUTE };

/** Parses Go-style durations ("1h2m", "6m0s", "20.5s", "500ms") into milliseconds. */
function parseDuration(text: string): number | undefined {
  let total = 0;
  let matched = false;
  for (const part of text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    total += Number(part[1]) * (UNIT_MS[part[2] ?? ""] ?? 0);
    matched = true;
  }
  return matched ? total : undefined;
}

/** The wait a provider asked for, from the forms pi-ai and providers put into error text. */
export function retryAfterMs(text: string, now: number): number | undefined {
  const serverRequested = /Server requested (\d+)s retry delay/i.exec(text);
  if (serverRequested) return Number(serverRequested[1]) * 1000;
  const resetsAt = /"resets_at"\s*:\s*(\d{10})(?!\d)/.exec(text);
  if (resetsAt) return Math.max(0, Number(resetsAt[1]) * 1000 - now);
  const approxMinutes = /try again in ~(\d+) min/i.exec(text);
  if (approxMinutes) return Number(approxMinutes[1]) * MINUTE;
  const retryDelay = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(text);
  if (retryDelay) return Number(retryDelay[1]) * 1000;
  const spoken = /(?:try again|retry) in ((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)\b/i.exec(text);
  if (spoken?.[1]) return parseDuration(spoken[1]);
  const words = /(?:try again|retry) in (\d+(?:\.\d+)?) ?(seconds?|minutes?|hours?)/i.exec(text);
  if (words?.[2]) {
    const unit = words[2].toLowerCase().startsWith("h")
      ? 60 * MINUTE
      : words[2].startsWith("m")
        ? MINUTE
        : 1000;
    return Number(words[1]) * unit;
  }
  return undefined;
}

/** Classifies a failed attempt; undefined means the failure belongs to the request, so switching would not help. */
export function classifyFailure(message: AssistantMessage, now: number): AccountFailure | undefined {
  if (message.stopReason !== "error") return undefined;
  const text = message.errorMessage ?? "";
  if (AUTH_PATTERN.test(text)) return { kind: "auth", reason: "the login no longer works" };
  if (LIMIT_PATTERN.test(text)) {
    return {
      kind: "limit",
      reason: "hit its usage limit",
      retryAfterMs: retryAfterMs(text, now) ?? DEFAULT_LIMIT_MS,
    };
  }
  if (OVERLOAD_PATTERN.test(text)) {
    return {
      kind: "limit",
      reason: "is overloaded",
      retryAfterMs: retryAfterMs(text, now) ?? OVERLOAD_LIMIT_MS,
    };
  }
  return undefined;
}
