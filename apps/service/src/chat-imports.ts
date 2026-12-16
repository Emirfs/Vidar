/**
 * Conversations brought in from Claude (ADR 0025). An export arrives in chunks (`import_upload`), is read by
 * `readClaudeExport` and becomes chats of the importing user: their messages at Claude's times, artifacts as
 * `artifact` events, never forwarded to the gateways. Claude Code's sessions and memory files are read from
 * this computer's `~/.claude` instead (ADR 0029, `readClaudeCode`): their memory files become memory cards,
 * and each session is kept as a chat the conversation list leaves out (ADR 0047), for search, recall and the
 * distillation that turns it into cards. `imports` remembers what came from where, so a newer read only
 * brings what changed; `chat_search` indexes the imported text for search and recall.
 */
import type { Database } from "bun:sqlite";
import {
  CHAT_HIT_CHARS,
  type ChatImported,
  type ChatMessage,
  type ChatSearchHit,
  type ClaudeCodeImportReport,
  type ClaudeImportReport,
  IMPORT_MAX_BYTES,
  NOTE_TEXT_CHARS,
  NOTE_TITLE_CHARS,
} from "@vidar/protocol";
import {
  type ImportedMemory,
  type ImportedSession,
  isScratch,
  readClaudeCode,
} from "./claude-code-import.ts";
import { type ImportedConversation, type ImportedProject, readClaudeExport } from "./claude-export.ts";
import type { ChatMessageRow, ServiceDatabase } from "./db.ts";
import { searchQuery } from "./designs.ts";
import { MEMORY_TEXT_CHARS, type Memories } from "./memory.ts";
import { projectFor, resolveFolder } from "./projects.ts";
import { RequestError } from "./runs.ts";

/** Schema v36: where imported things came from, and the imported text search reads. */
export const IMPORTS_MIGRATION = `CREATE TABLE imports (
     owner_user_id TEXT NOT NULL,
     source TEXT NOT NULL,
     external_id TEXT NOT NULL,
     target_id TEXT NOT NULL,
     source_updated_at TEXT NOT NULL,
     imported_at TEXT NOT NULL,
     imported_seq INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (owner_user_id, source, external_id)
   ) WITHOUT ROWID;
   CREATE INDEX imports_by_target ON imports(target_id);
   CREATE VIRTUAL TABLE chat_search USING fts5(chat_id UNINDEXED, seq UNINDEXED, role UNINDEXED, title, text);
   CREATE TRIGGER chat_search_gone AFTER DELETE ON chats BEGIN
     DELETE FROM chat_search WHERE chat_id = old.id;
     DELETE FROM imports WHERE target_id = old.id AND source = 'claude';
   END;`;

/**
 * Schema v44: deleting a chat also forgets a Claude Code session it came from (ADR 0029), so a later read
 * brings it back as for a claude.ai conversation.
 */
export const CLAUDE_CODE_IMPORTS_MIGRATION = `DROP TRIGGER chat_search_gone;
   CREATE TRIGGER chat_search_gone AFTER DELETE ON chats BEGIN
     DELETE FROM chat_search WHERE chat_id = old.id;
     DELETE FROM imports WHERE target_id = old.id AND source IN ('claude', 'claude-code');
   END;`;

/**
 * `imports.source` of a claude.ai conversation and a Claude Code session (target: a chat), a Claude project
 * (target: a note) and a Claude Code memory file (target: a memory card).
 */
const CONVERSATION = "claude";
/** Chats of this source are Claude Code sessions, left out of the conversation list (`listChats`). */
export const SESSION = "claude-code";
const PROJECT = "claude-project";
const MEMORY_FILE = "claude-code-memory";
/**
 * A Claude Code session whose chat the owner cleared (ADR 0049; target: the chat it was, source update: the
 * session's last write then). Deleting a chat forgets its `claude-code` row, so this one says to leave the
 * session out until Claude Code writes to it again.
 */
const CLEARED_SESSION = "claude-code-cleared";
/** An upload nobody added to for this long is dropped. */
const UPLOAD_IDLE_MS = 10 * 60_000;
const MODEL_REF = /^[^/\s]+\/\S+$/;
/** Set once the Claude Code preference cards imported before ADR 0047 were moved into their projects. */
const SCOPED_KEY = "claude-code-memories-scoped";

