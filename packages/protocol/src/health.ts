/**
 * Health: what is broken right now, in one list on Home, before the owner finds it in `service.log`. The
 * service builds it from schedules whose fires fail or are held, accounts whose calls are refused, and the
 * latest failed turns and model calls. An item goes when its cause clears or when the owner dismisses it.
 */
import { z } from "zod";
import { request } from "./request.ts";

/** `error` lights the Home badge; `warning` only shows in the list. */
export const HealthSeverity = z.enum(["error", "warning"]);
export type HealthSeverity = z.infer<typeof HealthSeverity>;

/** schedule: its fires fail or are held · account: its calls are refused · failure: a turn or a model call failed. */
export const HealthKind = z.enum(["schedule", "account", "failure"]);
export type HealthKind = z.infer<typeof HealthKind>;

/** What the item is about, so a client can open it. */
export const HealthRef = z.object({
  kind: z.enum(["schedule", "account", "run", "chat"]),
  id: z.string(),
});
export type HealthRef = z.infer<typeof HealthRef>;

export const HealthItem = z.object({
  /** Stable while the same cause holds, so a dismissal sticks until the cause clears and comes back. */
  id: z.string(),
  kind: HealthKind,
  severity: HealthSeverity,
  /** The name of what is in trouble: the schedule's, the account's, the conversation's. */
  title: z.string(),
  /** What went wrong, in the words of the failure. */
  detail: z.string(),
  /** When it was last seen. */
  at: z.iso.datetime(),
  ref: HealthRef.optional(),
});
export type HealthItem = z.infer<typeof HealthItem>;

/** Hides a health item until its cause clears (owner only). */
export const HealthDismiss = request("health_dismiss", { itemId: z.string() });
