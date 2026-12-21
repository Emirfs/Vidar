/**
 * Lossless cleanup (ADR 0028, M0c): before any part of a conversation is shortened, its messages go into an
 * archive under an id, and what replaces them names that id (`ctx:<id>`, or `ctx:<id>#<n>` for one archived
 * tool result). `context_get` brings any part back word for word. The service keeps the archive in its
 * database; without one, a session keeps it in memory.
 */
import { randomBytes } from "node:crypto";
import {
  estimateMessageTokens,
  imageTokens,
  type Message,
  type ToolCall,
  type ToolResultMessage,
  type UserMessage,
} from "@vidar/llm";
import { ToolError } from "./paths.ts";
import { isRereadPointer, REREAD_MIN_CHARS, readKey } from "./reread.ts";
import { type HarnessTool, optionalString, stringArg } from "./tools.ts";

export interface ContextArchive {
  /** Stores the messages; returns the new id. */
  put(sessionId: string, messages: readonly Message[]): string;
  get(id: string): readonly Message[] | undefined;
}

export const newArchiveId = (): string => randomBytes(5).toString("hex");

/** An archive for one process: what a session without the service's archive uses. */
export function memoryArchive(): ContextArchive {
  const parts = new Map<string, readonly Message[]>();
  return {
    put(_sessionId, messages) {
      const id = newArchiveId();
      parts.set(id, [...messages]);
      return id;
    },
    get: (id) => parts.get(id),
  };
}

/** Tool results above this size are archived first when the context fills, before anything is summarised. */
export const PRUNE_ABOVE_CHARS = 1_500;
/** What `context_get` shows at most in one call. */
const GET_CHARS = 30_000;

const textOf = (message: Message): string => {
  if (typeof message.content === "string") return message.content;
  return message.content
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "toolCall") return `[calls ${block.name} ${JSON.stringify(block.arguments)}]`;
      if (block.type === "thinking") return "";
      if (block.type === "compaction") return block.summary;
      return "[image]";
    })
    .filter((text) => text !== "")
    .join("\n");
};

/** What a message weighs in characters of text: its text, each picture at its estimated tokens (`imageTokens`). */
const sizeOf = (message: Message): number => {
  let size = textOf(message).length;
  if (typeof message.content !== "string")
    for (const block of message.content) if (block.type === "image") size += imageTokens(block) * 4;
  return size;
};

const heading = (message: Message): string =>
  message.role === "toolResult"
    ? `### Result of ${message.toolName}${message.isError ? " (error)" : ""}`
    : message.role === "user"
      ? "### User"
      : "### Assistant";

/** Archived messages as a full transcript: nothing clipped. */
export function archivedText(messages: readonly Message[]): string {
  return messages.map((message, index) => `${heading(message)} [#${index}]\n${textOf(message)}`).join("\n\n");
}

/** The newest tool output kept whole when results are archived (omp's protect window), in characters. */
export const PRUNE_PROTECT_CHARS = 160_000;
/**
 * Archiving rewrites the conversation from the first stub on, so the provider's prompt cache has to be
 * written again from there: below this saving it costs more than it frees (omp's minimum, ~20k tokens).
 */
export const PRUNE_MIN_SAVED_CHARS = 80_000;
/** Results that hold instructions the agent works by: they stay whole. */
const KEEP_WHOLE: ReadonlySet<string> = new Set(["load_tools", "skill"]);

/**
 * The most of one tool result the model reads where it enters the conversation (about 4k tokens), whatever
 * the tool: a batch of parallel reads at their own caps (read 60k, grep 40k…) could otherwise fill the
 * window in one step. The whole result goes to the archive; the model gets its start and end.
 */
export const TOOL_OUTPUT_CHARS = 16_000;
/** Of `TOOL_OUTPUT_CHARS`, what the end keeps: errors and summaries tend to come last. */
const TOOL_OUTPUT_TAIL = 4_000;

/**
 * `text` as the model reads it: whole up to `TOOL_OUTPUT_CHARS`; above, archived whole as a one-message part
 * (`ctx:<id>#0`) with its start and end kept and a line saying how to get the middle. `context_get` is
 * exempt (it is how the rest comes back, under its own cap), and so are `KEEP_WHOLE` results.
 */
