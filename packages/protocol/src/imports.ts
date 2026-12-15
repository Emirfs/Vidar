/**
 * Conversations brought in from Claude (ADR 0025): the user's claude.ai data export (the zip from Settings ›
 * Privacy › Export data) becomes Vidar chats of theirs, marked as imported, found by search and recall.
 * The zip reaches the service in chunks over the WebSocket, so a picker, a drop on the window, the phone
 * and team members all send it the same way.
 */
import { z } from "zod";

/** Bytes of the zip in one `import_upload` (sent as base64, so a frame stays well under the 24 MiB limit). */
export const IMPORT_CHUNK_BYTES = 6 * 1024 * 1024;
/** The largest export the service takes in memory. */
export const IMPORT_MAX_BYTES = 512 * 1024 * 1024;
/** Characters a search answer quotes around each match. */
export const CHAT_HIT_CHARS = 600;

/** Where an imported chat came from (a claude.ai export, or Claude Code on this computer), and when. */
export const ChatImported = z.object({
  source: z.enum(["claude", "claude-code"]),
  at: z.iso.datetime(),
});
export type ChatImported = z.infer<typeof ChatImported>;

/** What an export holds (`dryRun`) or what an import did. */
export const ClaudeImportReport = z.object({
  /** Conversations with at least one message. */
  conversations: z.number().int().nonnegative(),
  /** Of those, new to Vidar, newer than the copy already here, and the same as it. */
  added: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  /** Conversations without a message, left out. */
  empty: z.number().int().nonnegative(),
  messages: z.number().int().nonnegative(),
  artifacts: z.number().int().nonnegative(),
  /** Documents whose text the export carries. */
  attachments: z.number().int().nonnegative(),
  /** Files the export names but does not include (images, PDFs uploaded as files). */
  missingFiles: z.number().int().nonnegative(),
  /** Claude projects; imported as private notes when asked. */
  projects: z.number().int().nonnegative(),
  firstAt: z.iso.datetime().optional(),
  lastAt: z.iso.datetime().optional(),
  /** What could not be read, at most a few lines. */
  problems: z.array(z.string()).max(20),
});
export type ClaudeImportReport = z.infer<typeof ClaudeImportReport>;

/**
 * What Claude Code keeps on the service's computer (ADR 0029): its sessions and its agent's memory files,
 * counted (`dryRun`) or as brought in.
 */
export const ClaudeCodeImportReport = z.object({
  /** Sessions with at least one message. */
  conversations: z.number().int().nonnegative(),
  added: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  /** Sessions without a message, left out. */
  empty: z.number().int().nonnegative(),
  messages: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  /** Folders the sessions worked in. */
  folders: z.number().int().nonnegative(),
  /** Memory files, and of those new or changed since the last import. */
  memories: z.number().int().nonnegative(),
  memoriesChanged: z.number().int().nonnegative(),
  firstAt: z.iso.datetime().optional(),
  lastAt: z.iso.datetime().optional(),
  problems: z.array(z.string()).max(20),
});
export type ClaudeCodeImportReport = z.infer<typeof ClaudeCodeImportReport>;

/**
 * The owner's switch for following Claude Code live (ADR 0029 §4): new sessions and new messages come in by
 * themselves, continued with `model`; `memories` brings memory files too.
 */
export const ClaudeCodeSyncSettings = z.object({
  on: z.boolean(),
  model: z.string().max(200),
  memories: z.boolean(),
});
export type ClaudeCodeSyncSettings = z.infer<typeof ClaudeCodeSyncSettings>;

/** A message of the caller's imported chats that matches a search. */
export const ChatSearchHit = z.object({
  chatId: z.string(),
  title: z.string(),
  seq: z.number().int(),
  at: z.iso.datetime(),
  role: z.enum(["user", "assistant"]),
  excerpt: z.string().max(CHAT_HIT_CHARS + 2),
});
export type ChatSearchHit = z.infer<typeof ChatSearchHit>;

const uploadId = z.uuid();

export const IMPORT_REQUESTS = {
  /** One chunk of an export, at its byte `offset`; chunks arrive in order. */
  import_upload: {
    uploadId,
    offset: z.number().int().nonnegative().max(IMPORT_MAX_BYTES),
    data: z
      .string()
      .min(1)
      .max(Math.ceil(IMPORT_CHUNK_BYTES / 3) * 4),
  },
  /**
   * Reads the uploaded export: with `dryRun` only counts it, else brings its conversations in as the
   * caller's chats (continued with `model`) and, with `projects`, its Claude projects as private notes.
   * Answered with `claudeImport`.
   */
  claude_import: {
    uploadId,
    dryRun: z.boolean(),
    model: z.string().min(1).max(200),
    projects: z.boolean().optional(),
  },
  /**
   * Reads Claude Code's folder on the service's computer (`~/.claude`): with `dryRun` only counts, else
   * brings its sessions in as the owner's chats (continued with `model`, in the session's folder) and, with
   * `memories`, its agent's memory files as memory cards. Answered with `claudeCodeImport`.
   */
  claude_code_import: {
    dryRun: z.boolean(),
    model: z.string().min(1).max(200),
    memories: z.boolean().optional(),
  },
  /** The owner's switch for following Claude Code live; in the state as `claudeCodeSync`. */
  claude_code_sync: {
    on: z.boolean(),
    model: z.string().min(1).max(200),
    memories: z.boolean(),
  },
  /** The caller's imported chats whose messages match `query`, best first (`chatHits`). */
  chat_search: { query: z.string().trim().min(2).max(200) },
  /**
   * The chat a Claude Code session is kept as (ADR 0047), for a memory card's "Open the session": answered
   * with `sessionChatId`, or an error once the session is gone.
   */
  claude_code_session: { sessionId: z.string().min(1).max(200) },
};
