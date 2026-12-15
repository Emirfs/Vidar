/**
 * What deserves a desktop notification (`notify.ts`), found by comparing successive `state` snapshots:
 * each change of a conversation's status raises at most one notice, and only for the user's own
 * conversations; a plan login's week passing 80%, its 5-hour window about to fill, or its week heading to
 * run out before the reset raise one each time they come true. Kept free of the browser so it can be
 * tested on its own.
 */
import {
  type ChatMessage,
  type ChatSummary,
  isBusy,
  type PaneView,
  type RunStatus,
  type RunSummary,
  type WorkspaceState,
} from "@vidar/protocol";
import { percent, t } from "./i18n.tsx";
import { forecastLine, forecastWindow, planLabel, TIGHT_AT } from "./quota.ts";

export type NoticeEvent = "waiting" | "finished" | "failed" | "planHigh" | "planWindow" | "planPace";

export const NOTICE_EVENTS: readonly NoticeEvent[] = [
  "waiting",
  "finished",
  "failed",
  "planHigh",
  "planWindow",
  "planPace",
];

/** A plan's short window this close to filling at its pace raises `planWindow`. */
const WINDOW_WARNING_MS = 30 * 60_000;

const PLAN_EVENTS = ["planHigh", "planWindow", "planPace"] as const;

export interface Notice {
  event: NoticeEvent;
  /** The conversation's title. */
  title: string;
  /** What it needs or what happened. */
  body: string;
  view: PaneView;
}

/**
 * Each conversation's status in a snapshot, keyed `chat:<id>` / `run:<id>`, and whether each plan event is
 * true for a plan login, keyed `<event>:<account id>`.
 */
export type Statuses = ReadonlyMap<string, string>;

export function statusesOf(workspace: WorkspaceState, now = Date.now()): Statuses {
  const statuses = new Map<string, string>();
  for (const chat of workspace.chats) statuses.set(`chat:${chat.id}`, chat.status);
  for (const run of workspace.runs) statuses.set(`run:${run.id}`, run.status);
  for (const account of workspace.accounts) {
    const quota = account.quota;
    if (account.kind !== "oauth" || !quota) continue;
    const week = quota.windows.find((w) => w.minutes === 10_080);
    const short = quota.windows.find((w) => w.minutes < 10_080);
    if (week) {
      const f = forecastWindow(quota, week, now);
      statuses.set(`planHigh:${account.id}`, String(f.risk !== "unknown" && f.used >= TIGHT_AT));
      statuses.set(`planPace:${account.id}`, String(f.risk === "out" && f.used < 100));
    }
    if (short) {
      const f = forecastWindow(quota, short, now);
      const soon = f.fullAt !== undefined && f.used < 100 && f.fullAt - now <= WINDOW_WARNING_MS;
      statuses.set(`planWindow:${account.id}`, String(soon));
    }
  }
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
  now = Date.now(),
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
  // A plan event raises a notice when it comes true; a login seen for the first time only sets its baseline.
  const current = statusesOf(workspace, now);
  for (const account of workspace.accounts) {
    const quota = account.quota;
    if (!quota) continue;
    for (const event of PLAN_EVENTS) {
      const key = `${event}:${account.id}`;
      if (current.get(key) !== "true" || previous.get(key) !== "false") continue;
      const name = planLabel(account);
      const window =
        event === "planWindow"
          ? quota.windows.find((w) => w.minutes < 10_080)
          : quota.windows.find((w) => w.minutes === 10_080);
      if (!window) continue;
      notices.push({
        event,
        title: name,
        body:
          event === "planHigh"
            ? t("{account} has used {percent} of its week", {
                account: name,
                percent: percent(Math.round(window.usedPercent)),
              })
            : forecastLine(name, forecastWindow(quota, window, now), now),
        view: { page: "spend" },
      });
    }
  }
  return notices;
}