export function budgetedOutput(
  text: string,
  toolName: string,
  archive: ContextArchive,
  sessionId: string,
  /** Told the archive id and the part left out, when the output was cut. */
  onArchived?: (id: string, middle: string) => void,
): string {
  if (text.length <= TOOL_OUTPUT_CHARS || toolName === "context_get" || KEEP_WHOLE.has(toolName)) return text;
  const id = archive.put(sessionId, [
    {
      role: "toolResult",
      toolCallId: "",
      toolName,
      content: [{ type: "text", text }],
      isError: false,
      timestamp: Date.now(),
    },
  ]);
  const head = TOOL_OUTPUT_CHARS - TOOL_OUTPUT_TAIL;
  const left = text.length - TOOL_OUTPUT_CHARS;
  onArchived?.(id, text.slice(head, text.length - TOOL_OUTPUT_TAIL));
  return `${text.slice(0, head)}\n… [${left} characters left out here: the whole result is archived word for word as ctx:${id}#0; context_get brings it back.] …\n${text.slice(-TOOL_OUTPUT_TAIL)}`;
}

/**
 * Archives large tool results and puts a one-line stub in their place. Never archived: results the model
 * has not read yet (after the last assistant message), the newest `PRUNE_PROTECT_CHARS` of tool output, and
 * `KEEP_WHOLE` results. Undefined when that would free less than `PRUNE_MIN_SAVED_CHARS`.
 */
export function pruneToolResults(
  messages: readonly Message[],
  archive: ContextArchive,
  sessionId: string,
): { messages: Message[]; removedChars: number; id: string; count: number } | undefined {
  // Walking back from the newest: unread results, then the protect window, then candidates.
  let before = messages.findLastIndex((message) => message.role === "assistant");
  let newest = 0;
  for (; before > 0; before--) {
    const message = messages[before - 1];
    if (message?.role !== "toolResult") continue;
    newest += sizeOf(message);
    if (newest > PRUNE_PROTECT_CHARS) break;
  }
  const picked: number[] = [];
  let saving = 0;
  for (let index = 0; index < before; index++) {
    const message = messages[index];
    if (message?.role !== "toolResult" || KEEP_WHOLE.has(message.toolName)) continue;
    const length = sizeOf(message);
    if (length <= PRUNE_ABOVE_CHARS) continue;
    picked.push(index);
    saving += length;
  }
  if (picked.length === 0 || saving < PRUNE_MIN_SAVED_CHARS) return undefined;
  const id = archive.put(
    sessionId,
    picked.map((index) => messages[index] as Message),
  );
  let removedChars = 0;
  const next = [...messages];
  picked.forEach((index, n) => {
    const message = messages[index];
    if (message?.role !== "toolResult") return;
    const text = textOf(message);
    const first = text.split("\n", 1)[0]?.slice(0, 160) ?? "";
    const stub = `[Archived as ctx:${id}#${n} (${message.toolName} result, ${text.length} characters; context_get returns it whole). It began: ${first}]`;
    removedChars += sizeOf(message) - stub.length;
    next[index] = { ...message, content: [{ type: "text", text: stub }] };
  });
  return { messages: next, removedChars, id, count: picked.length };
}

/**
 * Per-call pruning rewrites an old message only while that is cheap for the provider's prompt cache: when
 * the conversation after it is at most this many tokens (omp's 8k), only that much is written into the
 * cache again. Deeper stale results wait until the cache has expired or a compaction rebuilds it anyway.
 */
export const STALE_SUFFIX_TOKENS = 8_000;
/**
 * A provider finds an earlier cache entry only within this many content blocks before the request's
 * breakpoint (Anthropic's lookback: 20). Rewriting a result drops every entry from its call on; the entry
 * before that call must stay in reach, or the whole conversation since it is written again.
 */
export const CACHE_LOOKBACK_BLOCKS = 20;
/** Of the lookback, kept for blocks this count does not see (what the provider adds to the request). */
const LOOKBACK_RESERVE = 4;
/** How every stub of per-call pruning begins: a stub is never pruned again. */
const PRUNED_START = "[Pruned: ";

