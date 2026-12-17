/**
 * The ledger in the service: counts every model call Vidar makes as it finishes, reads other engines'
 * session logs every minute, and holds calls back when a budget says so (ADR 0008). Each call counts for the
 * user whose run or chat made it, and a member's calls may use only the accounts the owner shares (ADR 0015).
 */
import { join } from "node:path";
import { budgetViews, decide, findLogs, type LogKind, localDay, type Pricer, readLog } from "@vidar/ledger";
import {
  type Account,
  type AssistantMessage,
  type CallRequest,
  type Llm,
  type ModelCall,
  refusedCall,
} from "@vidar/llm";
import {
  type Budget,
  type BudgetView,
  classifyFailure,
  type LedgerReport,
  type LedgerSession,
  OWNER_USER_ID,
  type WorkspaceState,
} from "@vidar/protocol";
import type { ServiceDatabase, UserUsageRecord } from "./db.ts";
import { logFailure } from "./log.ts";

export interface LogRoot {
  kind: LogKind;
  root: string;
}

/** Where Claude Code and omp keep their session logs. */
export const defaultLogRoots = (home: string): LogRoot[] => [
  { kind: "claude-code", root: join(home, ".claude", "projects") },
  { kind: "omp", root: join(home, ".omp", "agent", "sessions") },
];

/** How often the other engines' logs are read again. */
const IMPORT_EVERY_MS = 60_000;

/** A distillation's session (`distill:chat:<id>`, `distill:run:<id>`) counts for the chat or run it distilled. */
const sessionOf = (sessionId: string): string =>
  /^distill:(?:chat|run):(.+)$/.exec(sessionId)?.[1] ?? sessionId;

/** What a budget covers, in words: "all spend", a provider's name, or an account's label in quotes. */
export function scopeLabel(budget: Budget, llm: Llm): string {
  switch (budget.scope.kind) {
    case "total":
      return "all spend";
    case "provider": {
      const { provider } = budget.scope;
      return llm.providers().find((p) => p.id === provider)?.name ?? provider;
    }
    case "account": {
      const { accountId } = budget.scope;
      return `"${llm.accounts().find((a) => a.id === accountId)?.label ?? "removed account"}"`;
    }
    case "user":
      return "one person's spend";
  }
}

export class Ledger {
  /** Called when usage or budgets change, so clients get a new state. */
  onChange: () => void = () => {};
  /** Hears how each metered call ended on the account that served it last (Health follows refused accounts). */
  onCallEnd: (account: Account, message: AssistantMessage) => void = () => {};
  private importedAt: string | undefined;
  private importing: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly price: Pricer;

  constructor(
    private readonly db: ServiceDatabase,
    private readonly llm: Llm,
    private readonly logRoots: readonly LogRoot[],
  ) {
    this.price = (provider, model, t) =>
      llm.price(provider, model, {
        input: t.inputTokens,
        output: t.outputTokens,
        cacheRead: t.cacheReadTokens,
        cacheWrite: t.cacheWriteTokens,
        cacheWrite1h: t.cacheWrite1hTokens,
      });
  }

  /** Every budget with today's spend; with `userId`, only that user's own budgets. */
  budgets(userId?: string, now = new Date()): BudgetView[] {
    const views = budgetViews(this.db.listBudgets(), this.db.daySpend(localDay(now)));
    return userId === undefined
      ? views
      : views.filter((v) => v.budget.scope.kind === "user" && v.budget.scope.userId === userId);
  }

  /** Today's spend over every source; with `userId`, that user's only. */
  spendToday(userId?: string, now = new Date()): WorkspaceState["spendToday"] {
    const spend = this.db.daySpend(localDay(now));
    return userId === undefined
      ? { billedUsd: spend.total, estimatedUsd: spend.estimated }
      : { billedUsd: spend.byUser.get(userId) ?? 0, estimatedUsd: spend.estimatedByUser.get(userId) ?? 0 };
  }

  setBudget(budget: Budget): void {
    this.db.setBudget(budget);
    this.onChange();
  }

  removeBudget(id: string): void {
    this.db.removeBudget(id);
    this.onChange();
  }

  /**
   * The ledger hour by hour from the start of `from`'s hour; with `userId`, that user's calls only. The chats
   * and runs the rows name come with their titles while they exist.
   */
  report(from: string, userId?: string): LedgerReport {
    const start = new Date(from);
    start.setUTCMinutes(0, 0, 0);
    const rows = this.db.ledgerRows(start.toISOString(), userId);
    const sessions: LedgerSession[] = [];
    for (const id of new Set(rows.flatMap((r) => (r.sessionId === undefined ? [] : [r.sessionId])))) {
      const chat = this.db.getChat(id);
      const run = chat ? undefined : this.db.getRun(id);
      if (chat) sessions.push({ id, kind: "chat", title: chat.title });
      else if (run) sessions.push({ id, kind: "run", title: run.title });
    }
    return {
      from: start.toISOString(),
      rows,
      sessions,
      ...(this.importedAt ? { importedAt: this.importedAt } : {}),
    };
  }

  /**
   * The same accounts and models, with every call counted when it finishes and checked against the
   * budgets before it starts. Engines and chats get this one, never the bare `Llm`.
   */
  meter(llm: Llm): Llm {
    return { ...llm, call: (request) => logFailedCall(this.call(llm, request), request.sessionId) };
  }

  /** No model/account fallback for private references. Identity is supplied by the authenticated service handler. */
  memoryCall(userId: string, request: CallRequest & { accountId: string }): ModelCall {
    return logFailedCall(
      this.call(this.llm, { ...request, onlyAccount: true }, undefined, userId),
      request.sessionId,
    );
  }

