/** The ledger: what every model call cost, by day, engine, model, account and folder; and daily budgets. */
import { z } from "zod";

/** Where usage was counted: cockpit's own engine, a chat, memory selection, answering another computer's consultation, or another engine's session logs. */
export const LedgerSource = z.enum(["cockpit", "chat", "memory", "consult", "claude-code", "omp"]);
export type LedgerSource = z.infer<typeof LedgerSource>;

/** What a budget limits: all spend, one provider, one account, or one user's spend. */
export const BudgetScope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("total") }),
  z.object({ kind: z.literal("provider"), provider: z.string().min(1) }),
  z.object({ kind: z.literal("account"), accountId: z.string().min(1) }),
  /** The calls of one user's runs and chats; the owner's include the other engines' logs. */
  z.object({ kind: z.literal("user"), userId: z.string().min(1) }),
]);
export type BudgetScope = z.infer<typeof BudgetScope>;

/**
 * What happens at 100%: `alert` only says so; `block` refuses cockpit's further calls in scope until
 * midnight; `fallback` sends them to `fallbackModel` instead.
 */
export const BudgetAction = z.enum(["alert", "block", "fallback"]);
export type BudgetAction = z.infer<typeof BudgetAction>;

export const Budget = z
  .object({
    id: z.string(),
    scope: BudgetScope,
    /** Billed dollars per local day. Estimated spend (subscriptions) does not count. */
    dailyUsd: z.number().positive(),
    action: BudgetAction,
    /** `provider/modelId`, for `fallback`. */
    fallbackModel: z.string().min(1).optional(),
  })
  .refine((b) => b.action !== "fallback" || b.fallbackModel, {
    message: "A fallback budget needs a model to fall back to",
    path: ["fallbackModel"],
  });
export type Budget = z.infer<typeof Budget>;

/** A budget with today's spend: `warning` from 80%, `reached` from 100%. */
export const BudgetView = z.object({
  budget: Budget,
  spentUsd: z.number().nonnegative(),
  state: z.enum(["ok", "warning", "reached"]),
});
export type BudgetView = z.infer<typeof BudgetView>;

/** One group of usage: the same source, provider, model, account and folder. */
export const LedgerRow = z.object({
  source: LedgerSource,
  provider: z.string().optional(),
  model: z.string(),
  accountId: z.string().optional(),
  /** The folder the work happened in, when known. */
  cwd: z.string().optional(),
  /** Whose run or chat made the calls; absent for calls read from other engines' logs (the owner's). */
  userId: z.string().optional(),
  calls: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  /** Money spent: API-key calls. */
  billedUsd: z.number().nonnegative(),
  /** API-price estimate of calls under a subscription or read from another engine's logs. */
  estimatedUsd: z.number().nonnegative(),
  /** Calls whose model has no known price; their cost is missing from both sums. */
  unpricedCalls: z.number().int().nonnegative(),
});
export type LedgerRow = z.infer<typeof LedgerRow>;

export const LedgerDay = z.object({
  /** Local date, `YYYY-MM-DD`. */
  day: z.string(),
  billedUsd: z.number().nonnegative(),
  estimatedUsd: z.number().nonnegative(),
  tokens: z.number().int().nonnegative(),
});
export type LedgerDay = z.infer<typeof LedgerDay>;

export const LedgerReport = z.object({
  /** First and last local day covered by `rows`, inclusive. */
  from: z.string(),
  to: z.string(),
  /** Every day of the chart range, oldest first, including days without usage. */
  days: z.array(LedgerDay),
  rows: z.array(LedgerRow),
  /** When the other engines' logs were last read. */
  importedAt: z.iso.datetime().optional(),
});
export type LedgerReport = z.infer<typeof LedgerReport>;