/** A tool result's text: the loop puts it first, before any picture. */
const resultText = (message: ToolResultMessage): string => {
  const first = message.content[0];
  return first?.type === "text" ? first.text : "";
};

/**
 * What a picture shows, for tools that take one: a newer picture of the same target makes the older one
 * stale. The preview's page by its address, a CAD design or a board by its id and view. A result without a
 * picture is none (`ui_responsive` without pictures), unless it failed.
 */
function pictureKey(call: ToolCall, result: ToolResultMessage): string | undefined {
  if (!result.isError && !result.content.some((block) => block.type === "image")) return undefined;
  const arg = (name: string): string => {
    const value = call.arguments[name];
    return typeof value === "string" ? value : "";
  };
  const page = /^Page: (\S+)/m.exec(resultText(result))?.[1] ?? "";
  if (call.name === "ui_screenshot") return `ui_screenshot\u0000${page}`;
  if (call.name === "ui_responsive")
    return `ui_responsive\u0000${page}\u0000${JSON.stringify(call.arguments.widths ?? null)}`;
  if (call.name === "cad_screenshot") return `cad_screenshot\u0000${arg("design")}\u0000${arg("view")}`;
  if (call.name === "pcb_view") return `pcb_view\u0000${arg("design")}\u0000${arg("view")}`;
  return undefined;
}

/**
 * The first index per-call pruning may rewrite while the cache is warm, and the first assistant message
 * whose calls' results it may rewrite: the conversation after the result fits `STALE_SUFFIX_TOKENS`, and
 * the blocks from the call on fit the provider's lookback.
 */
function warmRegion(messages: readonly Message[]): { from: number; calls: number } {
  let from = messages.length;
  let suffix = 0;
  for (let index = messages.length - 1; index >= 0 && suffix <= STALE_SUFFIX_TOKENS; index--) {
    from = index;
    suffix += estimateMessageTokens(messages[index] as Message);
  }
  let calls = messages.length;
  let blocks = LOOKBACK_RESERVE;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as Message;
    // A tool result is one block whatever it holds; a message's text alone is one too.
    blocks +=
      message.role === "toolResult" || typeof message.content === "string" ? 1 : message.content.length;
    if (blocks > CACHE_LOOKBACK_BLOCKS) break;
    if (message.role === "assistant") calls = index;
  }
  return { from: Math.max(from, calls + 1), calls };
}

/** One tool result per-call pruning replaced with a stub. */
export interface PrunedResult {
  index: number;
  /** The result as it was; it is archived word for word. */
  original: ToolResultMessage;
  stub: string;
  /** Estimated prompt tokens the stub frees. */
  tokens: number;
}

/**
 * Per-call pruning (omp's per-turn stale-result pass): tool results the conversation no longer needs become
 * a one-line stub, archived word for word first (ADR 0028), the stub naming the result to use instead and
 * its `ctx:` reference.
 * - Superseded: a later result of the same call (`readKey`: the same file and range, the same search) or a
 *   later picture of the same target (`pictureKey`). A failed result is superseded by any later one, a
 *   successful result only by a later success; a re-read guard's pointer makes nothing older stale, and is
 *   stale itself once a later result replaces the one it points to.
 * - Useless: a guarded result whose text an earlier result still whole in the conversation already holds
 *   (a repeat the guard did not catch: it forgets on compaction, rewind and clear).
 * Never pruned: `KEEP_WHOLE` results, stubs, and results whose stub would not be shorter (an empty result).
 * While the cache is warm only results inside `warmRegion` are rewritten; once it has expired
 * (`cacheExpired`), rewriting anywhere is free and every stale result goes. Undefined when nothing does.
 */
