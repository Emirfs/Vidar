/**
 * Chats: plain conversations with a model through cockpit's accounts. Unlike a run, a chat has no
 * project and no tools, never ends, and can be continued (with any model) at any time.
 */
import { z } from "zod";

/** working: the model is answering · idle: the chat takes the next message. */
export const ChatStatus = z.enum(["idle", "working"]);
export type ChatStatus = z.infer<typeof ChatStatus>;

export const ChatSummary = z.object({
  id: z.string(),
  /** First line of the first message until the user renames it. */
  title: z.string(),
  /** `provider/modelId` the next message goes to. */
  model: z.string(),
  /** A specific account, or omitted for the provider's rotation. */
  accountId: z.string().optional(),
  status: ChatStatus,
  createdAt: z.iso.datetime(),
  /** Time of the last message; the chat list is ordered by it. */
  updatedAt: z.iso.datetime(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  costIsEstimate: z.boolean(),
});
export type ChatSummary = z.infer<typeof ChatSummary>;

/**
 * user / assistant: the conversation · error: a failed answer, not sent to the model again ·
 * note: what happened around an answer (account switch, stopped), not sent to the model.
 */
export const ChatRole = z.enum(["user", "assistant", "error", "note"]);
export type ChatRole = z.infer<typeof ChatRole>;

export const ChatMessage = z.object({
  seq: z.number().int(),
  at: z.iso.datetime(),
  role: ChatRole,
  text: z.string(),
  /** assistant only: the model that wrote it, as `provider/modelId`. */
  model: z.string().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;
