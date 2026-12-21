/**
 * The completion review (ADR 0041 §5): before a turn with a finished plan ends, one model call compares the
 * owner's messages, word for word, with the plan and its proofs, and names what is missing. On the
 * conversation's own model it is a side turn on the conversation's cached prefix (ADR 0063): the conversation's
 * own request with the review asked for in one more user message, as a summary is, so the provider reads all
 * before it from its prompt cache. Another model has no cache of the conversation: it gets the brief alone,
 * under the instructions as its system prompt.
 * The loop (`engine.ts`) turns each gap into an open step and the turn goes on. A failed or garbled answer is
 * no gaps plus the reason; never a throw, as the advisor (`advisor.ts`).
 */
import type { Context, Llm } from "@vidar/llm";
import type { TodoItem } from "@vidar/protocol";

/** The first line of the review asked on the conversation: the agent is not to go on with the work. */
export const REVIEW_SIDE_TURN =
  "[Vidar] Completion review, not a message from the user. Do not call tools and do not go on with the work.";

/** What the review asks: the system prompt of a review on its own, else in front of its brief. */
export const REVIEW_INSTRUCTIONS = `Check, as a reviewer would, whether a coding agent finished what its owner asked. You do not act. You get the owner's messages for this piece of work word for word, the agent's final plan (each step with where it shows up, how it was to be checked, its status and its proof or reason) and the files it changed.

Answer with one JSON object and nothing else:
{"gaps": [{"kind": "missing" | "place" | "unproven", "text": "...", "step": 2}]}

- "missing": something the owner asked for that no step covers. "text" is the missing work, written as a short plan step.
- "place": the owner named a broad scope ("everywhere", "every page", "on the phone too", "all of them") and the plan covers fewer places than that. "text" is one place left out, written as a step. One gap per place.
- "unproven": a step marked done whose proof does not show what the step says: no test, picture, file or result behind it, a phone step proven only at desktop width, a proof about something else. "step" is its number, "text" says what proof is missing.
- Steps marked untried or dropped with a reason are not gaps: the owner sees them as unfinished.
- An empty list, {"gaps": []}, when the plan covers everything asked and the proofs hold. That is the usual answer. Never add work the owner did not ask for.
- Write "text" in the language of the owner's messages.`;

export type ReviewGapKind = "missing" | "place" | "unproven";

export interface ReviewGap {
  kind: ReviewGapKind;
  text: string;
  /** The step an unproven gap is about, from 1. */
  step?: number;
}

export interface ReviewRequest {
  llm: Llm;
  /** `provider/modelId` of the reviewing model. */
  model: string;
  sessionId: string;
  /** The account the conversation's latest call went to, so the review reads the same cache. */
  accountId?: string;
  /**
   * The conversation's request as its next call would send it: its system prompt, tools, messages, thinking
   * and cache settings. The review is sent as that request with one more user message. Undefined when the
   * reviewer is another model: the review is then a call of its own with the brief alone.
   */
  chat?: Context;
  /** The owner's messages since the work began (the message and what was sent while the agent worked). */
  asks: readonly string[];
  plan: readonly TodoItem[];
  /** Files the agent changed for these messages. */
  changed: readonly string[];
  signal: AbortSignal;
}

export interface ReviewResult {
  gaps: ReviewGap[];
  /** Why the review could not run; the gaps are then empty. */
  error?: string;
}

const ASK_CHARS = 6_000;
const STEP_CHARS = 600;
const MAX_FILES = 60;
const MAX_GAPS = 8;
const KINDS: Record<ReviewGapKind, true> = { missing: true, place: true, unproven: true };

