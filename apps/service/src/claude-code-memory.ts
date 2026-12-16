/**
 * Claude Code's sessions become memory (ADR 0047). The sessions `ClaudeCodeSync` keeps (out of the
 * conversation list) are distilled into cards like a quiet Vidar chat: a session Claude Code stopped writing
 * to for `DISTILL_AFTER_MS` is read once more and its decisions, lessons and project state become cards
 * tagged `claude-code` and the folder's name, in the registered project the session worked in.
 *
 * The first time, the sessions of the last `BACKFILL_DAYS` are distilled too, `BACKFILL_SESSIONS` per read
 * of the folder (one every ten minutes), until they are done or `BACKFILL_BUDGET_USD` is spent; a count
 * before each pass goes to `service.log`. Afterwards each read catches up on the sessions that changed
 * since and are quiet, so work done while the service was off is not lost. The model is the owner's memory
 * route, else the one Claude Code's sessions go on with.
 */
import { OWNER_USER_ID } from "@vidar/protocol";
import type { ChatImports } from "./chat-imports.ts";
import { folderTag } from "./claude-code-import.ts";
import type { ServiceDatabase } from "./db.ts";
import { chatTranscript, DISTILL_AFTER_MS, type Distiller, type DistillSource } from "./distill.ts";
import { projectFor } from "./projects.ts";

/** How far back the first pass reads. */
export const BACKFILL_DAYS = 30;
/** What the first pass may spend in all, across restarts. */
export const BACKFILL_BUDGET_USD = 5;
/** Sessions one pass distils at most; the rest wait for the next read of the folder. */
export const BACKFILL_SESSIONS = 20;
const KEY = "claude-code-memory";
const DAY_MS = 24 * 60 * 60_000;

/** The first pass's progress, kept in `ui_state`. */
interface Progress {
  spentUsd: number;
  /** When the first pass finished: later passes read only sessions Claude Code wrote to after it. */
  doneAt?: string;
}

const refOf = (sessionId: string) => `claude-code:${sessionId}`;

export class ClaudeCodeMemory {
  #passing = false;
  /** Sessions found with nothing to distil, by the time Claude Code last wrote to them. */
  readonly #settled = new Map<string, string>();

  constructor(
    private readonly db: ServiceDatabase,
    private readonly imports: ChatImports,
    private readonly distiller: Pick<Distiller, "distill" | "pending" | "status" | "held">,
    private readonly log: (line: string) => void = console.log,
    private readonly now: () => number = Date.now,
  ) {}

  /** A Claude Code session as the distiller reads it (`claude-code:<session>`), while its chat exists. */
  source(sessionId: string): DistillSource | undefined {
    const chatId = this.imports.sessionChat(OWNER_USER_ID, sessionId);
    const chat = chatId === undefined ? undefined : this.db.getChat(chatId);
    if (chatId === undefined || chat === undefined) return undefined;
    const projectId = chat.cwd ? projectFor(chat.cwd, this.db.listProjects())?.id : undefined;
    const tag = chat.cwd ? folderTag(chat.cwd) : "";
    return {
      ref: refOf(sessionId),
      ownerUserId: chat.ownerUserId,
      model: chat.model,
      ...(projectId === undefined ? {} : { projectId }),
      tags: ["claude-code", ...(tag ? [tag] : [])],
      read: (afterSeq) => chatTranscript(this.db, chatId, afterSeq),
    };
  }

  /** Claude Code wrote to a session: it is distilled once it has been quiet for `DISTILL_AFTER_MS`. */
  touched(sessionId: string): void {
    this.distiller.status(refOf(sessionId), "idle");
  }

  /**
   * One pass over the quiet sessions with something new: the last `BACKFILL_DAYS` until the first pass is
   * done (within its budget), afterwards those written to since. Resolves once the pass is over. While the
   * owner's distil-everything holds the distiller there is no pass: it reads every session itself.
   */
  async catchUp(): Promise<void> {
    if (this.#passing || this.distiller.held) return;
    this.#passing = true;
    try {
      await this.#pass();
    } finally {
      this.#passing = false;
    }
  }

  async #pass(): Promise<void> {
    const progress = this.#progress();
    const first = progress.doneAt === undefined;
    const now = this.now();
    const since = progress.doneAt ?? new Date(now - BACKFILL_DAYS * DAY_MS).toISOString();
    const quiet = new Date(now - DISTILL_AFTER_MS).toISOString();
    const due = this.imports
      .sessions(OWNER_USER_ID)
      .filter(
        (session) =>
          session.updatedAt >= since &&
          session.updatedAt <= quiet &&
          this.#settled.get(session.sessionId) !== session.updatedAt,
      )
      .flatMap((session) => {
        const chars = this.distiller.pending(refOf(session.sessionId));
        if (chars === 0) this.#settled.set(session.sessionId, session.updatedAt);
        return chars === 0 ? [] : [{ ...session, chars }];
      });
    if (due.length === 0) {
      if (first) this.#save({ ...progress, doneAt: new Date(now).toISOString() });
      return;
    }
    const budget = BACKFILL_BUDGET_USD - progress.spentUsd;
    const chars = due.reduce((sum, session) => sum + session.chars, 0);
    this.log(
      `Claude Code memory: ${due.length} session(s) to distil ${first ? `from the last ${BACKFILL_DAYS} days` : "written to since the last pass"}, ${chars} characters (about ${Math.round(chars / 4)} tokens); at most ${BACKFILL_SESSIONS} now${first ? `, $${budget.toFixed(2)} of $${BACKFILL_BUDGET_USD.toFixed(2)} left` : ""}.`,
    );
    let spent = 0;
    let cards = 0;
    let distilled = 0;
    // The newest work first: when the budget ends, what is left out is the oldest.
    for (const session of due.slice(0, BACKFILL_SESSIONS)) {
      if ((first && spent >= budget) || this.distiller.held) break;
      const done = await this.distiller.distill(refOf(session.sessionId));
      spent += done.costUsd;
      cards += done.cards;
      distilled++;
      if (first) this.#save({ spentUsd: progress.spentUsd + spent });
    }
    const left = due.length - distilled;
    const finished = first && (left === 0 || spent >= budget);
    if (finished) this.#save({ spentUsd: progress.spentUsd + spent, doneAt: new Date(now).toISOString() });
    this.log(
      `Claude Code memory: ${distilled} session(s) distilled into ${cards} card(s) for $${spent.toFixed(2)}; ${left} left${finished && left > 0 ? " (the budget is spent; they stay unread)" : ""}.`,
    );
  }

  #progress(): Progress {
    const stored = this.db.getUiValue(KEY) as Partial<Progress> | undefined;
    return {
      spentUsd: typeof stored?.spentUsd === "number" ? stored.spentUsd : 0,
      ...(typeof stored?.doneAt === "string" ? { doneAt: stored.doneAt } : {}),
    };
  }

  #save(progress: Progress): void {
    this.db.setUiValue(KEY, progress);
  }
}
