/**
 * Context compaction: when a conversation nears the model's context window, its older part is replaced
 * by a structured summary: the provider's own compaction where it offers one (ADR 0066), else one the model
 * writes as text. The cut always falls right before a user or assistant message, so a tool call and its
 * result are never separated.
 */
import {
  type AssistantMessage,
  estimateMessageTokens,
  type Message,
  type Usage,
  type UserMessage,
} from "@vidar/llm";

/**
 * A summary of the older part: the text the model wrote, or the provider's answer to a compaction request,
 * which holds its `compaction` block alone.
 */
export type Summary = string | AssistantMessage;

/** What a summary says in readable text; empty for a compaction the provider encrypts (OpenAI). */
export function summaryText(summary: Summary): string {
  if (typeof summary === "string") return summary;
  return summary.content.flatMap((block) => (block.type === "compaction" ? [block.summary] : [])).join("\n");
}

/** Used when the model list does not say how large the model's context is. */
export const DEFAULT_CONTEXT_WINDOW = 128_000;
/** Share of the context window the prompt may fill before the next call compacts. */
export const COMPACT_AT = 0.75;
/** Share of the context window the newest messages may keep verbatim after compaction. */
export const KEEP_SHARE = 0.25;
/**
 * The compaction threshold never passes this many tokens (omp's ceiling): on a 1M-token window 75 % would let
 * every call carry 750k tokens before anything happens.
 */
export const COMPACT_CEILING_TOKENS = 690_000;
/**
 * A conversation this large is compacted while it waits, just before its prompt cache would expire (omp's
 * idle compaction): the summary then reads the cached conversation cheaply, and the next message starts small
 * instead of writing the whole conversation into the cache again.
 */
export const IDLE_COMPACT_TOKENS = 200_000;
/**
 * Share of the compaction threshold past which the main agent's summary is prepared in the background, so
 * the turn does not wait for it at the threshold. The lead (20 % of the threshold) has to cover the tokens a
 * turn adds while the summary's two calls run. TEMPORARY: a guess, not measured. To measure it, take from real
 * timelines (`timingOf`, `usage` events) how long a summary's calls take and how many prompt tokens the main
 * agent's calls add per second meanwhile; the lead is their product with some margin.
 */
export const PREPARE_AT = 0.8;

/** Prompt tokens past which the next call compacts first. */
export function compactThreshold(window: number): number {
  return Math.min(COMPACT_AT * window, COMPACT_CEILING_TOKENS);
}

/** Tokens the newest messages keep verbatim after compaction: a third of the threshold (25 % of the window). */
export function keepTokens(window: number): number {
  return (compactThreshold(window) * KEEP_SHARE) / COMPACT_AT;
}
const TOOL_RESULT_CHARS = 2_000;
const TOOL_ARGUMENTS_CHARS = 500;

/** Tokens the call's prompt used: everything it read, cached or not. */
export function promptTokens(usage: Usage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

/** Rough tokens of a whole conversation, for when no model call has reported the real number yet. */
export function estimateConversationTokens(messages: readonly Message[]): number {
  return messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
}

/**
 * Index of the first message to keep: the earliest boundary whose tail fits in `keepTokens`, or the latest
 * boundary when even the last exchange is larger. Undefined when nothing could be summarised.
 */
export function compactionCut(messages: readonly Message[], keepTokens: number): number | undefined {
  let tail = 0;
  let cut: number | undefined;
  for (let index = messages.length - 1; index >= 1; index--) {
    const message = messages[index] as Message;
    tail += estimateMessageTokens(message);
    // A tool result belongs to the assistant message before it; cutting here would orphan it.
    if (message.role === "toolResult") continue;
    if (tail > keepTokens && cut !== undefined) break;
    cut = index;
  }
  return cut;
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}… [${text.length - limit} more characters]`;
}

function userText(message: UserMessage): string {
  return typeof message.content === "string"
    ? message.content
    : message.content.map((block) => (block.type === "text" ? block.text : "[image]")).join("\n");
}

/** The older messages as plain text for the summary call; long tool output is clipped. */
export function transcript(messages: readonly Message[], maxChars: number): string {
  const parts = messages.map((message) => {
    switch (message.role) {
      case "user":
        return `### User\n${userText(message)}`;
      case "assistant":
        return `### Assistant\n${message.content
          .flatMap((block) => {
            if (block.type === "text") return [block.text];
            if (block.type === "compaction") return block.summary ? [block.summary] : [];
            if (block.type === "toolCall")
              return [`[calls ${block.name} ${clip(JSON.stringify(block.arguments), TOOL_ARGUMENTS_CHARS)}]`];
            return [];
          })
          .join("\n")}`;
      case "toolResult":
        return `### Result of ${message.toolName}${message.isError ? " (error)" : ""}\n${clip(
          message.content.map((block) => (block.type === "text" ? block.text : "[image]")).join("\n"),
          TOOL_RESULT_CHARS,
        )}`;
    }
    return "";
  });
  const text = parts.join("\n\n");
  if (text.length <= maxChars) return text;
  // The start holds the original request, the end the latest state: keep both, drop the middle.
  const head = Math.floor(maxChars * 0.2);
  return `${text.slice(0, head)}\n\n[… ${text.length - maxChars} characters left out …]\n\n${text.slice(-(maxChars - head))}`;
}

