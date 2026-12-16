import { z } from "zod";
/** What a memory card holds (ADR 0028): its kind says how the agent uses it. */
export const MemoryKind = z.enum(["fact", "decision", "preference", "lesson", "project", "task", "log"]);
export type MemoryKind = z.infer<typeof MemoryKind>;

export const MemoryDraft = z.object({
  /** A UUID for entries written on the memory page; `m-xxxxxxxx` for the agent's cards. */
  id: z.string().min(1).max(80),
  revision: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(120),
  text: z.string().trim().min(1).max(4000),
  /** Where it came from: a person's note, or the agent's session (`chat:<id>`, `run:<id>`). */
  source: z.string().trim().min(1).max(500),
  projectId: z.string().optional(),
  expiresAt: z.iso.datetime().optional(),
  // Card fields (ADR 0028): all optional, so entries from before stay valid.
  kind: MemoryKind.optional(),
  tags: z.array(z.string()).max(20).optional(),
  /** Sent to every new session in the fixed memory block. */
  pinned: z.boolean().optional(),
  /** How sure the writer was, 0–1; distilled cards say so. */
  confidence: z.number().min(0).max(1).optional(),
  /** How often recall returned it and the agent then read it whole (`get`): what learning weighs. */
  uses: z.number().int().nonnegative().optional(),
  /** A newer card that replaces this one: kept for the timeline, left out of recall. */
  supersededBy: z.string().optional(),
  /** Written by the session-end distillation, not by a call of the agent (M2). */
  distilled: z.boolean().optional(),
  createdAt: z.iso.datetime().optional(),
});
export const MemoryEntry = MemoryDraft.extend({
  revision: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
});
export type MemoryDraft = z.infer<typeof MemoryDraft>;
export type MemoryEntry = z.infer<typeof MemoryEntry>;

/**
 * Where a card came from, as the memory page filters it (ADR 0047): distilled from or imported out of Claude
 * Code (`claude-code`, `claude-code:<session>`), written by Vidar's agent or its distillation of a chat or
 * run (`agent`, `chat:<id>`, `run:<id>`), or by hand on the memory page (any other source the person typed).
 */
export const MemoryOrigin = z.enum(["claude-code", "vidar", "manual"]);
export type MemoryOrigin = z.infer<typeof MemoryOrigin>;

export function memoryOrigin(source: string | undefined): MemoryOrigin {
  if (source === "claude-code" || source?.startsWith("claude-code:")) return "claude-code";
  if (source === "agent" || source?.startsWith("chat:") || source?.startsWith("run:")) return "vidar";
  return "manual";
}

/** Null means index-only: selecting or searching memories sends no model request. */
export const MemoryRoute = z.object({
  accountId: z.string().min(1).max(200),
  model: z
    .string()
    .regex(/^[^/\s]+\/\S+$/)
    .max(250),
});
export type MemoryRoute = z.infer<typeof MemoryRoute>;
/** Who put a card into their context (recall, a whole-card read, `/recall`), how often and when last. */
export const MemoryRecall = z.object({
  memoryId: z.string(),
  /** The bot whose chat recalled it, or `direct` for the user's own chats and runs (no bot behind them). */
  by: z.string(),
  count: z.number().int().positive(),
  lastAt: z.iso.datetime(),
});
export type MemoryRecall = z.infer<typeof MemoryRecall>;
/** What `MemoryRecall.by` says for a chat or run with no bot behind it. */
export const DIRECT_RECALL = "direct";
/** The most recallers `memory_list` sends per card, the latest first. */
export const RECALLERS_PER_CARD = 12;
export const MemoryExcerpt = z.object({ title: z.string(), text: z.string(), source: z.string() });
export type MemoryExcerpt = z.infer<typeof MemoryExcerpt>;
