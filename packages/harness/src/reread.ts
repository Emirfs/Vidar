/**
 * Re-read guard (ADR 0028, M0b): a read-only call that returns exactly what the same call returned earlier
 * in the agent's live context is answered with a pointer to that result instead of the text again. The
 * guard forgets everything when the context loses earlier results (compaction, rewind, clear), and a result
 * as soon as per-call pruning stubs it (`pruneStaleResults`).
 *
 * "The same call" is `readKey`, the key pruning uses too: what the guard answers with a pointer and what
 * pruning treats as a newer result of the same thing are one notion.
 */
import { createHash } from "node:crypto";
import { parseReadPath } from "./files/read.ts";

/** Tools whose repeated output is worth replacing: their result depends only on the arguments and the files. */
const GUARDED: ReadonlySet<string> = new Set([
  "read",
  "grep",
  "glob",
  "ast_grep",
  "lsp",
  "fetch",
  "web_search",
]);
/** Shorter outputs cost less than the pointer is worth. */
export const REREAD_MIN_CHARS = 400;

const POINTER_START = "Unchanged: this ";

/** The guard's pointer, as it stands in a tool result instead of the output. */
export const isRereadPointer = (text: string): boolean => text.startsWith(POINTER_START);

const field = (args: Record<string, unknown>, name: string): string => {
  const value = args[name];
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
};

/**
 * What a guarded call reads, or undefined for a call whose result depends on more than its arguments. A
 * `read` is its file and line range however they were written (`a.ts:10-40` or offset 10 and limit 31,
 * `./a.ts` or `a.ts`); other tools are their arguments as given.
 */
export function readKey(tool: string, args: unknown): string | undefined {
  if (!GUARDED.has(tool)) return undefined;
  if (tool !== "read" || typeof args !== "object" || args === null)
    return `${tool}\u0000${JSON.stringify(args)}`;
  const fields = args as Record<string, unknown>;
  const path = typeof fields.path === "string" ? fields.path : "";
  const target = parseReadPath(path.trim());
  const offset = Number(field(fields, "offset")) || undefined;
  const limit = Number(field(fields, "limit")) || undefined;
  const from = target.from ?? offset ?? (limit === undefined ? undefined : 1);
  const to = target.to ?? (limit === undefined ? undefined : (from ?? 1) + limit - 1);
  const file = target.file.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  return ["read", file, target.member ?? "", from ?? "", to ?? "", field(fields, "json_path")].join("\u0000");
}

export class RereadGuard {
  readonly #seen = new Map<string, { hash: string; callId: string }>();

  /** The pointer to send instead of `output`, or undefined to send it; records the result either way. */
  check(tool: string, args: unknown, root: string, output: string, callId: string): string | undefined {
    const read = readKey(tool, args);
    if (read === undefined || output.length < REREAD_MIN_CHARS) return undefined;
    const key = `${root}\u0000${read}`;
    const hash = createHash("sha256").update(output).digest("base64url");
    const earlier = this.#seen.get(key);
    if (earlier?.hash === hash)
      return `${POINTER_START}${tool} call returned the same ${output.length} characters as your earlier call ${earlier.callId}, which is still in this conversation. Use that result.`;
    this.#seen.set(key, { hash, callId });
    return undefined;
  }

  /** The results of these calls left the context: a repeat of one of them is sent whole again. */
  forget(callIds: ReadonlySet<string>): void {
    for (const [key, { callId }] of this.#seen) if (callIds.has(callId)) this.#seen.delete(key);
  }

  reset(): void {
    this.#seen.clear();
  }
}