export const SUMMARY_SYSTEM_PROMPT = [
  "You compress the earlier part of a coding agent's session into a summary that replaces it. The agent continues from your summary alone, so keep everything it needs and drop the rest.",
  "Write Markdown with exactly these sections:",
  "## Goal — what the user wants overall, in their words where it matters.",
  "## Instructions and preferences — rules and wishes the user stated.",
  "## Done so far — what was completed, with file paths.",
  "## Files and facts — paths, names, commands, error messages and findings that will be needed again.",
  "## Decisions — what was decided and why.",
  "## Open work — what remains, the next step first.",
  "Be specific and short. Never invent anything that is not in the transcript.",
  "Copy paths, names, commands, identifiers, numbers and error messages exactly as they appear; never paraphrase or complete them from memory.",
  "Keep what is still open apart from what is done, and a decision apart from an idea that was only discussed. When the transcript leaves something unclear, write that it is unclear instead of guessing.",
].join("\n");

/**
 * The second pass of a summary written on the conversation's cached prefix: the model checks its draft
 * against the conversation it can still read and returns the corrected summary.
 */
export const SUMMARY_REVIEW_REQUEST = [
  "[Vidar] Context maintenance, not a message from the user. Do not call tools.",
  "Check the summary you just wrote against the conversation above, line by line:",
  "- remove or correct every statement the conversation does not support;",
  "- add what the agent will need that is missing: the user's instructions, decisions, exact paths, commands, numbers and error messages, the next step;",
  "- keep the same sections and the same part of the conversation.",
  "Answer with the corrected summary only.",
].join("\n");

/**
 * The summary prompt a provider's own compaction gets in place of its default one (Anthropic's `instructions`),
 * so the summary has the same sections as one the model writes as text.
 */
export const REMOTE_SUMMARY_INSTRUCTIONS = [
  SUMMARY_SYSTEM_PROMPT,
  "Do not call tools. Answer with the summary only.",
].join("\n");

export function summaryRequest(older: string): string {
  return `<transcript>\n${older}\n</transcript>\n\nWrite the summary of this transcript now.`;
}

/** How a message is pointed at in a summary request: its role and how it begins. */
function markerOf(message: Message): string {
  if (message.role === "user") return `your user's message that begins: «${userText(message).slice(0, 200)}»`;
  if (message.role === "assistant") {
    const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(" ");
    if (text.trim() !== "") return `your own message that begins: «${text.trim().slice(0, 200)}»`;
    const call = message.content.find((block) => block.type === "toolCall");
    if (call?.type === "toolCall")
      return `your own message that calls ${call.name} ${JSON.stringify(call.arguments).slice(0, 160)}`;
  }
  return "the most recent messages";
}

/**
 * The summary request sent as the next message of the conversation itself, so the provider reads the whole
 * conversation from its prompt cache instead of a transcript at full price (omp's side request). `kept` is
 * the first message that stays word for word.
 */
export function prefixSummaryRequest(kept: Message | undefined): string {
  return [
    "[Vidar] Context maintenance, not a message from the user. Do not call tools and do not go on with the work.",
    `Everything in this conversation before ${kept === undefined ? "this message" : markerOf(kept)} is about to be replaced by a summary you write now; that message and the ones after it stay word for word. Summarise only the part before it.`,
    "",
    SUMMARY_SYSTEM_PROMPT,
  ].join("\n");
}