export function pruneStaleResults(
  messages: readonly Message[],
  archive: ContextArchive,
  sessionId: string,
  cacheExpired: boolean,
): { messages: Message[]; pruned: PrunedResult[] } | undefined {
  const region = cacheExpired ? { from: 0, calls: 0 } : warmRegion(messages);
  if (region.from >= messages.length) return undefined;
  // Each call with the assistant message that made it.
  const calls = new Map<string, { call: ToolCall; at: number }>();
  for (const [at, message] of messages.entries()) {
    if (message.role !== "assistant") continue;
    for (const block of message.content)
      if (block.type === "toolCall") calls.set(block.id, { call: block, at });
  }
  const keyed = (message: ToolResultMessage): { key: string; at: number } | undefined => {
    const made = calls.get(message.toolCallId);
    // A call_tool call ran as the tool it names: its own arguments are not that tool's.
    if (made === undefined || made.call.name !== message.toolName || KEEP_WHOLE.has(message.toolName))
      return undefined;
    const key = readKey(made.call.name, made.call.arguments) ?? pictureKey(made.call, message);
    return key === undefined ? undefined : { key, at: made.at };
  };
  // Newest first: what supersedes a result is always later.
  const superseded = new Map<number, string>();
  const later = new Map<string, { any: string; success?: string }>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as Message;
    if (message.role !== "toolResult") continue;
    const text = resultText(message);
    if (text.startsWith(PRUNED_START)) continue;
    const made = keyed(message);
    if (made === undefined) continue;
    const newer = later.get(made.key);
    const by = message.isError ? newer?.any : newer?.success;
    if (by !== undefined) superseded.set(index, by);
    if (isRereadPointer(text)) continue;
    if (newer === undefined)
      later.set(
        made.key,
        message.isError
          ? { any: message.toolCallId }
          : { any: message.toolCallId, success: message.toolCallId },
      );
    else if (!message.isError) newer.success ??= message.toolCallId;
  }
  const chosen: { index: number; message: ToolResultMessage; why: string }[] = [];
  for (let index = region.from; index < messages.length; index++) {
    const message = messages[index] as Message;
    if (message.role !== "toolResult") continue;
    const made = keyed(message);
    if (made === undefined || made.at < region.calls) continue;
    const by = superseded.get(index);
    if (by !== undefined) {
      chosen.push({
        index,
        message,
        why: `superseded by the later ${message.toolName} result of call ${by}`,
      });
      continue;
    }
    const text = resultText(message);
    if (
      message.isError ||
      text.length < REREAD_MIN_CHARS ||
      isRereadPointer(text) ||
      text.startsWith(PRUNED_START)
    )
      continue;
    for (let at = 0; at < index; at++) {
      const earlier = messages[at] as Message;
      if (earlier.role !== "toolResult" || earlier.isError || earlier.toolName !== message.toolName) continue;
      if (superseded.has(at) || resultText(earlier) !== text) continue;
      chosen.push({
        index,
        message,
        why: `the same text as the ${message.toolName} result of call ${earlier.toolCallId}, which is still in this conversation`,
      });
      break;
    }
  }
  const stubOf = (why: string, ref: string): string =>
    `${PRUNED_START}${why}. This one is archived as ${ref}; context_get returns it whole.]`;
  // Ten characters stand for the archive id it does not have yet: a stub that frees nothing is left out.
  const worth = chosen.filter(
    ({ message, why }) => stubOf(why, "ctx:0000000000#000").length < sizeOf(message),
  );
  if (worth.length === 0) return undefined;
  const id = archive.put(
    sessionId,
    worth.map(({ message }) => message),
  );
  const next = [...messages];
  const pruned = worth.map(({ index, message, why }, n): PrunedResult => {
    const stub = stubOf(why, `ctx:${id}#${n}`);
    const replaced: ToolResultMessage = { ...message, content: [{ type: "text", text: stub }] };
    next[index] = replaced;
    return {
      index,
      original: message,
      stub,
      tokens: estimateMessageTokens(message) - estimateMessageTokens(replaced),
    };
  });
  return { messages: next, pruned };
}

const TERM_PATTERNS: readonly RegExp[] = [
  // Paths with an extension, optionally with a line number.
  /(?:[A-Za-z]:)?(?:[\w.@~-]+[\\/])+[\w.@-]+\.\w{1,8}(?::\d+(?:-\d+)?)?/g,
  /\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|json|md|rs|py|c|h|cpp|hpp|go|css|html|yml|yaml|toml|sql|ini|cfg|bin)\b(?::\d+)?/g,
  // Commit hashes and similar ids.
  /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g,
  // Issue keys, device ids, archive references.
  /\b[A-Z][A-Z0-9]+-\d+\b/g,
  /\bfa-[0-9a-f]{8}\b/g,
  /\bctx:[0-9a-f]+(?:#\d+)?/g,
];
const MAX_TERMS = 80;

