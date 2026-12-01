/**
 * The inbox: what waits for you. Task results (ready for review or failed), schedule results, approvals and
 * questions still waiting, budget alerts. Opening an item marks it read and shows its task, run or chat;
 * archive what is done with. Answered approvals leave by themselves.
 */
import type { InboxItem, PaneView } from "@vidar/protocol";
import { useState } from "react";
import { AsciiScene } from "./AsciiIntro.tsx";
import { locale, msg, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { ProjectMessages } from "./ProjectMessages.tsx";
import { useStore } from "./store.tsx";
import { formatCost, timeAgo, useAction, useNow } from "./ui.tsx";

const TONE_LABEL: Record<InboxItem["tone"], string> = {
  ok: msg("Done"),
  failed: msg("Failed"),
  waiting: msg("Waiting for you"),
  warning: msg("Alert"),
};

/** Where an item leads: its task, else its run or chat, else the page it is about. */
function targetOf(item: InboxItem): PaneView {
  if (item.taskId) return { page: "task", taskId: item.taskId };
  if (item.runId) return { page: "run", runId: item.runId };
  if (item.chatId) return { page: "chat", chatId: item.chatId };
  if (item.kind === "budget") return { page: "spend" };
  if (item.kind === "notice") return { page: "field", tab: "notices" };
  if (item.kind === "report")
    return item.reportId ? { page: "operations", reportId: item.reportId } : { page: "operations" };
  if (item.kind === "incident")
    return item.incidentId ? { page: "field", incidentId: item.incidentId } : { page: "field" };
  return { page: "schedules" };
}

function InboxRow({ item, now }: { item: InboxItem; now: number }) {
  const { request } = useStore();
  const { open } = useNav();
  const read = useAction((value: boolean) =>
    request({ type: "inbox_read", itemIds: [item.id], read: value }),
  );
  const archive = useAction((value: boolean) =>
    request({ type: "inbox_archive", itemIds: [item.id], archived: value }),
  );
  const unread = !item.readAt && !item.archivedAt;
  const error = read.error ?? archive.error;
  return (
    <li className="inbox-row" data-unread={unread || undefined} data-tone={item.tone}>
      <button
        type="button"
        className="inbox-main"
        onClick={(event) => {
          if (!item.readAt) void read.trigger(true);
          open(targetOf(item), event);
        }}
      >
        <span className="inbox-dot" aria-hidden="true" />
        <span className="inbox-text">
          <span className="inbox-title">{item.title}</span>
          {item.detail && <span className="inbox-detail">{item.detail}</span>}
          {item.files && (
            <span className="inbox-files mono">
              {t("Changed: {files}", { files: item.files.join(", ") })}
            </span>
          )}
        </span>
        <span className="inbox-side">
          <span className="inbox-tone">{t(TONE_LABEL[item.tone])}</span>
          <span className="muted" title={new Date(item.at).toLocaleString(locale())}>
            {timeAgo(item.at, now)}
          </span>
          {item.costUsd !== undefined && (
            <span className="num muted">
              {formatCost({ costUsd: item.costUsd, costIsEstimate: item.costIsEstimate ?? false })}
            </span>
          )}
        </span>
      </button>
      <div className="row-actions">
        {!item.archivedAt && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={read.busy}
            onClick={() => void read.trigger(!item.readAt)}
          >
            {item.readAt ? t("Mark unread") : t("Mark read")}
          </button>
        )}
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={archive.busy}
          onClick={() => void archive.trigger(!item.archivedAt)}
        >
          {item.archivedAt ? t("Back to inbox") : t("Archive")}
        </button>
      </div>
      {error && (
        <span className="inline-error inbox-error" role="alert">
          {error}
        </span>
      )}
    </li>
  );
}

export function InboxPage() {
  const { workspace, request } = useStore();
  const [archived, setArchived] = useState(false);
  const now = useNow(30_000);
  const items = (workspace?.inbox ?? []).filter((item) => Boolean(item.archivedAt) === archived);
  const unreadIds = items.filter((item) => !item.readAt).map((item) => item.id);
  const readIds = items.filter((item) => item.readAt).map((item) => item.id);
  const markAll = useAction(() => request({ type: "inbox_read", itemIds: unreadIds, read: true }));
  const archiveRead = useAction(() => request({ type: "inbox_archive", itemIds: readIds, archived: true }));
  const unread = workspace?.inboxUnread ?? 0;

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Inbox")}</h1>
          <p className="title-line">
            {unread > 0
              ? t("{count} unread.", { count: unread })
              : t("Task results, schedule results, approvals waiting and budget alerts land here.")}
          </p>
        </div>
        <div className="title-actions">
          <div className="segmented">
            <label className="segment">
              <input type="radio" name="inbox-view" checked={!archived} onChange={() => setArchived(false)} />
              {t("Inbox")}
            </label>
            <label className="segment">
              <input type="radio" name="inbox-view" checked={archived} onChange={() => setArchived(true)} />
              {t("Archived")}
            </label>
          </div>
          {!archived && (
            <>
              <button
                type="button"
                className="button button-secondary"
                disabled={unreadIds.length === 0 || markAll.busy}
                onClick={() => void markAll.trigger()}
              >
                {t("Mark all read")}
              </button>
              <button
                type="button"
                className="button button-secondary"
                disabled={readIds.length === 0 || archiveRead.busy}
                onClick={() => void archiveRead.trigger()}
              >
                {t("Archive read")}
              </button>
            </>
          )}
        </div>
      </div>
      {workspace && <ProjectMessages key={workspace.team.me.userId} workspace={workspace} />}
      {(markAll.error ?? archiveRead.error) && (
        <p className="inline-error" role="alert">
          {markAll.error ?? archiveRead.error}
        </p>
      )}

      <section className="panel" aria-label={archived ? t("Archived items") : t("Inbox items")}>
        {items.length === 0 ? (
          <div className="empty">
            <AsciiScene scene="horizon" />
            <strong>{archived ? t("Nothing archived yet.") : t("Nothing waits for you.")}</strong>
            <span className="muted">
              {archived
                ? t("Archived items and answered approvals are kept here for a while.")
                : t("Start a task from the board: when its run's turn ends, the result shows up here.")}
            </span>
          </div>
        ) : (
          <ul className="inbox-list">
            {items.map((item) => (
              <InboxRow key={item.id} item={item} now={now} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
