/**
 * Re-read guard (ADR 0028, M0b): a read-only call that returns exactly what the same call returned earlier
 * in the agent's live context is answered with a pointer to that result instead of the text again. The
 * guard forgets everything when the context loses earlier results (compaction, rewind, clear).
 */
import { createHash } from "node:crypto";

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
const MIN_CHARS = 400;

export class RereadGuard {
  readonly #seen = new Map<string, { hash: string; callId: string }>();

  /** The pointer to send instead of `output`, or undefined to send it; records the result either way. */
  check(tool: string, args: unknown, root: string, output: string, callId: string): string | undefined {
    if (!GUARDED.has(tool) || output.length < MIN_CHARS) return undefined;
    const key = `${tool}\u0000${root}\u0000${JSON.stringify(args)}`;
    const hash = createHash("sha256").update(output).digest("base64url");
    const earlier = this.#seen.get(key);
    if (earlier?.hash === hash)
      return `Unchanged: this ${tool} call returned the same ${output.length} characters as your earlier call ${earlier.callId}, which is still in this conversation. Use that result.`;
    this.#seen.set(key, { hash, callId });
    return undefined;
  }

  reset(): void {
    this.#seen.clear();
  }
}