/**
 * The paths, ids and references the user and the agent wrote in `older` (not tool output) that `summary`
 * does not mention: a compaction appends them so a summary that forgot one loses nothing findable.
 */
export function missingTerms(older: readonly Message[], summary: string): string[] {
  const found = new Set<string>();
  for (const message of older) {
    if (message.role === "toolResult") continue;
    const text = textOf(message);
    for (const pattern of TERM_PATTERNS) for (const match of text.matchAll(pattern)) found.add(match[0]);
  }
  const terms = [...found];
  // A file name found inside a full path is the same term.
  return terms
    .filter((term) => !terms.some((other) => other !== term && other.includes(term)))
    .filter((term) => !summary.includes(term))
    .slice(0, MAX_TERMS);
}

/**
 * The paths, ids and references a summary names that appear nowhere in the conversation it replaced (tool
 * output included): a summary that invented or misspelt one is caught by this, and the compaction says so
 * instead of handing the agent a made-up path as a fact.
 */
export function unsupportedTerms(source: readonly Message[], summary: string): string[] {
  const text = source.map(textOf).join("\n");
  const found = new Set<string>();
  for (const pattern of TERM_PATTERNS) for (const match of summary.matchAll(pattern)) found.add(match[0]);
  const terms = [...found].filter((term) => !text.includes(term));
  // A term found inside a longer unsupported one is that one's part.
  return terms
    .filter((term) => !terms.some((other) => other !== term && other.includes(term)))
    .slice(0, MAX_TERMS);
}

/** Budget for the user's earlier messages a compaction keeps word for word. */
const USER_WORDS_CHARS = 6_000;

/** The user's own messages in `older`, newest last, word for word within a budget; summaries left out. */
export function userWords(older: readonly Message[]): string[] {
  const kept: string[] = [];
  let used = 0;
  for (let index = older.length - 1; index >= 0; index--) {
    const message = older[index];
    if (message?.role !== "user") continue;
    const text = textOf(message as UserMessage).trim();
    if (text === "" || text.startsWith("[The earlier part of this session")) continue;
    if (used + text.length > USER_WORDS_CHARS) break;
    used += text.length;
    kept.unshift(text);
  }
  return kept;
}

const REF = /^ctx:([0-9a-f]+)(?:#(\d+))?$/;

export function contextGetTool(archive: ContextArchive): HarnessTool {
  return {
    definition: {
      name: "context_get",
      description:
        "Bring back an archived part of this conversation word for word: ref is ctx:<id> (a summarised or rewound part) or ctx:<id>#<n> (one archived tool result), as the conversation names it. With query, only the messages that contain it.",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string", description: "ctx:<id> or ctx:<id>#<n>." },
          query: { type: "string", description: "Only messages containing this text (case-insensitive)." },
        },
        required: ["ref"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const ref = stringArg(args, "ref").trim();
      const query = optionalString(args, "query")?.trim().toLowerCase();
      const match = REF.exec(ref);
      if (!match) throw new ToolError("ref must look like ctx:<id> or ctx:<id>#<n>.");
      return {
        summary: `bring back ${ref}`,
        async run() {
          const part = archive.get(match[1] as string);
          if (part === undefined) return { ok: false, output: `Nothing is archived as ${ref}.` };
          const index = match[2] === undefined ? undefined : Number(match[2]);
          let messages = index === undefined ? part : part.slice(index, index + 1);
          if (index !== undefined && messages.length === 0)
            return { ok: false, output: `${ref}: no such part.` };
          if (query) messages = messages.filter((message) => textOf(message).toLowerCase().includes(query));
          if (messages.length === 0) return { ok: true, output: `Nothing in ${ref} contains "${query}".` };
          const text = index === undefined ? archivedText(messages) : textOf(messages[0] as Message);
          return {
            ok: true,
            output:
              text.length <= GET_CHARS
                ? text
                : `${text.slice(0, GET_CHARS)}\n… [${text.length - GET_CHARS} more characters: narrow it with query, or ask for one part with #<n>]`,
          };
        },
      };
    },
  };
}
