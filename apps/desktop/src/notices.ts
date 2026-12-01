/**
 * What deserves a desktop notification (`notify.ts`), found by comparing successive `state` snapshots:
 * each change of a conversation's status raises at most one notice, and only for the user's own
 * conversations. Kept free of the browser so it can be tested on its own.
 */
import {
  type ChatMessage,
  type ChatSummary,
  isBusy,
  type PaneView,
  type RunStatus,
  type RunSummary,
  type WorkspaceState,
} from "@cockpit/protocol";
import { t } from "./i18n.tsx";

export type NoticeEvent = "waiting" | "finished" | "failed";

export const NOTICE_EVENTS: readonly NoticeEvent[] = ["waiting", "finished", "failed"];

export interface Notice {
  event: NoticeEvent;
  /** The conversation's title. */
  title: string;
  /** What it needs or what happened. */
  body: string;
  view: PaneView;
}

/** Each conversation's status in a snapshot, keyed `chat:<id>` / `run:<id>`. */
export type Statuses = ReadonlyMap<string, string>;

export function statusesOf(workspace: WorkspaceState): Statuses {
  const statuses = new Map<string, string>();
  for (const chat of workspace.chats) statuses.set(`chat:${chat.id}`, chat.status);
  for (const run of workspace.runs) statuses.set(`run:${run.id}`, run.status);
  return statuses;
}

/** Notification centres cut long bodies anyway; one line keeps the useful start visible. */
const MAX_BODY = 140;

function clip(text: string): string {
  const line = text.trim().replace(/\s+/g, " ");
  return line.length > MAX_BODY ? `${line.slice(0, MAX_BODY - 1)}…` : line;
}

function waitingBody({ pendingApprovals, pendingQuestions }: ChatSummary | RunSummary): string {
  const approval = pendingApprovals[0];
  if (approval)
    return clip(
      t("Needs your approval: {tool}, {summary}", { tool: approval.tool, summary: approval.summary }),
    );
  const question = pendingQuestions[0];
  if (question) return clip(t("Asks: {question}", { question: question.question }));
  return t("Needs you.");
}

/**
 * How a chat's last turn ended, from its messages since the user last wrote. Chat summaries carry no
 * failure, so only a chat this window has opened can tell a failed turn from a finished one; the service
 * stores the error before the status changes, so it is here by the time the chat turns idle.
 */
function chatTurnEnd(messages: readonly ChatMessage[]): { failed?: string; answer?: string } {
  let answer: string | undefined;
  for (const message of messages.toReversed()) {
    if (message.role === "user") break;
    if (message.role === "error") return { failed: message.text };
    if (message.role === "assistant" && answer === undefined && message.text.trim()) answer = message.text;
  }
  return { answer };
}

/**
 * The notices between two snapshots. The first snapshot only sets the baseline. A conversation that
 * appears later counts as coming from nowhere: it may arrive waiting or failed, but cannot have finished.
 */
export function noticesBetween(
  previous: Statuses | undefined,
  workspace: WorkspaceState,
  chatMessages: ReadonlyMap<string, readonly ChatMessage[]>,
): Notice[] {
  if (!previous) return [];
  const me = workspace.team.me.userId;
  const notices: Notice[] = [];
  for (const chat of workspace.chats) {
    if (chat.ownerUserId !== me) continue;
    const before = previous.get(`chat:${chat.id}`);
    if (before === chat.status) continue;
    const view: PaneView = { page: "chat", chatId: chat.id };
    if (chat.status === "waiting") {
      notices.push({ event: "waiting", title: chat.title, body: waitingBody(chat), view });
    } else if (chat.status === "idle" && (before === "working" || before === "waiting")) {
      const end = chatTurnEnd(chatMessages.get(chat.id) ?? []);
      if (end.failed !== undefined) {
        notices.push({
          event: "failed",
          title: chat.title,
          body: clip(t("Failed: {error}", { error: end.failed })),
          view,
        });
      } else {
        notices.push({
          event: "finished",
          title: chat.title,
          body: clip(end.answer ?? t("Answered.")),
          view,
        });
      }
    }
  }
  for (const run of workspace.runs) {
    if (run.ownerUserId !== me) continue;
    const before = previous.get(`run:${run.id}`);
    if (before === run.status) continue;
    const view: PaneView = { page: "run", runId: run.id };
    const ended = (run.status === "idle" || run.status === "done") && isBusy(before as RunStatus);
    if (run.status === "waiting") {
      notices.push({ event: "waiting", title: run.title, body: waitingBody(run), view });
    } else if (run.status === "failed" || (ended && run.failure)) {
      // A turn whose last word was an error ends idle but keeps that error as the run's failure.
      const why = run.failure?.message;
      notices.push({
        event: "failed",
        title: run.title,
        body: clip(why ? t("Failed: {error}", { error: why }) : t("Failed.")),
        view,
      });
    } else if (ended) {
      notices.push({ event: "finished", title: run.title, body: t("Finished its turn."), view });
    }
  }
  return notices;
}
