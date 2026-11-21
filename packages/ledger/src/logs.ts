/**
 * Reads usage from other engines' own session logs, so work done outside cockpit is counted too:
 * Claude Code (`~/.claude/projects/<folder>/<session>.jsonl`) and omp
 * (`~/.omp/agent/sessions/<folder>/<session>.jsonl`). Both append one JSON object per line, so a file is
 * read from where the last read stopped, and only up to its last complete line.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { LedgerSource } from "@cockpit/protocol";

export interface Tokens {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Part of `cacheWriteTokens` kept for an hour (Anthropic bills it at a higher rate). */
  cacheWrite1hTokens?: number;
}

/** One model call. `id` is unique per call, so reading a log twice changes nothing. */
export interface UsageRecord extends Tokens {
  id: string;
  /** ISO time of the call. */
  at: string;
  source: LedgerSource;
  provider?: string;
  model: string;
  accountId?: string;
  cwd?: string;
  /** Undefined when the model has no known price. */
  costUsd?: number;
  /** True for API-price estimates: subscriptions, and every cost read from another engine's logs. */
  costIsEstimate: boolean;
}

/** Prices a call from the provider's catalog; undefined when the model is unknown. */
export type Pricer = (provider: string, model: string, tokens: Tokens) => number | undefined;

export type LogKind = "claude-code" | "omp";

/** Where reading a log stopped, and what its earlier lines said that later lines need. */
export interface LogCursor {
  offset: number;
  /** omp: the session id and folder from the file's header line. */
  sessionId?: string;
  cwd?: string;
}

/** Every `.jsonl` under a folder, subagent sessions in subfolders included. Missing folder: none. */
export async function findLogs(root: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(root, { recursive: true });
  } catch {
    return [];
  }
  return entries.filter((name) => name.endsWith(".jsonl")).map((name) => join(root, name));
}

const count = (value: unknown): number => (typeof value === "number" && value > 0 ? Math.round(value) : 0);
const hasTokens = (t: Tokens) => t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens > 0;

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  value && typeof value === "object" ? (value as Json) : undefined;
const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

function claudeRecord(line: Json, price: Pricer): UsageRecord | undefined {
  if (line.type !== "assistant") return;
  const message = object(line.message);
  const usage = object(message?.usage);
  const model = text(message?.model);
  const messageId = text(message?.id);
  const at = text(line.timestamp);
  // `<synthetic>` marks messages Claude Code writes itself, e.g. after an interruption.
  if (!message || !usage || !model || model === "<synthetic>" || !messageId || !at) return;
  const tokens: Tokens = {
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
    cacheReadTokens: count(usage.cache_read_input_tokens),
    cacheWriteTokens: count(usage.cache_creation_input_tokens),
    cacheWrite1hTokens: count(object(usage.cache_creation)?.ephemeral_1h_input_tokens),
  };
  if (!hasTokens(tokens)) return;
  return {
    // One API response is logged once per content block, each line repeating its usage.
    id: `claude-code:${messageId}:${text(line.requestId) ?? ""}`,
    at,
    source: "claude-code",
    provider: "anthropic",
    model,
    cwd: text(line.cwd),
    ...tokens,
    costUsd: price("anthropic", model, tokens),
    costIsEstimate: true,
  };
}

function ompRecord(line: Json, cursor: LogCursor, price: Pricer): UsageRecord | undefined {
  if (line.type === "session") {
    cursor.sessionId = text(line.id) ?? cursor.sessionId;
    cursor.cwd = text(line.cwd) ?? cursor.cwd;
    return;
  }
  if (line.type !== "message") return;
  const message = object(line.message);
  const usage = object(message?.usage);
  const model = text(message?.model);
  const entryId = text(line.id);
  const at = text(line.timestamp);
  if (message?.role !== "assistant" || !usage || !model || !entryId || !at || !cursor.sessionId) return;
  const tokens: Tokens = {
    inputTokens: count(usage.input),
    outputTokens: count(usage.output),
    cacheReadTokens: count(usage.cacheRead),
    cacheWriteTokens: count(usage.cacheWrite),
  };
  if (!hasTokens(tokens)) return;
  const provider = text(message.provider);
  const logged = object(usage.cost)?.total;
  return {
    id: `omp:${cursor.sessionId}:${entryId}`,
    at,
    source: "omp",
    provider,
    model,
    cwd: cursor.cwd,
    ...tokens,
    // omp prices its own calls; that number is the one to match.
    costUsd: typeof logged === "number" ? logged : provider ? price(provider, model, tokens) : undefined,
    costIsEstimate: true,
  };
}

/** Parses complete lines of a log; later lines of the same call replace earlier ones. */
export function parseLog(kind: LogKind, content: string, cursor: LogCursor, price: Pricer): UsageRecord[] {
  const records = new Map<string, UsageRecord>();
  for (const raw of content.split("\n")) {
    if (!raw.trim()) continue;
    let line: Json | undefined;
    try {
      line = object(JSON.parse(raw));
    } catch {
      continue;
    }
    if (!line) continue;
    const record = kind === "claude-code" ? claudeRecord(line, price) : ompRecord(line, cursor, price);
    if (record) records.set(record.id, record);
  }
  return [...records.values()];
}

/**
 * Reads what was appended to a log since `cursor`, up to the last complete line. A file that shrank was
 * rewritten, so it is read again from the start (records are idempotent by id).
 */
export async function readLog(
  kind: LogKind,
  path: string,
  cursor: LogCursor,
  price: Pricer,
): Promise<{ records: UsageRecord[]; cursor: LogCursor }> {
  const file = Bun.file(path);
  const size = file.size;
  const start = size < cursor.offset ? 0 : cursor.offset;
  const next: LogCursor = start === 0 ? { offset: 0 } : { ...cursor };
  if (size === start) return { records: [], cursor: next };
  const bytes = new Uint8Array(await file.slice(start, size).arrayBuffer());
  const end = bytes.lastIndexOf(0x0a);
  if (end < 0) return { records: [], cursor: next };
  const records = parseLog(kind, new TextDecoder().decode(bytes.subarray(0, end)), next, price);
  next.offset = start + end + 1;
  return { records, cursor: next };
}