/**
 * The messages that replace the conversation: the summary first, then the kept messages. When the kept
 * part starts with a user message the summary joins it, so user and assistant messages still alternate.
 * A provider's compaction goes first on its own, as its documentation requires; what keeps the compaction
 * lossless then follows it in the first user message.
 */
export function compactedMessages(
  summary: Summary,
  older: readonly Message[],
  kept: readonly Message[],
  plan: string | undefined,
  notes?: string,
  /**
   * What keeps the compaction lossless (ADR 0028): the archive id of `older`, terms the summary missed, terms
   * it named that the conversation does not contain, the user's own words.
   */
  lossless: {
    archiveId?: string;
    terms?: readonly string[];
    unsupported?: readonly string[];
    userWords?: readonly string[];
    /** The fixed memory block (`pinnedBlock`), which the replaced first message carried. */
    pinned?: string;
    /** The whole context reminder (working directory, date, mode, profile), which replaced messages carried. */
    reminder?: string;
    /** The owner's rules for files this conversation touched (`hooks.ts`), each as the model read it. */
    rules?: readonly string[];
  } = {},
): Message[] {
  const remote = typeof summary !== "string";
  const archived =
    lossless.archiveId === undefined
      ? ""
      : `; it is archived word for word as ctx:${lossless.archiveId}. A summary can leave things out or get a detail wrong: for exact wording (code, commands, errors, numbers, what was decided) search the archive with context_get and a query instead of relying on the summary`;
  const lines = remote
    ? [
        `[The earlier part of this session was summarised to save context in the summary before this message${archived}.]`,
      ]
    : [
        `[The earlier part of this session was summarised to save context${archived}. Summary:]`,
        "",
        summary.trim(),
      ];
  if (lossless.unsupported && lossless.unsupported.length > 0)
    lines.push(
      "",
      "Named in the summary but found nowhere in the archived part, so possibly wrong (check before relying on them):",
      lossless.unsupported.join(", "),
    );
  if (lossless.terms && lossless.terms.length > 0)
    lines.push("", "Also named in the archived part:", lossless.terms.join(", "));
  const words = lossless.userWords ?? [];
  const asked = older
    .filter((message): message is UserMessage => message.role === "user")
    .filter((message) => {
      const text = userText(message).trim();
      return text !== "" && !text.startsWith("[The earlier part of this session");
    }).length;
  if (words.length > 0)
    lines.push(
      "",
      asked > words.length
        ? `The user's latest ${words.length === 1 ? "message" : `${words.length} messages`} in that part, word for word (${asked - words.length} earlier ${asked - words.length === 1 ? "one is" : "ones are"} only in the archive):`
        : "The user's messages in that part, word for word:",
      ...words.map((text) => `> ${text.replaceAll("\n", "\n> ")}`),
    );
  if (lossless.pinned !== undefined) lines.push("", lossless.pinned);
  if (lossless.reminder !== undefined) lines.push("", lossless.reminder);
  if (lossless.rules && lossless.rules.length > 0)
    lines.push("", "The owner's rules for files you touched, still in force:", ...lossless.rules);
  if (plan !== undefined) lines.push("", "Your plan (todo) as it is now:", plan);
  if (notes !== undefined) lines.push("", "Your notes as they are now:", "<notes>", notes, "</notes>");
  if (!kept.some((message) => message.role === "user")) {
    // The user's request of this turn was summarised away; the agent needs it word for word.
    const request = older.findLast(
      (message): message is UserMessage => message.role === "user" && userText(message).trim() !== "",
    );
    const latest = request === undefined ? undefined : userText(request);
    if (latest !== undefined && !words.includes(latest.trim()))
      lines.push("", "The user's latest message, word for word:", latest);
  }
  const text = lines.join("\n");
  const head: Message[] = remote ? [summary] : [];
  const [first, ...rest] = kept;
  if (first?.role === "user") {
    const content =
      typeof first.content === "string"
        ? `${text}\n\n${first.content}`
        : [{ type: "text" as const, text }, ...first.content];
    return [...head, { ...first, content }, ...rest];
  }
  return [...head, { role: "user", content: text, timestamp: Date.now() }, ...kept];
}
