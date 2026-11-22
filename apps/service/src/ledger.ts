/**
 * The ledger in the service: counts every model call cockpit makes as it finishes, reads other engines'
 * session logs every minute, and holds calls back when a budget says so (ADR 0008).
 */
import { join } from "node:path";
import {
  budgetViews,
  decide,
  findLogs,
  type LogKind,
  localDay,
  type Pricer,
  readLog,
  type UsageRecord,
} from "@cockpit/ledger";
import { type CallRequest, type Llm, type ModelCall, refusedCall } from "@cockpit/llm";
import type { Budget, BudgetView, LedgerDay, LedgerReport, WorkspaceState } from "@cockpit/protocol";
import type { ServiceDatabase } from "./db.ts";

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

/** Every local day from `from` to `to`, inclusive. Steps by calendar day, so daylight saving cannot skip one. */
function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  const [year = 0, month = 1, day = 1] = from.split("-").map(Number);
  for (let at = new Date(year, month - 1, day); localDay(at) <= to; at.setDate(at.getDate() + 1)) {
    days.push(localDay(at));
  }
  return days;
}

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
  }
}

export class Ledger {
  /** Called when usage or budgets change, so clients get a new state. */
  onChange: () => void = () => {};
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

  budgets(now = new Date()): BudgetView[] {
    return budgetViews(this.db.listBudgets(), this.db.daySpend(localDay(now)));
  }

  spendToday(now = new Date()): WorkspaceState["spendToday"] {
    const spend = this.db.daySpend(localDay(now));
    return { billedUsd: spend.total, estimatedUsd: spend.estimated };
  }

  setBudget(budget: Budget): void {
    this.db.setBudget(budget);
    this.onChange();
  }

  removeBudget(id: string): void {
    this.db.removeBudget(id);
    this.onChange();
  }

  report(from: string, to: string): LedgerReport {
    const known = new Map(this.db.ledgerDays(from, to).map((d) => [d.day, d]));
    const days = daysBetween(from, to).map(
      (day): LedgerDay => known.get(day) ?? { day, billedUsd: 0, estimatedUsd: 0, tokens: 0 },
    );
    return {
      from,
      to,
      days,
      rows: this.db.ledgerRows(from, to),
      ...(this.importedAt ? { importedAt: this.importedAt } : {}),
    };
  }

  /**
   * The same accounts and models, with every call counted when it finishes and checked against the
   * budgets before it starts. Engines and chats get this one, never the bare `Llm`.
   */
  meter(llm: Llm): Llm {
    return { ...llm, call: (request) => this.call(llm, request) };
  }

  private call(llm: Llm, request: CallRequest, fellBackFrom?: string): ModelCall {
    const provider = request.model.split("/", 1)[0] ?? "";
    const views = this.budgets();
    const decision = decide(views, { provider, accountId: request.accountId });
    if (decision.kind === "block") {
      const view = views.find((v) => v.budget.id === decision.budget.id);
      return refusedCall(
        request.model,
        `The daily budget for ${scopeLabel(decision.budget, this.llm)} is used up ($${view?.spentUsd.toFixed(2)} of $${decision.budget.dailyUsd.toFixed(2)}). Calls wait until midnight; raise or remove the budget on the Spend page to go on now.`,
      );
    }
    if (decision.kind === "fallback" && !fellBackFrom) {
      return this.call(llm, { ...request, model: decision.model, accountId: undefined }, request.model);
    }
    // Accounts over a blocking budget of their own are skipped; rotation picks among the others.
    const skipAccounts = new Set(
      views
        .filter(
          (v) => v.state === "reached" && v.budget.action === "block" && v.budget.scope.kind === "account",
        )
        .map((v) => (v.budget.scope.kind === "account" ? v.budget.scope.accountId : "")),
    );
    const call = llm.call(skipAccounts.size > 0 ? { ...request, skipAccounts } : request);
    void call.result().then(
      (message) => this.record(request, message, call.account()),
      () => {},
    );
    return call;
  }

  private record(
    request: CallRequest,
    message: Awaited<ReturnType<ModelCall["result"]>>,
    account: ReturnType<ModelCall["account"]>,
  ): void {
    const { usage } = message;
    if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0) return;
    const run = this.db.getRun(request.sessionId);
    const record: UsageRecord = {
      id: `${run ? "cockpit" : "chat"}:${request.sessionId}:${crypto.randomUUID()}`,
      at: new Date().toISOString(),
      source: run ? "cockpit" : "chat",
      provider: account?.provider ?? message.provider,
      model: message.model,
      accountId: account?.id,
      // A chat works in a folder too; one from before chat folders has none (its home folder).
      cwd: run?.cwd ?? this.db.getChat(request.sessionId)?.cwd,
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