/** The memory store as Claude Code's import uses it. */
type ImportMemories = Pick<Memories, "retain" | "search" | "save">;

interface ImportRow {
  target_id: string;
  source_updated_at: string;
  imported_at: string;
  imported_seq: number;
}

export interface ImportStore {
  find(owner: string, source: string, externalId: string): ImportRow | undefined;
  /** Every row of one source, newest source change first. */
  list(owner: string, source: string): (ImportRow & { external_id: string })[];
  put(row: {
    owner: string;
    source: string;
    externalId: string;
    targetId: string;
    sourceUpdatedAt: string;
    importedAt: string;
    importedSeq: number;
  }): void;
  /** Where the chat was imported from and when, if it was. */
  importedAt(chatId: string): { source: string; imported_at: string } | undefined;
  index(chatId: string, seq: number, role: "user" | "assistant", title: string, text: string): void;
  unindex(chatId: string): void;
  /** Matches among `owner`'s chats, best first. */
  search(
    match: string,
    owner: string,
    limit: number,
  ): { chat_id: string; seq: number; role: string; title: string; text: string }[];
  /** When a chat's message was written. */
  messageAt(chatId: string, seq: number): string | undefined;
  /** Removes a chat's messages (to write a newer copy of them). */
  clearMessages(chatId: string): void;
  transaction(run: () => void): void;
}

export function importStore(db: Database): ImportStore {
  const find = db.query<ImportRow, [string, string, string]>(
    "SELECT target_id, source_updated_at, imported_at, imported_seq FROM imports WHERE owner_user_id = ? AND source = ? AND external_id = ?",
  );
  const list = db.query<ImportRow & { external_id: string }, [string, string]>(
    "SELECT external_id, target_id, source_updated_at, imported_at, imported_seq FROM imports WHERE owner_user_id = ? AND source = ? ORDER BY source_updated_at DESC",
  );
  const put = db.query(
    `INSERT INTO imports (owner_user_id, source, external_id, target_id, source_updated_at, imported_at, imported_seq)
     VALUES ($owner, $source, $external, $target, $updated, $imported, $seq)
     ON CONFLICT(owner_user_id, source, external_id) DO UPDATE SET target_id = excluded.target_id,
       source_updated_at = excluded.source_updated_at, imported_at = excluded.imported_at, imported_seq = excluded.imported_seq`,
  );
  const importedAt = db.query<{ source: string; imported_at: string }, [string]>(
    `SELECT source, imported_at FROM imports WHERE target_id = ? AND source IN ('${CONVERSATION}', '${SESSION}')`,
  );
  const index = db.query("INSERT INTO chat_search (chat_id, seq, role, title, text) VALUES (?, ?, ?, ?, ?)");
  const unindex = db.query("DELETE FROM chat_search WHERE chat_id = ?");
  const search = db.query<
    { chat_id: string; seq: number; role: string; title: string; text: string },
    [string, string, number]
  >(
    `SELECT s.chat_id, s.seq, s.role, c.title, s.text FROM chat_search s JOIN chats c ON c.id = s.chat_id
     WHERE chat_search MATCH ? AND c.owner_user_id = ? ORDER BY bm25(chat_search, 0, 0, 0, 3, 1) LIMIT ?`,
  );
  const clearMessages = db.query("DELETE FROM chat_messages WHERE chat_id = ?");
  const messageAt = db.query<{ at: string }, [string, number]>(
    "SELECT at FROM chat_messages WHERE chat_id = ? AND seq = ?",
  );
  return {
    find: (owner, source, externalId) => find.get(owner, source, externalId) ?? undefined,
    list: (owner, source) => list.all(owner, source),
    put: (row) =>
      put.run({
        $owner: row.owner,
        $source: row.source,
        $external: row.externalId,
        $target: row.targetId,
        $updated: row.sourceUpdatedAt,
        $imported: row.importedAt,
        $seq: row.importedSeq,
      }),
    importedAt: (chatId) => importedAt.get(chatId) ?? undefined,
    index: (chatId, seq, role, title, text) => index.run(chatId, seq, role, title, text),
    unindex: (chatId) => unindex.run(chatId),
    search: (match, owner, limit) => search.all(match, owner, limit),
    messageAt: (chatId, seq) => messageAt.get(chatId, seq)?.at,
    clearMessages: (chatId) => clearMessages.run(chatId),
    transaction: (run) => db.transaction(run)(),
  };
}

