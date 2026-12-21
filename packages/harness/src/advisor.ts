/**
 * The advisor (F10): a second model that reads the end of the conversation and the calls the agent is
 * about to make, and answers with findings for the run's timeline. One model call per check, no tools.
 * It only advises: the engine decides what a finding does (a `blocker` on a call makes it wait for the
 * user). A failed or garbled answer is no advice plus the reason, which the engine reports; never a throw.
 */
import type { Message, ToolCall } from "@vidar/llm";
import type { Advice, AdviceLevel, AdviceRequest } from "./turn.ts";

export const ADVISOR_SYSTEM_PROMPT = `You are the advisor of a coding agent. You do not act and you have no tools. You read the end of the agent's conversation with the user and the tool calls the agent is about to make, and you judge whether those calls serve the user's request safely.

Answer with one JSON object and nothing else:
{"advice": [{"level": "nit" | "concern" | "blocker", "text": "...", "callId": "..."}]}

- An empty list, {"advice": []}, when everything is fine. That is the usual answer; say nothing for the sake of saying something.
- "blocker" only for a call likely to cause damage: deleting or overwriting work the user did not ask to lose, data loss, a security problem (leaking secrets, weakening protection, running untrusted code), or a change clearly against what the user asked for.
- "concern" for a likely mistake or a risky step the user should know about.
- "nit" for a small improvement.
- "text": one or two plain sentences addressed to the user: what is wrong and why.
- "callId": the id of the pending call the finding is about; leave it out when it is about the agent's course in general.
- The most important finding first.`;

/** The conversation's last messages the advisor reads; older ones rarely change the judgement. */
const TAIL_MESSAGES = 12;
const MESSAGE_CHARS = 1_500;
const TOOL_OUTPUT_CHARS = 600;
const REQUEST_CHARS = 4_000;
const ARGUMENT_CHARS = 2_000;

const LEVELS: Record<AdviceLevel, true> = { nit: true, concern: true, blocker: true };

/** The advisor's findings; `error` says why it could not review (the findings are then empty). */
export interface AdvisorResult {
  advice: Advice[];
  error?: string;
}

/**
 * The advisor's findings on `request.calls`; no advice when all is fine. A failed call or an unreadable
 * answer comes back with `error`; an aborted one with neither (the turn is stopping). Never throws.
 */
export async function advise(request: AdviceRequest): Promise<AdvisorResult> {
  const { llm, model, sessionId, signal } = request;
  if (signal.aborted) return { advice: [] };
  const { promise: aborted, resolve: wake } = Promise.withResolvers<undefined>();
  const onAbort = (): void => wake(undefined);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const call = llm.call({
      model,
      sessionId,
      signal,
      context: {
        // Each brief is new: a cache entry would be written and never read.
        cacheLifetime: "none",
        // Its prompt shares nothing with the chat's: its own prompt-cache key keeps it off the chat's cache.
        cacheKey: `${sessionId}:advisor`,
        systemPrompt: ADVISOR_SYSTEM_PROMPT,
        messages: [{ role: "user", content: brief(request), timestamp: Date.now() }],
      },
    });
    // The abort wins even if the provider ignores the signal, so the run never waits on the advisor.
    const message = await Promise.race([call.result(), aborted]);
    if (message === undefined || signal.aborted || message.stopReason === "aborted") return { advice: [] };
    if (message.stopReason === "error") {
      return { advice: [], error: message.errorMessage ?? "the model call failed" };
    }
    const answer = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
    const advice = parseAdvice(answer, request.calls);
    return advice === undefined ? { advice: [], error: "its answer was not the JSON asked for" } : { advice };
  } catch (error) {
    if (signal.aborted) return { advice: [] };
    return { advice: [], error: error instanceof Error ? error.message : String(error) };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** The advisor's one user message: the request, the conversation's tail and the pending calls. */
function brief({ messages, calls }: AdviceRequest): string {
  const lastUser = messages.findLast((m) => m.role === "user");
  const tail = messages.slice(-TAIL_MESSAGES);
  const parts = [
    "## The user's last request",
    lastUser ? clip(userText(lastUser), REQUEST_CHARS) : "(none)",
    `## The conversation's last ${tail.length} messages`,
    ...tail.map(describe),
    "## Calls about to run",
    ...calls.map((c) => `- id ${c.id}: ${c.name} ${clip(JSON.stringify(c.arguments), ARGUMENT_CHARS)}`),
  ];
  return parts.join("\n\n");
}

function describe(message: Message): string {
  switch (message.role) {
    case "user":
      return `[user] ${clip(userText(message), MESSAGE_CHARS)}`;
    case "assistant": {
      const lines = message.content.flatMap((block) => {
        if (block.type === "text") return block.text.trim() === "" ? [] : [clip(block.text, MESSAGE_CHARS)];
        if (block.type === "toolCall")
          return [`(call ${block.name} ${clip(JSON.stringify(block.arguments), TOOL_OUTPUT_CHARS)})`];
        if (block.type === "compaction" && block.summary !== "") return [clip(block.summary, MESSAGE_CHARS)];
        return [];
      });
      return `[agent] ${lines.join("\n") || "(no text)"}`;
    }
    case "toolResult": {
      const text = message.content.map((b) => (b.type === "text" ? b.text : "[image]")).join("\n");
      return `[${message.toolName} ${message.isError ? "failed" : "result"}] ${clip(text, TOOL_OUTPUT_CHARS)}`;
    }
  }
}

function userText(message: Extract<Message, { role: "user" }>): string {
  if (typeof message.content === "string") return message.content;
  return message.content.map((b) => (b.type === "text" ? b.text : "[image]")).join("\n");
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}… (${text.length - limit} more characters)`;
}

/**
 * Reads the findings out of the advisor's text: code fences and prose around the JSON object are ignored,
 * entries with an unknown level or no text are dropped, and a callId survives only if it names a pending
 * call. Undefined when the answer holds no `{"advice": [...]}` object at all.
 */
function parseAdvice(text: string, calls: readonly ToolCall[]): Advice[] | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
  const list = (parsed as { advice?: unknown } | null)?.advice;
  if (!Array.isArray(list)) return undefined;
  const ids = new Set(calls.map((c) => c.id));
  const advice: Advice[] = [];
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const { level, text: said, callId } = entry as Record<string, unknown>;
    if (typeof level !== "string" || !Object.hasOwn(LEVELS, level)) continue;
    if (typeof said !== "string" || said.trim() === "") continue;
    advice.push({
      level: level as AdviceLevel,
      text: said.trim(),
      ...(typeof callId === "string" && ids.has(callId) ? { callId } : {}),
    });
  }
  return advice;
}
