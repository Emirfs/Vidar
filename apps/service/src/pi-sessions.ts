/**
 * Vidar's own model calls (its agent, chats, memory, consultations) as Pi session logs. Tools that count an
 * owner's tokens read coding agents' logs from disk; tokscale knows Claude Code, Codex, omp and Pi, but not
 * Vidar, whose calls are only in its ledger. So every run or chat with calls becomes one file of Pi's layout
 * (`~/.pi/agent/sessions/vidar/<session>.jsonl`), which tokscale reads as Pi.
 *
 * Each file is written whole from the ledger, so a pass is safe to repeat and an earlier day comes out as
 * the ledger has it. A start writes every session; later passes look again at the sessions with a call since
 * an hour before the last pass, so a call recorded while a pass ran is not missed, and rewrite the ones whose
 * file would change. Calls read from other engines' logs (Claude Code, omp) are left out: those engines' own
 * logs already count them. Only the owner's calls are written; members' are theirs.
 */

import { mkdirSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { OwnCall, ServiceDatabase } from "./db.ts";

/** How often new calls are written out. */
const WRITE_EVERY_MS = 2 * 60_000;
/** How far before the last pass a later pass looks for calls recorded since. */
const LOOK_BACK_MS = 60 * 60_000;

/** A Pi session file: its header, then one assistant message per call, with the call's usage. */
export function piSession(sessionId: string, calls: readonly OwnCall[], title: string | undefined): string {
  const first = calls[0];
  const lines: unknown[] = [
    {
      type: "session",
      id: `vidar-${sessionId}`,
      timestamp: first?.at,
      ...(first?.cwd ? { cwd: first.cwd } : {}),
      title: title ? `Vidar: ${title}` : "Vidar",
    },
  ];
  for (const call of calls) {
    const usage = {
      input: call.inputTokens,
      output: call.outputTokens,
      cacheRead: call.cacheReadTokens,
      cacheWrite: call.cacheWriteTokens,
      totalTokens: call.inputTokens + call.outputTokens + call.cacheReadTokens + call.cacheWriteTokens,
    };
    lines.push({
      type: "message",
      id: call.id,
      timestamp: call.at,
      message: {
        role: "assistant",
        ...(call.provider ? { provider: call.provider } : {}),
        model: call.model,
        usage,
        stopReason: "stop",
      },
    });
  }
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

/** A session id as a file name: ids are UUIDs, but nothing else may leave the folder. */
const fileName = (sessionId: string) => `${sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`;

export class PiSessionLog {
  readonly #db: ServiceDatabase;
  readonly #folder: string;
  /** Sessions with a call at or after this time are looked at again; "" looks at every session. */
  #since = "";
  /** What each session's file was last written with, by its hash, so an unchanged one is left alone. */
  readonly #written = new Map<string, number | bigint>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #writing: Promise<number> | undefined;

  constructor(db: ServiceDatabase, folder: string) {
    this.#db = db;
    this.#folder = folder;
  }

  /** Writes the sessions with calls since the last pass; resolves to how many files it wrote. */
  write(): Promise<number> {
    this.#writing ??= this.#write().finally(() => {
      this.#writing = undefined;
    });
    return this.#writing;
  }

  async #write(): Promise<number> {
    const startedAt = Date.now();
    const calls = this.#db.ownCallsSince(this.#since);
    const sessions = new Map<string, OwnCall[]>();
    for (const call of calls) {
      const list = sessions.get(call.sessionId);
      if (list) list.push(call);
      else sessions.set(call.sessionId, [call]);
    }
    let written = 0;
    for (const [sessionId, list] of sessions) {
      const title = this.#db.getChat(sessionId)?.title ?? this.#db.getRun(sessionId)?.title;
      const content = piSession(sessionId, list, title);
      const hash = Bun.hash(content);
      if (this.#written.get(sessionId) === hash) continue;
      if (written === 0) mkdirSync(this.#folder, { recursive: true });
      const path = join(this.#folder, fileName(sessionId));
      // Whole or not at all: a reader never sees half a file.
      await writeFile(`${path}.tmp`, content);
      await rename(`${path}.tmp`, path);
      this.#written.set(sessionId, hash);
      written++;
    }
    this.#since = new Date(startedAt - LOOK_BACK_MS).toISOString();
    return written;
  }

  start(): void {
    const pass = () =>
      void this.write().catch((error: unknown) =>
        console.warn("Writing Vidar's calls as Pi sessions failed:", error),
      );
    pass();
    this.#timer ??= setInterval(pass, WRITE_EVERY_MS);
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#writing?.catch(() => undefined);
  }
}
