import type { AssistantMessage } from "./messages.ts";

/** Why an account could not serve a call, when that is a property of the account rather than of the request. */
export type AccountFailure =
  | { kind: "limit"; reason: string; retryAfterMs: number }
  | { kind: "auth"; reason: string };

const MINUTE = 60_000;
export const DEFAULT_LIMIT_MS = 15 * MINUTE;
export const OVERLOAD_LIMIT_MS = 5 * MINUTE;

/**
 * HTTP auth failures (401 and the providers' wording), plus the texts of `LoginProblem` (credentials.ts) for a
 * missing credential or a failed refresh.
 */
const AUTH_PATTERN =
  /OAuth refresh failed|No stored credential|login expired and cannot be refreshed|(?<![a-z0-9])401(?![a-z0-9])|authentication_error|invalid.?(?:x-)?api.?key|incorrect api key|api key not valid/i;

/** Account-scoped limits: HTTP 429 and the quota/usage-limit wording providers use. */
const LIMIT_PATTERN =
  /(?<![a-z0-9])429(?![a-z0-9])|rate.?limit|too many requests|usage.?limit|quota|resource.?exhausted|insufficient_quota|out of budget|billing|"code"\s*:\s*"?1308(?![0-9])/i;

/** Provider-wide transient load: worth moving on, but it clears quickly. */
const OVERLOAD_PATTERN =
  /overloaded|server_busy|servers are currently busy|high demand|at capacity|(?<![a-z0-9])(?:503|529)(?![a-z0-9])|service.?(?:is.?)?(?:temporarily.?)?unavailable/i;

/**
 * The providers' ways of saying the request does not fit the model's context window (the list pi settled,
 * `packages/ai/src/utils/overflow.ts`): Anthropic, Bedrock, OpenAI, Google, xAI, Groq, OpenRouter,
 * llama.cpp, LM Studio, MiniMax, Kimi and the generic codes.
 */
const OVERFLOW_PATTERN =
  /prompt is too long|input is too long for requested model|exceeds the context window|input token count.*exceeds the maximum|maximum prompt length is \d+|reduce the length of the messages|maximum context length|exceeds the available context size|greater than the context length|context window exceeds limit|exceeded model token limit|context[_ ]length[_ ]exceeded|request_too_large|too many tokens|token limit exceeded/i;

/** Rate limits count tokens too ("tokens per minute"): they are never an overflow. */
const RATE_PATTERN = /(?<![a-z0-9])429(?![a-z0-9])|rate.?limit|too many requests|per minute/i;

/** The request was refused for being too long for the model's context: shortening it, not retrying, helps. */
export function isContextOverflow(errorText: string): boolean {
  return OVERFLOW_PATTERN.test(errorText) && !RATE_PATTERN.test(errorText);
}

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

/** The wait a provider asked for: the hint `wire/http.ts` adds from response headers, or the providers' own text. */
export function retryAfterMs(text: string, now: number): number | undefined {
  const serverAsked = /the server asked to wait (\d+)s/i.exec(text);
  if (serverAsked) return Number(serverAsked[1]) * 1000;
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