interface Upload {
  userId: string;
  chunks: Uint8Array[];
  size: number;
  touched: number;
}

/** The part of `text` around the first word of `query` it holds, about `CHAT_HIT_CHARS` long. */
export function excerpt(text: string, query: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= CHAT_HIT_CHARS) return flat;
  const lower = flat.toLocaleLowerCase("tr");
  const words = query.toLocaleLowerCase("tr").match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
  const found = words
    .map((word) => lower.indexOf(word.length > 5 ? word.slice(0, Math.max(5, word.length - 3)) : word))
    .filter((at) => at >= 0);
  const at = found.length ? Math.min(...found) : 0;
  const start = Math.max(0, Math.min(at - CHAT_HIT_CHARS / 3, flat.length - CHAT_HIT_CHARS));
  const cut = flat.slice(start, start + CHAT_HIT_CHARS);
  return `${start > 0 ? "…" : ""}${cut}${start + CHAT_HIT_CHARS < flat.length ? "…" : ""}`;
}

/** A folder Claude Code worked in as this computer spells it, when it still exists here. */
function folderOf(cwd: string | undefined): string | undefined {
  if (!cwd) return undefined;
  try {
    return resolveFolder(cwd);
  } catch {
    return undefined;
  }
}

/** A Claude project as the note that keeps it: description, instructions and each document's text. */
export function projectNote(project: ImportedProject): { title: string; text: string } {
  const parts = [`Imported from a Claude project.`];
  if (project.description) parts.push(`## Description\n\n${project.description}`);
  if (project.instructions) parts.push(`## Instructions\n\n${project.instructions}`);
  for (const doc of project.docs) parts.push(`## ${doc.name}\n\n${doc.content}`);
  let text = parts.join("\n\n");
  if (text.length > NOTE_TEXT_CHARS)
    text = `${text.slice(0, NOTE_TEXT_CHARS - 80)}\n\n(Cut: the project is longer than a note holds.)`;
  return { title: `Claude project: ${project.name}`.slice(0, NOTE_TITLE_CHARS), text };
}

/**
 * Takes Claude exports in and keeps them findable. Everything it makes belongs to the caller: an import by
 * a team member makes chats only they (and the owner, as for every chat) can open.
 */
export class ChatImports {
  readonly #uploads = new Map<string, Upload>();
  /** A message added to a chat already shown, for open threads to show at once (a session followed live). */
  onMessage?: (chatId: string, message: ChatMessage) => void;

  constructor(
    private readonly db: ServiceDatabase,
    private readonly store: ImportStore,
    /** The chat list changed. */
    private readonly changed: () => void,
    private readonly now: () => Date = () => new Date(),
    /** Claude Code sessions in here are throwaway work (`isScratch`); none are when it is not given. */
    private readonly tempDir?: string,
  ) {}

  /** Adds one chunk of an export; chunks come in order from offset 0. */
  upload(userId: string, uploadId: string, offset: number, data: string): void {
    this.#prune();
    let upload = this.#uploads.get(uploadId);
    if (offset === 0) {
      upload = { userId, chunks: [], size: 0, touched: Date.now() };
      this.#uploads.set(uploadId, upload);
    }
    if (!upload || upload.userId !== userId)
      throw new RequestError("This upload expired; pick the file again.");
    if (offset !== upload.size) throw new RequestError("A part of the file went missing; pick it again.");
    const bytes = Buffer.from(data, "base64");
    if (upload.size + bytes.length > IMPORT_MAX_BYTES) {
      this.#uploads.delete(uploadId);
      throw new RequestError(`The file is larger than ${IMPORT_MAX_BYTES / 1024 / 1024} MB.`);
    }
    upload.chunks.push(bytes);
    upload.size += bytes.length;
    upload.touched = Date.now();
  }