  /**
   * The user whose run or chat a call belongs to (a distillation's `distill:chat:<id>` or `distill:run:<id>`
   * too); the owner for anything else.
   */
  #userOf(sessionId: string): string {
    const id = sessionOf(sessionId);
    return (this.db.getRun(id) ?? this.db.getChat(id))?.ownerUserId ?? OWNER_USER_ID;
  }

  private call(llm: Llm, request: CallRequest, fellBackFrom?: string, memoryUser?: string): ModelCall {
    const provider = request.model.split("/", 1)[0] ?? "";
    const userId = memoryUser ?? this.#userOf(request.sessionId);
    // Members may use only the accounts the owner shares.
    const shared = userId === OWNER_USER_ID ? undefined : this.db.sharedAccounts();
    if (shared && request.accountId !== undefined && !shared.has(request.accountId))
      return refusedCall(request.model, "The owner has not shared this account with the team.");
    const views = this.budgets();
    const decision = decide(views, { provider, accountId: request.accountId, userId });
    if (decision.kind === "block") {
      const view = views.find((v) => v.budget.id === decision.budget.id);
      return refusedCall(
        request.model,
        `The daily budget for ${scopeLabel(decision.budget, this.llm)} is used up ($${view?.spentUsd.toFixed(2)} of $${decision.budget.dailyUsd.toFixed(2)}). Calls wait until midnight; raise or remove the budget under Usage › Details to go on now.`,
      );
    }
    if (decision.kind === "fallback" && !fellBackFrom) {
      if (memoryUser !== undefined)
        return refusedCall(request.model, "The memory route reached its budget. No fallback is allowed.");
      return this.call(llm, { ...request, model: decision.model, accountId: undefined }, request.model);
    }
    // Accounts over a blocking budget of their own are skipped, and for a member every account not shared;
    // rotation picks among the others.
    const skipAccounts = new Set(
      views
        .filter(
          (v) => v.state === "reached" && v.budget.action === "block" && v.budget.scope.kind === "account",
        )
        .map((v) => (v.budget.scope.kind === "account" ? v.budget.scope.accountId : "")),
    );
    if (shared)
      for (const account of llm.accounts()) if (!shared.has(account.id)) skipAccounts.add(account.id);
    const call = llm.call(skipAccounts.size > 0 ? { ...request, skipAccounts } : request);
    void call.result().then(
      (message) => {
        const account = call.account();
        if (account) this.onCallEnd(account, message);
        this.record(request, message, account, userId, memoryUser !== undefined);
      },
      () => {},
    );
    return call;
  }

  private record(
    request: CallRequest,
    message: Awaited<ReturnType<ModelCall["result"]>>,
    account: ReturnType<ModelCall["account"]>,
    userId: string,
    memory = false,
  ): void {
    const { usage } = message;
    if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0) return;
    const run = memory ? undefined : this.db.getRun(request.sessionId);
    // Answers to another computer's consultation run under `consult:<id>` (consultations.ts).
    const source = memory
      ? "memory"
      : run
        ? "vidar"
        : request.sessionId.startsWith("consult:")
          ? "consult"
          : "chat";
    const sessionId = sessionOf(request.sessionId);
    const botId = this.db.listBots().find((b) => b.chatId === sessionId)?.bot.id;
    const record: UserUsageRecord = {
      id: `${source}:${request.sessionId}:${crypto.randomUUID()}`,
      at: new Date().toISOString(),
      source,
      provider: account?.provider ?? message.provider,
      model: message.model,
      accountId: account?.id,
      // A chat works in a folder too; one from before chat folders has none (its home folder).
      cwd: memory ? undefined : (run?.cwd ?? this.db.getChat(request.sessionId)?.cwd),
      userId,
      sessionId,
      ...(botId === undefined ? {} : { botId }),
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
      costUsd: usage.cost.total,
      // Under a subscription login the price is what the API would have charged, not money spent.
      costIsEstimate: account?.kind === "oauth",
    };
    this.db.recordUsage([record]);
    this.onChange();
  }

  /** Reads what the other engines appended to their logs since the last read. */
  importLogs(): Promise<void> {
    this.importing ??= (async () => {
      let changed = false;
      for (const { kind, root } of this.logRoots) {
        for (const path of await findLogs(root)) {
          const cursor = this.db.logCursor(path) ?? { offset: 0 };
          if (Bun.file(path).size === cursor.offset) continue;
          try {
            const read = await readLog(kind, path, cursor, this.price);
            if (read.records.length > 0) {
              this.db.recordUsage(read.records);
              changed = true;
            }
            this.db.setLogCursor(path, read.cursor);
          } catch (error) {
            console.error(`Reading ${path} for the ledger failed:`, error);
          }
        }
      }
      this.importedAt = new Date().toISOString();
      if (changed) this.onChange();
    })().finally(() => {
      this.importing = undefined;
    });
    return this.importing;
  }

  start(): void {
    void this.importLogs();
    this.timer ??= setInterval(() => void this.importLogs(), IMPORT_EVERY_MS);
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.importing;
  }
}

/**
 * Writes the call's `failure` line to the service log when it ends with an error: a refused call (a used-up
 * budget, an unshared account) or one every account failed. Aborted calls are the user's stop, not a failure.
 */
function logFailedCall(call: ModelCall, sessionId: string): ModelCall {
  void call.result().then(
    (message) => {
      if (message.stopReason !== "error") return;
      const text = message.errorMessage ?? "The model call failed.";
      logFailure({
        kind: "model",
        id: sessionId,
        provider: message.provider,
        model: message.model,
        class: classifyFailure(text),
        message: text,
      });
    },
    () => {},
  );
  return call;
}
