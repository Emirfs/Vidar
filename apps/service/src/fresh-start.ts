/**
 * Starting over (ADR 0049): the owner turns everything his conversations hold into memory, then clears them.
 *
 * Distilling everything (`start`) reads every chat of the owner (bots' and boxes' included, which the quiet
 * path leaves to their own notebooks), every Claude Code session copy whatever its age, and every Vidar run,
 * one by one through the `Distiller` and its `distilled:<ref>` marks, so nothing is read twice. It holds the
 * distiller meanwhile (`Distiller.hold`): quiet spells and Claude Code's passes wait. It stops at the owner's
 * cap or when asked to, and says how far it got with each source (`progress`). Bot lessons become cards
 * first, without a model call.
 *
 * Clearing (`clear`) copies the database (`VACUUM INTO <data>/backup-<time>/vidar.db`) and deletes nothing
 * when that fails. Then it removes the bots not kept (a box's bot stays with its box: the box would make it
 * again), remembers the Claude Code sessions it deletes as cleared so the next read of Claude Code's folder
 * does not bring them back, and deletes every chat of the owner except the kept bots' chats, the boxes'
 * chats, the gateways' chats and the pinned ones. Memory, notes, usage, the ledger, designs, devices, mail
 * accounts and Jira are other tables and stay as they are.
 */
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type FreshStartClearReport,
  type FreshStartCounts,
  type FreshStartProgress,
  OWNER_USER_ID,
} from "@vidar/protocol";
import type { BotManager } from "./bots.ts";
import type { ChatImports } from "./chat-imports.ts";
import type { ServiceDatabase } from "./db.ts";
import type { Distiller, DistillSource } from "./distill.ts";
import type { Memories } from "./memory.ts";
import { RequestError } from "./runs.ts";

/** Runs read at most, newest first. */
const RUNS_READ = 10_000;
/** Progress goes out at most this often while it runs (about four a second); how it ends goes out at once. */
export const PROGRESS_EVERY_MS = 250;

export interface FreshStartDeps {
  db: ServiceDatabase;
  imports: Pick<ChatImports, "isSession" | "sessions" | "clearSessions">;
  distiller: Pick<Distiller, "distill" | "pending" | "hold">;
  memories: Pick<Memories, "retain">;
  /** A chat as distilling everything reads it: a bot's or a box's too. */
  chatSource(chatId: string): DistillSource | undefined;
  /** A Claude Code session copy, whatever its age. */
  sessionSource(sessionId: string): DistillSource | undefined;
  runSource(runId: string): DistillSource | undefined;
  bots: Pick<BotManager, "botOfChat" | "remove">;
  /** Whether the box is still registered. */
  deviceExists(deviceId: string): boolean;
  /** Whether the chat is a registered box's. */
  deviceChat(chatId: string): boolean;
  /** The chats the gateways write to. */
  gatewayChats(): Iterable<string>;
  /** Deletes chats as `chat_delete` does: each one's agent stops and open windows drop it. */
  deleteChats(chatIds: ReadonlySet<string>): Promise<void>;
  /** The registered project a folder belongs to. */
  projectOf(folder: string | undefined): string | undefined;
  /** Where `backup-<time>` folders go. */
  dataDir: string;
  /** Distilling everything moved on; at most every `progressEveryMs` while it runs. */
  progress(progress: FreshStartProgress): void;
  progressEveryMs?: number;
  now?: () => Date;
}

/** A source to distil: its distiller ref, what the progress calls it, and when it last changed. */
interface Item {
  ref: string;
  title: string;
  at: string;
  source: DistillSource;
}

const lessonKey = (botId: string, lessonId: string) => `distilled:bot-lesson:${botId}:${lessonId}`;
const pad = (value: number) => String(value).padStart(2, "0");

export class FreshStart {
  #progress: FreshStartProgress | undefined;
  /** When progress last went out, and the send waiting for its turn. */
  #sentAt = 0;
  #pending: ReturnType<typeof setTimeout> | undefined;
  #stop: AbortController | undefined;
  #clearing = false;

  constructor(private readonly deps: FreshStartDeps) {}

  /** Distilling everything as it last stood, once it ran since the service started. */
  get progress(): FreshStartProgress | undefined {
    return this.#progress;
  }

