/**
 * Conversations brought in from Claude (ADR 0025). An export arrives in chunks (`import_upload`), is read by
 * `readClaudeExport` and becomes chats of the importing user: their messages at Claude's times, artifacts as
 * `artifact` events, never forwarded to the gateways. `imports` remembers what came from where, so a newer
 * export only brings what changed; `chat_search` indexes the imported text for search and recall.
 */
import type { Database } from "bun:sqlite";
import {
  CHAT_HIT_CHARS,
  type ChatImported,
  type ChatSearchHit,
  type ClaudeImportReport,
  IMPORT_MAX_BYTES,
  NOTE_TEXT_CHARS,
  NOTE_TITLE_CHARS,
} from "@cockpit/protocol";
import { type ImportedConversation, type ImportedProject, readClaudeExport } from "./claude-export.ts";
import type { ChatMessageRow, ServiceDatabase } from "./db.ts";
import { searchQuery } from "./designs.ts";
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

/** `imports.source` of a Claude conversation (target: a chat) and of a Claude project (target: a note). */
const CONVERSATION = "claude";
const PROJECT = "claude-project";
/** An upload nobody added to for this long is dropped. */
const UPLOAD_IDLE_MS = 10 * 60_000;
const MODEL_REF = /^[^/\s]+\/\S+$/;

interface ImportRow {
  target_id: string;
  source_updated_at: string;
  imported_at: string;
  imported_seq: number;
}

export interface ImportStore {
  find(owner: string, source: string, externalId: string): ImportRow | undefined;
  put(row: {
    owner: string;
    source: string;
    externalId: string;
    targetId: string;
    sourceUpdatedAt: string;
    importedAt: string;
    importedSeq: number;
  }): void;
  /** When the chat was imported, if it was. */
  importedAt(chatId: string): string | undefined;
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
  const put = db.query(
    `INSERT INTO imports (owner_user_id, source, external_id, target_id, source_updated_at, imported_at, imported_seq)
     VALUES ($owner, $source, $external, $target, $updated, $imported, $seq)
     ON CONFLICT(owner_user_id, source, external_id) DO UPDATE SET target_id = excluded.target_id,
       source_updated_at = excluded.source_updated_at, imported_at = excluded.imported_at, imported_seq = excluded.imported_seq`,
  );
  const importedAt = db.query<{ imported_at: string }, [string]>(
    `SELECT imported_at FROM imports WHERE target_id = ? AND source = '${CONVERSATION}'`,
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
    importedAt: (chatId) => importedAt.get(chatId)?.imported_at,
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

  constructor(
    private readonly db: ServiceDatabase,
    private readonly store: ImportStore,
    /** The chat list changed. */
    private readonly changed: () => void,
    private readonly now: () => Date = () => new Date(),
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
   * are written again (or, when the chat was continued in cockpit since, added beside it), and the upload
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
      const before = this.#existing(userId, conversation.externalId);
      if (!before) report.added++;
      else if (before.source_updated_at < conversation.updatedAt) report.updated++;
      else report.unchanged++;
    }
    if (params.dryRun) return report;

    const importedAt = this.now().toISOString();
    this.store.transaction(() => {
      for (const conversation of parsed.conversations)
        this.#write(userId, conversation, params.model.trim(), importedAt);
      if (params.projects) for (const project of parsed.projects) this.#project(userId, project, importedAt);
    });
    this.#uploads.delete(params.uploadId);
    this.changed();
    return report;
  }

  /** The import record of a conversation whose chat still exists. */
  #existing(userId: string, externalId: string): ImportRow | undefined {
    const row = this.store.find(userId, CONVERSATION, externalId);
    return row && this.db.getChat(row.target_id) ? row : undefined;
  }

  #write(userId: string, conversation: ImportedConversation, model: string, importedAt: string): void {
    const before = this.#existing(userId, conversation.externalId);
    if (before && before.source_updated_at >= conversation.updatedAt) return;
    let chatId: string;
    const lastSeq = before ? (this.db.listChatMessages(before.target_id).at(-1)?.seq ?? 0) : 0;
    if (before && lastSeq === before.imported_seq) {
      // Not continued in cockpit: the newer copy replaces the older one in the same chat.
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
      source: CONVERSATION,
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
    const at = this.store.importedAt(chatId);
    return at ? { source: "claude", at } : undefined;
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