  #prune(): void {
    const old = Date.now() - UPLOAD_IDLE_MS;
    for (const [id, upload] of this.#uploads) if (upload.touched < old) this.#uploads.delete(id);
  }

  /**
   * Reads an uploaded export. A dry run only counts; otherwise new conversations become chats, changed ones
   * are written again (or, when the chat was continued in Vidar since, added beside it), and the upload
   * is dropped.
   */
  claude(
    userId: string,
    params: { uploadId: string; dryRun: boolean; model: string; projects?: boolean },
  ): ClaudeImportReport {
    const upload = this.#uploads.get(params.uploadId);
    if (!upload || upload.userId !== userId)
      throw new RequestError("This upload expired; pick the file again.");
    if (!MODEL_REF.test(params.model.trim()))
      throw new RequestError("Pick a model to go on with the imported chats (provider/model).");
    let parsed: ReturnType<typeof readClaudeExport>;
    try {
      parsed = readClaudeExport(Buffer.concat(upload.chunks));
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
    const report: ClaudeImportReport = {
      conversations: parsed.conversations.length,
      added: 0,
      updated: 0,
      unchanged: 0,
      empty: parsed.empty,
      messages: 0,
      artifacts: 0,
      attachments: 0,
      missingFiles: 0,
      projects: parsed.projects.length,
      problems: parsed.problems,
    };
    for (const conversation of parsed.conversations) {
      report.messages += conversation.messages.filter(
        (m) => m.role === "user" || m.role === "assistant",
      ).length;
      report.artifacts += conversation.artifacts;
      report.attachments += conversation.attachments;
      report.missingFiles += conversation.missingFiles;
      if (!report.firstAt || conversation.createdAt < report.firstAt) report.firstAt = conversation.createdAt;
      if (!report.lastAt || conversation.updatedAt > report.lastAt) report.lastAt = conversation.updatedAt;
      const before = this.#existing(userId, CONVERSATION, conversation.externalId);
      if (!before) report.added++;
      else if (before.source_updated_at < conversation.updatedAt) report.updated++;
      else report.unchanged++;
    }
    if (params.dryRun) return report;

    const importedAt = this.now().toISOString();
    this.store.transaction(() => {
      for (const conversation of parsed.conversations)
        this.#write(userId, CONVERSATION, conversation, params.model.trim(), importedAt);
      if (params.projects) for (const project of parsed.projects) this.#project(userId, project, importedAt);
    });
    this.#uploads.delete(params.uploadId);
    this.changed();
    return report;
  }

  /**
   * Reads Claude Code's folder `root` on this computer (ADR 0029). A dry run only counts; otherwise each
   * session becomes (or updates) a chat in the folder it worked in, as `claude` does for an export, kept out
   * of the conversation list (ADR 0047), and with `memories` each memory file new or changed since the last
   * read becomes a card; a changed file's card replaces the one it made before. Throwaway sessions and
   * folders (`isScratch`) and the sessions of Vidar's own Claude Code runs are left out.
   */
  claudeCode(
    userId: string,
    params: { dryRun: boolean; model: string; memories?: boolean },
    root: string,
    memories: ImportMemories,
  ): ClaudeCodeImportReport {
    if (!MODEL_REF.test(params.model.trim()))
      throw new RequestError("Pick a model to go on with the imported chats (provider/model).");
    let data: ReturnType<typeof readClaudeCode>;
    try {
      data = readClaudeCode(root);
    } catch (error) {
      throw new RequestError(
        `Claude Code's folder could not be read: ${error instanceof Error ? error.message : error}`,
      );
    }
    const runSessions = this.db.runSessions();
    data.sessions = data.sessions.filter((session) => !this.#skipped(userId, session, runSessions));
    data.memories = data.memories.filter((memory) => !isScratch(memory.folder, memory.cwd, this.tempDir));
    const report: ClaudeCodeImportReport = {
      conversations: data.sessions.length,
      added: 0,
      updated: 0,
      unchanged: 0,
      empty: data.empty,
      messages: 0,
      toolCalls: 0,
      folders: new Set(data.sessions.flatMap((session) => (session.cwd ? [session.cwd] : []))).size,
      memories: data.memories.length,
      memoriesChanged: 0,
      problems: data.problems,
    };
    for (const session of data.sessions) {
      report.messages += session.messages.filter((m) => m.role === "user" || m.role === "assistant").length;
      report.toolCalls += session.toolCalls;
      if (!report.firstAt || session.createdAt < report.firstAt) report.firstAt = session.createdAt;
      if (!report.lastAt || session.updatedAt > report.lastAt) report.lastAt = session.updatedAt;
      const before = this.#existing(userId, SESSION, session.externalId);
      if (!before) report.added++;
      else if (before.source_updated_at < session.updatedAt) report.updated++;
      else report.unchanged++;
    }
    const changedMemories = data.memories.filter((memory) => {
      const before = this.store.find(userId, MEMORY_FILE, memory.externalId);
      return !before || before.source_updated_at < memory.updatedAt;
    });
    report.memoriesChanged = changedMemories.length;
    if (params.dryRun) return report;

    const importedAt = this.now().toISOString();
    this.store.transaction(() => {
      for (const session of data.sessions)
        this.#write(userId, SESSION, session, params.model.trim(), importedAt, folderOf(session.cwd));
    });
    if (params.memories) {
      this.#memories(userId, changedMemories, memories, importedAt);
      this.#scopeOld(userId, data.memories, memories);
    }
    return report;
  }

  /**
   * Whether a Claude Code session is left out: throwaway work, a session a Vidar run already shows, or one
   * the owner cleared that Claude Code has not written to since.
   */
  #skipped(userId: string, session: ImportedSession, runSessions: ReadonlySet<string>): boolean {
    if (runSessions.has(session.externalId) || isScratch(session.folder ?? "", session.cwd, this.tempDir))
      return true;
    const cleared = this.store.find(userId, CLEARED_SESSION, session.externalId);
    return cleared !== undefined && session.updatedAt <= cleared.source_updated_at;
  }

  /**
   * The owner is about to delete these chats (ADR 0049): each one that keeps a Claude Code session is
   * remembered as cleared, so a later read of Claude Code's folder does not bring the session back as it was.
   * Answers how many sessions that was.
   */
  clearSessions(userId: string, chatIds: ReadonlySet<string>): number {
    const importedAt = this.now().toISOString();
    let cleared = 0;
    this.store.transaction(() => {
      for (const row of this.store.list(userId, SESSION)) {
        if (!chatIds.has(row.target_id)) continue;
        this.store.put({
          owner: userId,
          source: CLEARED_SESSION,
          externalId: row.external_id,
          targetId: row.target_id,
          sourceUpdatedAt: row.source_updated_at,
          importedAt,
          importedSeq: row.imported_seq,
        });
        cleared++;
      }
    });
    return cleared;
  }

  /** Whether the chat keeps a Claude Code session (ADR 0047). */
  isSession(chatId: string): boolean {
    return this.store.importedAt(chatId)?.source === SESSION;
  }

  /** The chat that keeps a Claude Code session, while it exists. */
  sessionChat(userId: string, sessionId: string): string | undefined {
    return this.#existing(userId, SESSION, sessionId)?.target_id;
  }

  /** `userId`'s Claude Code sessions kept as chats, the one Claude Code wrote to last first. */
  sessions(userId: string): { sessionId: string; chatId: string; updatedAt: string }[] {
    return this.store
      .list(userId, SESSION)
      .filter((row) => this.db.getChat(row.target_id) !== undefined)
      .map((row) => ({
        sessionId: row.external_id,
        chatId: row.target_id,
        updatedAt: row.source_updated_at,
      }));
  }

  /**
   * One Claude Code session read again while it goes on (ADR 0029). When its chat still holds exactly what
   * was imported and the session only gained messages at its end, those are appended and shown in threads
   * opened from a search at once; otherwise it is written as an import would. A session `claudeCode` leaves
   * out stays out. Answers whether anything changed.
   */
  followSession(userId: string, session: ImportedSession, model: string): boolean {
    if (this.#skipped(userId, session, this.db.runSessions())) return false;
    const before = this.#existing(userId, SESSION, session.externalId);
    if (before && before.source_updated_at >= session.updatedAt) return false;
    const importedAt = this.now().toISOString();
    const stored = before ? this.db.listChatMessages(before.target_id) : [];
    const extends_ =
      before !== undefined &&
      (stored.at(-1)?.seq ?? 0) === before.imported_seq &&
      stored.length <= session.messages.length &&
      stored.every((row, index) => {
        const message = session.messages[index];
        return message?.role === row.role && message.text === row.text && message.at === row.at;
      });
    if (!before || !extends_) {
      this.store.transaction(() =>
        this.#write(userId, SESSION, session, model, importedAt, folderOf(session.cwd)),
      );
      return true;
    }
    const chatId = before.target_id;
    const added: ChatMessageRow[] = [];
    this.store.transaction(() => {
      let seq = stored.length;
      for (const message of session.messages.slice(stored.length)) {
        const row: ChatMessageRow = { seq: ++seq, at: message.at, role: message.role, text: message.text };
        if (message.event) row.event = message.event;
        this.db.appendChatMessage(chatId, row);
        if ((message.role === "user" || message.role === "assistant") && message.text.trim())
          this.store.index(chatId, seq, message.role, session.title, message.text);
        added.push(row);
      }
      const chat = this.db.getChat(chatId);
      if (chat) this.db.updateChat({ ...chat, title: session.title, updatedAt: session.updatedAt });
      this.store.put({
        owner: userId,
        source: SESSION,
        externalId: session.externalId,
        targetId: chatId,
        sourceUpdatedAt: session.updatedAt,
        importedAt,
        importedSeq: seq,
      });
    });
    for (const row of added) this.onMessage?.(chatId, row as ChatMessage);
    return true;
  }

  /**
   * Where a Claude Code memory file belongs (ADR 0047): the registered project its folder works in. Claude
   * Code keeps memory per project, so guidance on how to work (a `feedback` file, a preference) is that
   * project's; without a registered project it is a lesson, found by recall, not read by every session.
   */
  #scope(memory: ImportedMemory): { projectId?: string; kind?: ImportedMemory["kind"] } {
    const folder = folderOf(memory.cwd);
    const projectId = folder === undefined ? undefined : projectFor(folder, this.db.listProjects())?.id;
    if (projectId !== undefined) return { projectId, ...(memory.kind ? { kind: memory.kind } : {}) };
    return memory.kind === "preference" ? { kind: "lesson" } : memory.kind ? { kind: memory.kind } : {};
  }

  /**
   * Preference cards imported from memory files before ADR 0047 were read by every session: once, each one
   * still as it was imported moves into its project (or becomes a lesson), as a new import would place it.
   */
  #scopeOld(userId: string, files: readonly ImportedMemory[], memories: ImportMemories): void {
    if (this.db.getUiValue(SCOPED_KEY) === true) return;
    const cards = new Map(
      memories.search(userId, "", undefined, Number.MAX_SAFE_INTEGER).map((card) => [card.id, card]),
    );
    for (const file of files) {
      const id = this.store.find(userId, MEMORY_FILE, file.externalId)?.target_id;
      const card = id === undefined ? undefined : cards.get(id);
      if (card?.source !== "claude-code" || card.kind !== "preference" || card.projectId !== undefined)
        continue;
      const { updatedAt: _updatedAt, ...draft } = card;
      try {
        memories.save(userId, { ...draft, ...this.#scope(file) });
      } catch {
        // Changed meanwhile: left as it is.
      }
    }
    this.db.setUiValue(SCOPED_KEY, true);
  }

  /** Memory files new or changed since they were last read, as cards; a changed file's card replaces its old one. */
  #memories(
    userId: string,
    changed: readonly ImportedMemory[],
    memories: ImportMemories,
    importedAt: string,
  ): void {
    for (const memory of changed) {
      const before = this.store.find(userId, MEMORY_FILE, memory.externalId);
      const text =
        memory.text.length > MEMORY_TEXT_CHARS
          ? `${memory.text.slice(0, MEMORY_TEXT_CHARS - 1)}…`
          : memory.text;
      let card: ReturnType<typeof memories.retain>;
      try {
        card = memories.retain(userId, text, memory.tags, {
          title: memory.title,
          ...this.#scope(memory),
          ...(before ? { replaces: before.target_id } : {}),
          source: "claude-code",
        });
      } catch {
        // A file the memory store refuses (a password or key in it) is not imported; the others are.
        continue;
      }
      this.store.put({
        owner: userId,
        source: MEMORY_FILE,
        externalId: memory.externalId,
        targetId: card.id,
        sourceUpdatedAt: memory.updatedAt,
        importedAt,
        importedSeq: 0,
      });
    }
  }

  /** The import record of a conversation whose chat still exists. */
  #existing(userId: string, source: string, externalId: string): ImportRow | undefined {
    const row = this.store.find(userId, source, externalId);
    return row && this.db.getChat(row.target_id) ? row : undefined;
  }