  counts(): FreshStartCounts {
    const { db, imports, distiller } = this.deps;
    const chats = db.listAllChats(OWNER_USER_ID);
    let lessons = 0;
    for (const row of db.listBots())
      for (const lesson of db.listBotLessons(row.bot.id))
        if (db.getUiValue(lessonKey(row.bot.id, lesson.id)) === undefined) lessons++;
    let notInMemory = 0;
    let runs = 0;
    for (const item of this.#items())
      if (distiller.pending(item.ref, item.source) > 0) {
        if (item.ref.startsWith("run:")) runs++;
        else notInMemory++;
      }
    return {
      chats: chats.length,
      sessions: chats.filter((chat) => imports.isSession(chat.id)).length,
      notInMemory,
      runs,
      lessons,
    };
  }

  /**
   * Starts distilling everything, refused at once while it runs or chats are being cleared; the promise
   * resolves with where it ended.
   */
  start(capUsd: number): Promise<FreshStartProgress> {
    if (this.#stop) throw new RequestError("Everything is being distilled already.");
    if (this.#clearing) throw new RequestError("The chats are being cleared; try again once that is done.");
    const stop = new AbortController();
    this.#stop = stop;
    const release = this.deps.distiller.hold();
    const progress: FreshStartProgress = {
      state: "running",
      done: 0,
      total: 0,
      spentUsd: 0,
      capUsd,
      cards: 0,
      skipped: 0,
    };
    this.#publish(progress);
    return this.#distillAll(progress, stop.signal)
      .catch((error: unknown) => {
        delete progress.title;
        this.#publish({
          ...progress,
          state: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .then(() => this.#progress ?? progress)
      .finally(() => {
        release();
        this.#stop = undefined;
      });
  }

  /** Stops distilling everything after the call in flight. */
  stop(): void {
    this.#stop?.abort();
  }

  /** The service stops: nothing more goes out. */
  close(): void {
    this.stop();
    clearTimeout(this.#pending);
    this.#pending = undefined;
  }

  /**
   * Backs up, then removes the bots not in `keepBotIds` and the chats nothing keeps; with `dryRun` only says
   * what that would remove and keep.
   */
  async clear(keepBotIds: readonly string[], dryRun: boolean): Promise<FreshStartClearReport> {
    if (this.#stop)
      throw new RequestError("Everything is still being distilled: stop it or wait for it to end.");
    if (this.#clearing) throw new RequestError("The chats are being cleared already.");
    const plan = this.#plan(new Set(keepBotIds));
    if (dryRun) return plan.report;
    this.#clearing = true;
    try {
      const backupPath = this.#backup();
      const { db, imports, bots } = this.deps;
      for (const bot of plan.bots) bots.remove(bot.id, { withDevice: bot.deviceId !== undefined });
      imports.clearSessions(OWNER_USER_ID, plan.chats);
      await this.deps.deleteChats(plan.chats);
      for (const chatId of plan.chats) {
        db.deleteUiValue(`distilled:chat:${chatId}`);
        db.deleteUiValue(`distilled:chat:${chatId}:tries`);
      }
      return { ...plan.report, backupPath };
    } finally {
      this.#clearing = false;
    }
  }

  /** Every source of the owner's, newest change first. */
  #items(): Item[] {
    const { db, imports, chatSource, sessionSource, runSource } = this.deps;
    const items: Item[] = [];
    for (const chat of db.listAllChats(OWNER_USER_ID)) {
      // A Claude Code session copy is read as its session, under the mark its quiet path keeps.
      if (imports.isSession(chat.id)) continue;
      const source = chatSource(chat.id);
      if (source) items.push({ ref: source.ref, title: chat.title, at: chat.updatedAt, source });
    }
    for (const session of imports.sessions(OWNER_USER_ID)) {
      const source = sessionSource(session.sessionId);
      const title = db.getChat(session.chatId)?.title ?? session.sessionId;
      if (source) items.push({ ref: source.ref, title, at: session.updatedAt, source });
    }
    for (const run of db.listRuns(RUNS_READ, OWNER_USER_ID)) {
      if (run.ownerUserId !== OWNER_USER_ID) continue;
      const source = runSource(run.id);
      if (source) items.push({ ref: source.ref, title: run.title, at: run.updatedAt, source });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at));
  }

  async #distillAll(progress: FreshStartProgress, signal: AbortSignal): Promise<void> {
    const { distiller } = this.deps;
    progress.cards += this.#lessons();
    const due = this.#items().filter((item) => distiller.pending(item.ref, item.source) > 0);
    progress.total = due.length;
    this.#publish(progress);
    let capped = false;
    for (const item of due) {
      if (signal.aborted || progress.spentUsd >= progress.capUsd) {
        capped = !signal.aborted;
        break;
      }
      progress.title = item.title;
      this.#publish(progress);
      // The distiller reads a few parts per call: a long conversation takes several, to its end.
      let stuck = false;
      for (let left = distiller.pending(item.ref, item.source); left > 0; ) {
        const done = await distiller.distill(item.ref, { source: item.source, signal });
        progress.spentUsd += done.costUsd;
        progress.cards += done.cards;
        if (signal.aborted) break;
        const now = distiller.pending(item.ref, item.source);
        if (now > 0 && progress.spentUsd >= progress.capUsd) capped = true;
        // No headway (the model failed on it): the next source, rather than paying again for this one; the
        // next run tries it again.
        stuck = now > 0 && now >= left;
        if (capped || stuck) break;
        left = now;
      }
      if (signal.aborted || capped) break;
      progress.done++;
      if (stuck) progress.skipped++;
      this.#publish(progress);
    }
    delete progress.title;
    progress.state = signal.aborted ? "stopped" : capped ? "capped" : "finished";
    this.#publish(progress);
  }

  /** Bot lessons not yet cards become lessons in memory, tagged with the bot's name. Answers how many. */
  #lessons(): number {
    const { db, memories, projectOf } = this.deps;
    let written = 0;
    for (const { bot } of db.listBots())
      for (const lesson of db.listBotLessons(bot.id)) {
        const key = lessonKey(bot.id, lesson.id);
        if (db.getUiValue(key) !== undefined) continue;
        const projectId = projectOf(bot.workspace);
        try {
          memories.retain(OWNER_USER_ID, lesson.text, [bot.name], {
            kind: "lesson",
            source: `bot:${bot.handle}`,
            ...(projectId === undefined ? {} : { projectId }),
          });
          written++;
        } catch {
          // A lesson the memory store refuses (a secret in it) stays the bot's only.
        }
        db.setUiValue(key, true);
      }
    return written;
  }

  /** What clearing removes and keeps, with `keep` the bots the owner keeps. */
  #plan(keep: ReadonlySet<string>): {
    bots: { id: string; deviceId?: string }[];
    chats: Set<string>;
    report: FreshStartClearReport;
  } {
    const { db, imports, bots, deviceExists, deviceChat, gatewayChats } = this.deps;
    const kept = (botId: string, deviceId: string | undefined) =>
      keep.has(botId) || (deviceId !== undefined && deviceExists(deviceId));
    const removed: { id: string; name: string; deviceId?: string }[] = [];
    const botsKept: string[] = [];
    for (const { bot } of db.listBots()) {
      if (kept(bot.id, bot.deviceId)) botsKept.push(bot.name);
      else removed.push({ id: bot.id, name: bot.name, ...(bot.deviceId ? { deviceId: bot.deviceId } : {}) });
    }
    const gateways = new Set(gatewayChats());
    const chats = new Set<string>();
    let chatsKept = 0;
    let pinnedKept = 0;
    let sessionsDeleted = 0;
    for (const chat of db.listAllChats(OWNER_USER_ID)) {
      const bot = bots.botOfChat(chat.id);
      if ((bot && kept(bot.id, bot.deviceId)) || deviceChat(chat.id) || gateways.has(chat.id)) {
        chatsKept++;
      } else if (chat.pinned) {
        chatsKept++;
        pinnedKept++;
      } else {
        chats.add(chat.id);
        if (imports.isSession(chat.id)) sessionsDeleted++;
      }
    }
    return {
      bots: removed,
      chats,
      report: {
        chatsDeleted: chats.size,
        sessionsDeleted,
        chatsKept,
        pinnedKept,
        botsDeleted: removed.map((bot) => bot.name),
        botsKept,
      },
    };
  }

  /** Copies the database into a new `backup-<yyyymmdd-hhmmss>` folder; nothing is deleted when it fails. */
  #backup(): string {
    const at = this.deps.now?.() ?? new Date();
    const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
    const path = join(this.deps.dataDir, `backup-${stamp}`, "vidar.db");
    try {
      mkdirSync(join(this.deps.dataDir, `backup-${stamp}`), { recursive: true });
      this.deps.db.backup(path);
      if (statSync(path).size === 0) throw new Error("the copy is empty");
    } catch (error) {
      throw new RequestError(
        `The backup failed, so nothing was deleted: ${error instanceof Error ? error.message : error}`,
      );
    }
    return path;
  }

  #publish(progress: FreshStartProgress): void {
    this.#progress = { ...progress };
    const wait = this.#sentAt + (this.deps.progressEveryMs ?? PROGRESS_EVERY_MS) - Date.now();
    if (progress.state === "running" && wait > 0) {
      this.#pending ??= setTimeout(() => this.#send(), wait);
      this.#pending.unref?.();
      return;
    }
    this.#send();
  }

  #send(): void {
    clearTimeout(this.#pending);
    this.#pending = undefined;
    this.#sentAt = Date.now();
    if (this.#progress) this.deps.progress(this.#progress);
  }
}
