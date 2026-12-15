/**
 * The inbox: what waits for you. Approvals and questions still waiting, failures and alerts come first under
 * "Waiting for you"; task and schedule results follow, and the selected item shows beside the list. The tester's findings (ADR 0042) are cards on the board, so
 * they fold into one row here that opens the board filtered to them. Choosing an item marks it read and shows
 * it beside the list, where Open goes to its task, run or chat; archive what is done with. Answered approvals leave by themselves. Project messages
 * have a tab of their own, so the list starts with what needs you.
 */
import type { InboxItem, PaneView, WorkspaceState } from "@vidar/protocol";
import { type ReactNode, useState } from "react";
import { AsciiScene } from "./AsciiIntro.tsx";
import { boardWithLabel } from "./BoardPage.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import { MoreIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { type MenuEntry, useMenu } from "./menu.tsx";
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

/** The label the service gives a finding's card (`findings.ts`), which the board can filter by. */
const FINDING_LABEL = "finding";

/**
 * Whether an item is the tester's news of a finding: its task is a finding's card. A card deleted since is
 * still known by the title the service writes.
 */
function isFinding(item: InboxItem, findingTasks: ReadonlySet<string>): boolean {
  if (item.taskId && findingTasks.has(item.taskId)) return true;
  return item.kind === "task" && item.title.startsWith("New finding: ");
}

/** Task ids of the tester's finding cards. */
function findingTaskIds(workspace: WorkspaceState | undefined): Set<string> {
  return new Set((workspace?.tasks ?? []).filter((view) => view.task.findingId).map((view) => view.task.id));
}

/** Where an item leads: its task, else its run or chat, else the page it is about. */
function targetOf(item: InboxItem): PaneView {
  if (item.taskId) return { page: "task", taskId: item.taskId };
  if (item.runId) return { page: "run", runId: item.runId };
  if (item.chatId) return { page: "chat", chatId: item.chatId };
  if (item.thread) return { page: "talk", thread: item.thread };
  if (item.kind === "budget") return { page: "spend" };
  if (item.kind === "day") return item.day ? { page: "today", day: item.day } : { page: "today" };
  if (item.kind === "notice") return { page: "field", tab: "notices" };
  if (item.kind === "report")
    return item.reportId ? { page: "operations", reportId: item.reportId } : { page: "operations" };
  if (item.kind === "incident")
    return item.incidentId ? { page: "field", incidentId: item.incidentId } : { page: "field" };
  return { page: "schedules" };
}

/** Archive stays on the row; the rarer read switch waits in its menu (the ⋯ button, or a right-click). */
function RowActions({
  entries,
  archived,
  archiveLabel,
  busy,
  onArchive,
}: {
  entries: MenuEntry[];
  archived: boolean;
  archiveLabel: string;
  busy: boolean;
  onArchive: () => void;
}) {
  const menu = useMenu();
  return (
    <div className="row-actions">
      <button
        type="button"
        className="button button-secondary button-small"
        disabled={busy}
        onClick={onArchive}
      >
        {archived ? t("Back to inbox") : archiveLabel}
      </button>
      {entries.length > 0 && (
        <IconButton label={t("More")} onClick={(event) => menu.below(event, entries)}>
          <MoreIcon />
        </IconButton>
      )}
    </div>
  );
}

