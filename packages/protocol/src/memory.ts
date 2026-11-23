import { z } from "zod";
export const MemoryDraft = z.object({
  id: z.uuid(),
  revision: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(120),
  text: z.string().trim().min(1).max(4000),
  source: z.string().trim().min(1).max(500),
  projectId: z.string().optional(),
  expiresAt: z.iso.datetime().optional(),
});
export const MemoryEntry = MemoryDraft.extend({
  revision: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
});
export type MemoryDraft = z.infer<typeof MemoryDraft>;
export type MemoryEntry = z.infer<typeof MemoryEntry>;

/** Null means index-only: selecting or searching memories sends no model request. */
export const MemoryRoute = z.object({
  accountId: z.string().min(1).max(200),
  model: z
    .string()
    .regex(/^[^/\s]+\/\S+$/)
    .max(250),
});
export type MemoryRoute = z.infer<typeof MemoryRoute>;
export const MemoryExcerpt = z.object({ title: z.string(), text: z.string(), source: z.string() });
export type MemoryExcerpt = z.infer<typeof MemoryExcerpt>;
