/** Messaging gateways as clients see them: never the bot token. F4 has Telegram. */
import { z } from "zod";

/** What the Telegram gateway tells the paired chat about, each switchable. */
export const TelegramNotify = z.object({
  /** A run or chat needs an approval or asks a question (with buttons to answer). */
  approvals: z.boolean(),
  /** A run finished its turn or failed; a chat answered (except chats written from Telegram). */
  finished: z.boolean(),
  /** A daily budget passed 80% or 100%. */
  budgets: z.boolean(),
  /** A schedule fired: its run's or chat's result, or why it could not start. */
  schedules: z.boolean(),
  /** A task's run finished its turn (the task is ready for review) or failed. */
  tasks: z.boolean(),
});
export type TelegramNotify = z.infer<typeof TelegramNotify>;

/**
 * not_configured: no bot token · connecting: the token is stored and the bot is reaching Telegram ·
 * connected: polling works · error: Telegram refused the token or cannot be reached (retried with backoff
 * unless the token was refused).
 */
export const TelegramState = z.enum(["not_configured", "connecting", "connected", "error"]);
export type TelegramState = z.infer<typeof TelegramState>;

export const TelegramView = z.object({
  state: TelegramState,
  /** The bot's @username, once Telegram confirmed the token. */
  botUsername: z.string().optional(),
  error: z.string().optional(),
  /** Display name of the paired chat; absent until someone pairs. */
  owner: z.string().optional(),
  /** The one-time code that pairs a chat (`/start <code>`), while one is open. */
  pairingCode: z.string().optional(),
  pairingExpiresAt: z.iso.datetime().optional(),
  notify: TelegramNotify,
});
export type TelegramView = z.infer<typeof TelegramView>;
