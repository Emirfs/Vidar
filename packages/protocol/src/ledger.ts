/** The ledger: what every model call cost, by hour, engine, model, account, folder, bot and chat; and daily budgets. */
import { z } from "zod";

/** Where usage was counted: Vidar's own engine, a chat, memory selection, answering another computer's consultation, or another engine's session logs. */
export const LedgerSource = z.enum(["vidar", "chat", "memory", "consult", "claude-code", "omp"]);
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
 * What happens at 100%: `alert` only says so; `block` refuses Vidar's further calls in scope until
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

/** One group of usage: the same hour, source, provider, model, account, folder, user, bot and conversation. */
export const LedgerRow = z.object({
  /** Start of the hour the calls finished in (UTC). */
  hour: z.iso.datetime(),
  source: LedgerSource,
  provider: z.string().optional(),
  model: z.string(),
  accountId: z.string().optional(),
  /** The folder the work happened in, when known. */
  cwd: z.string().optional(),
  /** Whose run or chat made the calls; absent for calls read from other engines' logs (the owner's). */
  userId: z.string().optional(),
  /** The bot whose chat made the calls (its memory distillation too); absent for everything else. */
  botId: z.string().optional(),
  /** The chat or run that made the calls; absent for other engines' logs. */
  sessionId: z.string().optional(),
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

/** A chat or run named in the rows, by its title, while it still exists. */
export const LedgerSession = z.object({
  id: z.string(),
  kind: z.enum(["chat", "run"]),
  title: z.string(),
});
export type LedgerSession = z.infer<typeof LedgerSession>;

export const LedgerReport = z.object({
  /** The rows cover the calls from the start of this hour on. */
  from: z.iso.datetime(),
  /** Oldest hour first. */
  rows: z.array(LedgerRow),
  sessions: z.array(LedgerSession),
  /** When the other engines' logs were last read. */
  importedAt: z.iso.datetime().optional(),
});
export type LedgerReport = z.infer<typeof LedgerReport>;