const clip = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit)}… (${text.length - limit} more characters)`;

/** The review's brief: the owner's words, the plan and the files changed. */
export function reviewBrief({
  asks,
  plan,
  changed,
}: Pick<ReviewRequest, "asks" | "plan" | "changed">): string {
  const steps = plan.map((item, index) => {
    const lines = [`${index + 1}. [${item.status}] ${item.text}`];
    if (item.surfaces?.length) lines.push(`   surfaces: ${item.surfaces.join(", ")}`);
    if (item.check) lines.push(`   check: ${clip(item.check, STEP_CHARS)}`);
    if (item.proof) lines.push(`   proof: ${clip(item.proof, STEP_CHARS)}`);
    if (item.reason) lines.push(`   reason: ${clip(item.reason, STEP_CHARS)}`);
    return lines.join("\n");
  });
  const files = changed.slice(0, MAX_FILES);
  return [
    "## The owner's messages",
    ...asks.map((ask, index) => `### ${index + 1}\n${clip(ask, ASK_CHARS)}`),
    "## The agent's plan",
    ...steps,
    "## Files changed",
    files.length === 0 ? "(none)" : files.map((file) => `- ${file}`).join("\n"),
    ...(changed.length > files.length ? [`… and ${changed.length - files.length} more`] : []),
  ].join("\n\n");
}

/** The gaps in the agent's work; none when it is complete. Never throws. */
export async function reviewCompletion(request: ReviewRequest): Promise<ReviewResult> {
  const { llm, model, sessionId, accountId, chat, signal } = request;
  if (signal.aborted) return { gaps: [] };
  const { promise: aborted, resolve: wake } = Promise.withResolvers<undefined>();
  const onAbort = (): void => wake(undefined);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const call = llm.call({
      model,
      sessionId,
      signal,
      ...(accountId === undefined ? {} : { accountId }),
      context:
        chat === undefined
          ? {
              // A brief on a prompt of its own is sent once: a cache entry would be written and never read.
              cacheLifetime: "none",
              cacheKey: `${sessionId}:review`,
              systemPrompt: REVIEW_INSTRUCTIONS,
              messages: [{ role: "user", content: reviewBrief(request), timestamp: Date.now() }],
            }
          : {
              ...chat,
              messages: [
                ...chat.messages,
                {
                  role: "user",
                  content: `${REVIEW_SIDE_TURN}\n${REVIEW_INSTRUCTIONS}\n\n${reviewBrief(request)}`,
                  timestamp: Date.now(),
                },
              ],
            },
    });
    const message = await Promise.race([call.result(), aborted]);
    if (message === undefined || signal.aborted || message.stopReason === "aborted") return { gaps: [] };
    if (message.stopReason === "error")
      return { gaps: [], error: message.errorMessage ?? "the model call failed" };
    const answer = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
    const gaps = parseGaps(answer, request.plan.length);
    return gaps === undefined ? { gaps: [], error: "its answer was not the JSON asked for" } : { gaps };
  } catch (error) {
    if (signal.aborted) return { gaps: [] };
    return { gaps: [], error: error instanceof Error ? error.message : String(error) };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Reads the gaps out of the reviewer's text: fences and prose around the JSON are ignored, entries with an
 * unknown kind or no text are dropped, and an unproven gap needs a step the plan has. Undefined when the
 * answer holds no `{"gaps": [...]}` object.
 */
export function parseGaps(text: string, steps: number): ReviewGap[] | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
  const list = (parsed as { gaps?: unknown } | null)?.gaps;
  if (!Array.isArray(list)) return undefined;
  const gaps: ReviewGap[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const { kind, text: said, step } = entry as Record<string, unknown>;
    if (typeof kind !== "string" || !Object.hasOwn(KINDS, kind)) continue;
    if (typeof said !== "string" || said.trim() === "") continue;
    const number =
      typeof step === "number" && Number.isInteger(step) && step >= 1 && step <= steps ? step : undefined;
    if (kind === "unproven" && number === undefined) continue;
    gaps.push({
      kind: kind as ReviewGapKind,
      text: said.trim().slice(0, 500),
      ...(kind === "unproven" && number !== undefined ? { step: number } : {}),
    });
    if (gaps.length >= MAX_GAPS) break;
  }
  return gaps;
}