  #write(
    userId: string,
    source: string,
    conversation: ImportedConversation,
    model: string,
    importedAt: string,
    cwd?: string,
  ): void {
    const before = this.#existing(userId, source, conversation.externalId);
    if (before && before.source_updated_at >= conversation.updatedAt) return;
    let chatId: string;
    const lastSeq = before ? (this.db.listChatMessages(before.target_id).at(-1)?.seq ?? 0) : 0;
    if (before && lastSeq === before.imported_seq) {
      // Not continued in Vidar: the newer copy replaces the older one in the same chat.
      chatId = before.target_id;
      this.store.clearMessages(chatId);
      this.store.unindex(chatId);
      const row = this.db.getChat(chatId);
      if (row) this.db.updateChat({ ...row, title: conversation.title, updatedAt: conversation.updatedAt });
    } else {
      chatId = crypto.randomUUID();
      this.db.insertChat({
        id: chatId,
        title: conversation.title,
        ownerUserId: userId,
        model,
        ...(cwd === undefined ? {} : { cwd }),
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        costIsEstimate: false,
        // Imported history is private: never sent to Telegram or WhatsApp.
        forward: false,
      });
    }
    let seq = 0;
    for (const message of conversation.messages) {
      const row: ChatMessageRow = { seq: ++seq, at: message.at, role: message.role, text: message.text };
      if (message.event) row.event = message.event;
      this.db.appendChatMessage(chatId, row);
      if ((message.role === "user" || message.role === "assistant") && message.text.trim())
        this.store.index(chatId, seq, message.role, conversation.title, message.text);
    }
    this.store.put({
      owner: userId,
      source,
      externalId: conversation.externalId,
      targetId: chatId,
      sourceUpdatedAt: conversation.updatedAt,
      importedAt,
      importedSeq: seq,
    });
  }

  #project(userId: string, project: ImportedProject, importedAt: string): void {
    const before = this.store.find(userId, PROJECT, project.externalId);
    const note = projectNote(project);
    const existing = before ? this.db.getNote(userId, before.target_id) : undefined;
    if (existing && before && before.source_updated_at >= project.updatedAt) return;
    const noteId = existing
      ? this.db.updateNote(userId, existing.id, existing.revision, note.title, note.text)
        ? existing.id
        : undefined
      : this.db.createNote(userId, note.title, note.text).id;
    if (!noteId) return;
    this.store.put({
      owner: userId,
      source: PROJECT,
      externalId: project.externalId,
      targetId: noteId,
      sourceUpdatedAt: project.updatedAt,
      importedAt,
      importedSeq: 0,
    });
  }

  /** Where the chat came from, if it was imported. */
  imported(chatId: string): ChatImported | undefined {
    const row = this.store.importedAt(chatId);
    if (!row) return undefined;
    return { source: row.source === SESSION ? "claude-code" : "claude", at: row.imported_at };
  }

  /** `userId`'s imported messages matching `query`, best first, one or more per chat. */
  search(userId: string, query: string, limit: number): ChatSearchHit[] {
    const match = searchQuery(query);
    if (!match) return [];
    return this.store.search(match, userId, limit).flatMap((hit) => {
      const at = this.store.messageAt(hit.chat_id, hit.seq);
      if (!at) return [];
      return [
        {
          chatId: hit.chat_id,
          title: hit.title,
          seq: hit.seq,
          at,
          role: hit.role === "assistant" ? "assistant" : "user",
          excerpt: excerpt(hit.text, query),
        } satisfies ChatSearchHit,
      ];
    });
  }
}
