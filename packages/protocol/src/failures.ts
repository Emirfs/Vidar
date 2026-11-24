import { z } from "zod";

/** Why a run or a chat turn failed, grouped the way the user fixes it (Multica's classes, own wording). */
export const FailureClass = z.enum(["auth", "limit", "timeout", "provider", "runtime", "agent", "other"]);
export type FailureClass = z.infer<typeof FailureClass>;

/** The usual fix, shown next to the class. */
export const FAILURE_FIX: Record<FailureClass, string> = {
  auth: "Sign in to the account again, or check its API key.",
  limit: "Wait for the limit to reset, or add another account for this provider.",
  timeout: "Try again; if it keeps timing out, split the task or pick a faster model.",
  provider: "The provider had trouble; try again shortly or switch the model.",
  runtime: "The engine or its process failed; check that it is installed and runs on its own.",
  agent: "The agent stopped on its own (a limit of calls or a refusal); send a follow-up to let it continue.",
  other: "See the message; send a follow-up to try again.",
};

/** Classes worth one automatic retry: they clear by themselves. */
export const TRANSIENT_FAILURES: Record<FailureClass, boolean> = {
  auth: false,
  limit: false,
  timeout: true,
  provider: true,
  runtime: false,
  agent: false,
  other: false,
};

const PATTERNS: [FailureClass, RegExp][] = [
  // packages/llm's text when every account of a provider is limited or signed out; it quotes the last
  // account's error, which must not decide the class.
  ["limit", /No .+ account (?:could take this request|is usable right now)/],
  [
    "auth",
    /OAuth refresh failed|No stored credential|login expired|(?<![a-z0-9])401(?![a-z0-9])|unauthori[sz]ed|authentication|invalid.?(?:x-)?api.?key|incorrect api key|api key not valid|needs? (?:a )?login/i,
  ],
  [
    "limit",
    /(?<![a-z0-9])429(?![a-z0-9])|rate.?limit|too many requests|usage.?limit|quota|resource.?exhausted|insufficient_quota|out of budget|budget|billing/i,
  ],
  [
    "timeout",
    /timed? ?out|timeout|deadline exceeded|ETIMEDOUT|ECONNRESET|socket hang up|network error|fetch failed/i,
  ],
  [
    "provider",
    /overloaded|server_busy|high demand|at capacity|(?<![a-z0-9])(?:500|502|503|504|529)(?![a-z0-9])|service.?(?:is.?)?(?:temporarily.?)?unavailable|internal server error|bad gateway/i,
  ],
  ["agent", /output limit|refus|The agent stopped|without an answer|is not a model reference|needs a model/i],
  [
    "runtime",
    /ENOENT|spawn|exited with code|process (?:exited|crashed|died)|not installed|command not found|cannot find module|EPERM|EACCES|engine .* (?:failed|not available)/i,
  ],
];

/** Classifies a failure message; the first matching class wins, so the order above is the priority. */
export function classifyFailure(message: string): FailureClass {
  for (const [kind, pattern] of PATTERNS) if (pattern.test(message)) return kind;
  return "other";
}

/** A failed run's last failure as clients show it. `retries` counts the automatic retries of that turn. */
export const RunFailure = z.object({
  class: FailureClass,
  message: z.string(),
  retries: z.number().int().nonnegative(),
});
export type RunFailure = z.infer<typeof RunFailure>;
