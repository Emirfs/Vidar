/**
 * The inbox: what waits for the user. Items are stored (`inbox_items`) as the service sees things happen:
 * a task's run finished its turn or failed (from `TaskManager`), a schedule's fire ended, a run or chat
 * asks for an approval or an answer, a daily budget passed 80% or 100%. Each new item is also handed to
 * the listener, which tells Telegram.
 *
 * Approval and question items archive themselves once answered, or when their run ends: they only say
 * "this waits for you" while it does.
 */
import { excerpt } from "@cockpit/gateways";
import type { Llm } from "@cockpit/llm";
import {
  type BudgetView,
  type ChatMessage,
  FINAL_STATUSES,
  type InboxItem,
  type RunEvent,
  type Schedule,
  type ScheduleFire,
} from "@cockpit/protocol";
import type { ServiceDatabase } from "./db.ts";
import { scopeLabel } from "./ledger.ts";

/** How many items still in the inbox the state carries, and how many archived ones after them. */
const LISTED_OPEN = 200;
const LISTED_ARCHIVED = 50;
/** How much of an answer an item keeps. */
export const DETAIL_CHARS = 1_500;

const STATE_RANK: Record<BudgetView["state"], number> = { ok: 0, warning: 1, reached: 2 };

export const money = (usd: number) => (usd === 0 ? "$0" : usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`);

export interface InboxListener {
  /** Items, their read or archived state, or the unread count changed. */
  changed(): void;
  /** A new item arrived. */
  added(item: InboxItem): void;
}

/** A new item: everything but what the inbox fills in. */
export type NewInboxItem = Omit<InboxItem, "id" | "at" | "readAt" | "archivedAt">;

export class Inbox {
  readonly #budgetStates = new Map<string, BudgetView["state"]>();

  constructor(
    private readonly db: ServiceDatabase,
    private readonly llm: Llm,
    private readonly listener: InboxListener,
    budgets: readonly BudgetView[],
  ) {
    for (const view of budgets) this.#budgetStates.set(view.budget.id, view.state);
    // Runs and chats do not outlive the service, so nothing an old item waited for still waits.
    db.resolveInbox(new Date().toISOString());
  }

  items(): InboxItem[] {
    return this.db.listInbox(LISTED_OPEN, LISTED_ARCHIVED);
  }

  unread(): number {
    return this.db.countUnreadInbox();
  }

  add(item: NewInboxItem, waitingOn?: string): InboxItem {
    const stored: InboxItem = { id: crypto.randomUUID(), at: new Date().toISOString(), ...item };
    this.db.addInboxItem(stored, waitingOn);
    this.listener.changed();
    this.listener.added(stored);
    return stored;
  }

  read(ids: readonly string[], read: boolean): void {
    this.db.setInboxRead(ids, read ? new Date().toISOString() : undefined);
    this.listener.changed();
  }

  archive(ids: readonly string[], archived: boolean): void {
    this.db.setInboxArchived(ids, archived ? new Date().toISOString() : undefined);
    this.listener.changed();
  }

  runEvent(runId: string, event: RunEvent): void {
    switch (event.kind) {
      case "approval":
      case "question": {
        const title = this.db.getRun(runId)?.title ?? "Run";
        this.#waiting({ runId }, `Run "${title}"`, event, `run:${runId}:`);
        return;
      }
      case "approval_resolved":
        this.#resolve({ exact: `run:${runId}:${event.approvalId}` });
        return;
      case "question_answered":
        this.#resolve({ exact: `run:${runId}:${event.questionId}` });
        return;
      case "status":
        if (FINAL_STATUSES.includes(event.status)) this.#resolve({ prefix: `run:${runId}:` });
        return;
    }
  }

  chatMessage(chatId: string, message: ChatMessage): void {
    const event = message.role === "event" ? message.event : undefined;
    if (!event) return;
    if (event.kind === "approval" || event.kind === "question") {
      const title = this.db.getChat(chatId)?.title ?? "Chat";
      this.#waiting({ chatId }, `Chat "${title}"`, event, `chat:${chatId}:`);
    } else if (event.kind === "approval_resolved") {
      this.#resolve({ exact: `chat:${chatId}:${event.approvalId}` });
    } else if (event.kind === "question_answered") {
      this.#resolve({ exact: `chat:${chatId}:${event.questionId}` });
    }
  }

  /** A chat was deleted: whatever it waited for no longer does. */
  chatDeleted(chatId: string): void {
    this.#resolve({ prefix: `chat:${chatId}:` });
  }

  /**
   * A schedule's fire ended. A fire that created and started a task is reported by the task's own item,
   * so it is not reported twice.
   */
  scheduleResult(schedule: Schedule, fire: ScheduleFire): void {
    if (fire.taskId !== undefined && fire.runId !== undefined) return;
    const late = fire.trigger === "missed" ? " (late: the service was off at its time)" : "";
    const failed = fire.status === "failed";
    this.add({
      kind: "schedule",
      tone: failed ? "failed" : "ok",
      title: `Schedule "${schedule.name}"${late}${failed ? " failed" : ""}`,
      detail: fire.detail ?? (failed ? "It could not start." : "Done."),
      scheduleId: schedule.id,
      ...(fire.runId === undefined ? {} : { runId: fire.runId }),
      ...(fire.chatId === undefined ? {} : { chatId: fire.chatId }),
    });
  }

  /** Budgets after any change in spend: an item when one passes 80% or 100%. */
  budgetsChanged(views: readonly BudgetView[]): void {
    for (const view of views) {
      const before = this.#budgetStates.get(view.budget.id) ?? "ok";
      this.#budgetStates.set(view.budget.id, view.state);
      if (STATE_RANK[view.state] <= STATE_RANK[before]) continue;
      const { budget } = view;
      const then =
        view.state === "warning"
          ? ""
          : budget.action === "block"
            ? " cockpit's calls in its scope wait until midnight."
            : budget.action === "fallback"
              ? ` Calls switch to ${budget.fallbackModel}.`
              : "";
      this.add({
        kind: "budget",
        tone: "warning",
        title: `The daily budget for ${scopeLabel(budget, this.llm)} is ${view.state === "reached" ? "used up" : "over 80%"}`,
        detail: `${money(view.spentUsd)} of ${money(budget.dailyUsd)} today.${then}`,
      });
    }
  }

  #waiting(
    target: { runId: string } | { chatId: string },
    name: string,
    event: Extract<RunEvent, { kind: "approval" } | { kind: "question" }>,
    owner: string,
  ): void {
    const approval = event.kind === "approval";
    this.add(
      {
        kind: "approval",
        tone: "waiting",
        title: approval ? `${name} needs approval` : `${name} asks`,
        detail: excerpt(approval ? `${event.tool}: ${event.summary}` : event.question, DETAIL_CHARS),
        ...target,
      },
      `${owner}${approval ? event.approvalId : event.questionId}`,
    );
  }

  #resolve(match: { exact: string } | { prefix: string }): void {
    this.db.resolveInbox(new Date().toISOString(), match);
    this.listener.changed();
  }
}
