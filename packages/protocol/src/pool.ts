/**
 * The team memory pool: memories a member offered to the team and the owner reviewed. A personal memory
 * never enters it by itself; its author proposes one revision of it, and only approved items are read by
 * others. See docs/learn/how-does-team-memory-get-reviewed.md.
 */
import { z } from "zod";

export const PoolStatus = z.enum(["pending", "approved", "rejected"]);
export type PoolStatus = z.infer<typeof PoolStatus>;

export const PoolItem = z.object({
  id: z.uuid(),
  title: z.string(),
  text: z.string(),
  /** The source the author recorded on the personal memory. */
  source: z.string(),
  /** Readable by that project's room members only; absent: by the whole team. */
  projectId: z.string().optional(),
  author: z.string(),
  authorName: z.string(),
  status: PoolStatus,
  /** The personal memory and the exact revision that was copied. */
  origin: z.object({ memoryId: z.uuid(), revision: z.number().int().positive() }),
  proposedAt: z.iso.datetime(),
  reviewer: z.string().optional(),
  reviewedAt: z.iso.datetime().optional(),
  reviewNote: z.string().optional(),
});
export type PoolItem = z.infer<typeof PoolItem>;

export const PoolAction = z.enum(["proposed", "approved", "rejected", "deleted"]);
export const PoolAudit = z.object({
  seq: z.number().int().positive(),
  itemId: z.uuid(),
  actor: z.string(),
  action: PoolAction,
  at: z.iso.datetime(),
  note: z.string().optional(),
});
export type PoolAudit = z.infer<typeof PoolAudit>;

/** What `pool_list` answers: items the asker may see, and the audit trail for the owner only. */
export const PoolPage = z.object({
  items: z.array(PoolItem).max(30),
  audit: z.array(PoolAudit).max(50).optional(),
});
export type PoolPage = z.infer<typeof PoolPage>;