function InboxRow({
  item,
  now,
  selected,
  onSelect,
}: {
  item: InboxItem;
  now: number;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const { request } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const read = useAction((value: boolean) =>
    request({ type: "inbox_read", itemIds: [item.id], read: value }),
  );
  const archive = useAction((value: boolean) =>
    request({ type: "inbox_archive", itemIds: [item.id], archived: value }),
  );
  const unread = !item.readAt && !item.archivedAt;
  const error = read.error ?? archive.error;
  const entries: MenuEntry[] = item.archivedAt
    ? []
    : [
        {
          label: item.readAt ? t("Mark unread") : t("Mark read"),
          run: () => void read.trigger(!item.readAt),
        },
      ];
  return (
    <li
      className="inbox-row"
      data-unread={unread || undefined}
      data-tone={item.tone}
      aria-current={selected || undefined}
      onContextMenu={entries.length > 0 ? menu.onContextMenu(entries) : undefined}
    >
      <button
        type="button"
        className="inbox-main"
        // A click shows it beside the list; a double click, or Open there, goes to it.
        onClick={() => {
          if (!item.readAt) void read.trigger(true);
          onSelect(item.id);
        }}
        onDoubleClick={(event) => open(targetOf(item), event)}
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
      <RowActions
        entries={entries}
        archived={Boolean(item.archivedAt)}
        archiveLabel={t("Archive")}
        busy={archive.busy}
        onArchive={() => void archive.trigger(!item.archivedAt)}
      />
      {error && (
        <span className="inline-error inbox-error" role="alert">
          {error}
        </span>
      )}
    </li>
  );
}

/** Every finding the tester filed, as one row: it opens the board filtered to their cards. */
function FindingsRow({ items, archived, now }: { items: InboxItem[]; archived: boolean; now: number }) {
  const { request } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const ids = items.map((item) => item.id);
  const unreadIds = items.filter((item) => !item.readAt).map((item) => item.id);
  const readIds = items.filter((item) => item.readAt).map((item) => item.id);
  const read = useAction((value: boolean) =>
    request({ type: "inbox_read", itemIds: value ? unreadIds : readIds, read: value }),
  );
  const archive = useAction((value: boolean) =>
    request({ type: "inbox_archive", itemIds: ids, archived: value }),
  );
  const unread = archived ? 0 : unreadIds.length;
  const newest = items
    .map((item) => item.at)
    .sort()
    .at(-1);
  const error = read.error ?? archive.error;
  const entries: MenuEntry[] = archived
    ? []
    : [
        ...(unreadIds.length > 0 ? [{ label: t("Mark all read"), run: () => void read.trigger(true) }] : []),
        ...(readIds.length > 0 ? [{ label: t("Mark all unread"), run: () => void read.trigger(false) }] : []),
      ];
  return (
    <li
      className="inbox-row"
      data-unread={unread > 0 || undefined}
      onContextMenu={entries.length > 0 ? menu.onContextMenu(entries) : undefined}
    >
      <button
        type="button"
        className="inbox-main"
        onClick={(event) => {
          if (unread > 0) void read.trigger(true);
          open(boardWithLabel(FINDING_LABEL), event);
        }}
      >
        <span className="inbox-dot" aria-hidden="true" />
        <span className="inbox-text">
          <span className="inbox-title">
            {plural(items.length, "{count} finding from the tester", "{count} findings from the tester")}
          </span>
          <span className="inbox-detail">
            {t("Each one is a card on the Board, labelled finding: approve or reject it there.")}
          </span>
        </span>
        <span className="inbox-side">
          <span className="inbox-tone">
            {unread > 0 ? t("{count} new", { count: unread }) : t("On the Board")}
          </span>
          {newest && (
            <span className="muted" title={new Date(newest).toLocaleString(locale())}>
              {timeAgo(newest, now)}
            </span>
          )}
        </span>
      </button>
      <RowActions
        entries={entries}
        archived={archived}
        archiveLabel={t("Archive all")}
        busy={archive.busy}
        onArchive={() => void archive.trigger(!archived)}
      />
      {error && (
        <span className="inline-error inbox-error" role="alert">
          {error}
        </span>
      )}
    </li>
  );
}

/**
 * The selected item beside the list (ADR 0043): what it says in full, the files it changed, when and what it
 * cost, and its buttons: Open goes to its task, run or chat.
 */
function InboxDetail({ item, now }: { item: InboxItem; now: number }) {
  const { request } = useStore();
  const { open } = useNav();
  const read = useAction((value: boolean) =>
    request({ type: "inbox_read", itemIds: [item.id], read: value }),
  );
  const archive = useAction((value: boolean) =>
    request({ type: "inbox_archive", itemIds: [item.id], archived: value }),
  );
  const error = read.error ?? archive.error;
  return (
    <aside className="inbox-detail-pane" aria-label={item.title} key={item.id}>
      <header className="inbox-detail-head">
        <span className="inbox-tone" data-tone={item.tone}>
          {t(TONE_LABEL[item.tone])}
        </span>
        <span className="muted" title={new Date(item.at).toLocaleString(locale())}>
          {timeAgo(item.at, now)}
        </span>
        {item.costUsd !== undefined && (
          <span className="num muted">
            {formatCost({ costUsd: item.costUsd, costIsEstimate: item.costIsEstimate ?? false })}
          </span>
        )}
      </header>
      <h2 className="inbox-detail-title">{item.title}</h2>
      {item.detail && <p className="inbox-detail-text">{item.detail}</p>}
      {item.files && item.files.length > 0 && (
        <ul className="inbox-detail-files">
          {item.files.map((file) => (
            <li key={file} className="mono">
              {file}
            </li>
          ))}
        </ul>
      )}
      <div className="inbox-detail-actions">
        <button
          type="button"
          className="button button-primary"
          onClick={(event) => open(targetOf(item), event)}
        >
          {t("Open")}
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={archive.busy}
          onClick={() => void archive.trigger(!item.archivedAt)}
        >
          {item.archivedAt ? t("Back to inbox") : t("Archive")}
        </button>
        {!item.archivedAt && (
          <button
            type="button"
            className="button button-secondary"
            onClick={() => void read.trigger(!item.readAt)}
          >
            {item.readAt ? t("Mark unread") : t("Mark read")}
          </button>
        )}
      </div>
      {error && (
        <span className="inline-error" role="alert">
          {error}
        </span>
      )}
    </aside>
  );
}

/** One group of the list: a heading with its count, then its rows, or a line when it has none. */
function InboxGroup({
  title,
  count,
  empty,
  children,
}: {
  title: string;
  count: number;
  empty?: string;
  children: ReactNode;
}) {
  return (
    <section className="panel inbox-group" aria-label={title}>
      <div className="panel-head">
        <h2 className="panel-title">{title}</h2>
        {count > 0 && <span className="panel-note num">{count}</span>}
      </div>
      {count === 0 && empty ? <p className="muted">{empty}</p> : <ul className="inbox-list">{children}</ul>}
    </section>
  );
}

type InboxTab = "inbox" | "archived" | "messages";

export function InboxPage() {
  const { workspace, request } = useStore();
  const [tab, setTab] = useState<InboxTab>("inbox");
  const now = useNow(30_000);
  const archived = tab === "archived";
  const items = (workspace?.inbox ?? []).filter((item) => Boolean(item.archivedAt) === archived);
  const unreadIds = items.filter((item) => !item.readAt).map((item) => item.id);
  const readIds = items.filter((item) => item.readAt).map((item) => item.id);
  const markAll = useAction(() => request({ type: "inbox_read", itemIds: unreadIds, read: true }));
  const archiveRead = useAction(() => request({ type: "inbox_archive", itemIds: readIds, archived: true }));
  const unread = workspace?.inboxUnread ?? 0;

  const findingTasks = findingTaskIds(workspace);
  const findings = items.filter((item) => isFinding(item, findingTasks));
  const rest = items.filter((item) => !isFinding(item, findingTasks));
  // Waiting, failed and alerts ask something of you; results are there to read.
  const needsYou = rest.filter((item) => item.tone !== "ok");
  const updates = rest.filter((item) => item.tone === "ok");
  const findingsRow = findings.length > 0 && <FindingsRow items={findings} archived={archived} now={now} />;
  // The item shown beside the list: the one chosen, else what asks for you first, else the newest.
  const [chosen, setChosen] = useState<string>();
  const selected =
    rest.find((item) => item.id === chosen) ?? (archived ? rest[0] : (needsYou[0] ?? updates[0]));
  const row = (item: InboxItem) => (
    <InboxRow key={item.id} item={item} now={now} selected={item.id === selected?.id} onSelect={setChosen} />
  );

  // Project rooms need a project: without one the tab has nothing to show.
  const tabs: [InboxTab, string][] = [
    ["inbox", t("Inbox")],
    ["archived", t("Archived")],
    ...((workspace?.projects.length ?? 0) > 0
      ? ([["messages", t("Project messages")]] as [InboxTab, string][])
      : []),
  ];

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{t("Inbox")}</h1>
          <p className="title-line" data-about={unread > 0 ? undefined : ""}>
            {unread > 0
              ? t("{count} unread.", { count: unread })
              : t("Task results, schedule results, approvals waiting and budget alerts land here.")}
          </p>
        </div>
        <div className="title-actions">
          <div className="segmented">
            {tabs.map(([value, text]) => (
              <label key={value} className="segment">
                <input
                  type="radio"
                  name="inbox-view"
                  checked={tab === value}
                  onChange={() => setTab(value)}
                />
                {text}
              </label>
            ))}
          </div>
          {tab === "inbox" && (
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
      {(markAll.error ?? archiveRead.error) && (
        <p className="inline-error" role="alert">
          {markAll.error ?? archiveRead.error}
        </p>
      )}

      {tab === "messages" && workspace ? (
        <ProjectMessages key={workspace.team.me.userId} workspace={workspace} />
      ) : items.length === 0 ? (
        <section className="panel" aria-label={archived ? t("Archived items") : t("Inbox items")}>
          <div className="empty">
            <AsciiScene scene="horizon" />
            <strong>{archived ? t("Nothing archived yet.") : t("Nothing waits for you.")}</strong>
            <span className="muted">
              {archived
                ? t("Archived items and answered approvals are kept here for a while.")
                : t("Start a task from the board: when its run's turn ends, the result shows up here.")}
            </span>
          </div>
        </section>
      ) : (
        <div className="inbox-split">
          <div className="inbox-lists">
            {archived ? (
              <section className="panel" aria-label={t("Archived items")}>
                <ul className="inbox-list">
                  {findingsRow}
                  {rest.map(row)}
                </ul>
              </section>
            ) : (
              <>
                <InboxGroup
                  title={t("Waiting for you")}
                  count={needsYou.length}
                  empty={t("Nothing needs your answer now.")}
                >
                  {needsYou.map(row)}
                </InboxGroup>
                {(findings.length > 0 || updates.length > 0) && (
                  <InboxGroup title={t("Updates")} count={updates.length + (findings.length > 0 ? 1 : 0)}>
                    {findingsRow}
                    {updates.map(row)}
                  </InboxGroup>
                )}
              </>
            )}
          </div>
          {selected && <InboxDetail item={selected} now={now} />}
        </div>
      )}
    </div>
  );
}
