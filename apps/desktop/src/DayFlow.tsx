/**
 * One local day, as Home shows it (`TodayManager` in the service collects it): a plain line from its
 * summary (the lead's words, or what was counted when no lead wrote it), and folded under it the summary in
 * full and the timeline it is written from. The summary is made by itself every day at its time.
 */
import type { DayItem, DayItemKind, TodayView } from "@vidar/protocol";
import { useMemo, useState } from "react";
import { formatClock } from "./format.ts";
import { locale, msg, plural, t } from "./i18n.tsx";
import { BackIcon, ForwardIcon } from "./icons.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";

/** The local day of `at`, `YYYY-MM-DD` (the Swedish date format is ISO). */
export const dayOf = (at: Date) => at.toLocaleDateString("sv");
const shift = (day: string, by: number) => {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return dayOf(new Date(y, m - 1, d + by));
};
const longDay = (day: string) => {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
};
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** The service's words when a day had nothing in it. */
const NOTHING = "Nothing was recorded on this day.";

/** Timeline filters and the kinds each shows. */
const FILTERS: { key: string; label: string; kinds: readonly DayItemKind[] }[] = [
  { key: "all", label: msg("All"), kinds: [] },
  { key: "conversations", label: msg("Conversations"), kinds: ["prompt", "answer"] },
  { key: "messages", label: msg("Agent messages"), kinds: ["message"] },
  { key: "commits", label: msg("Commits"), kinds: ["commit"] },
  { key: "boxes", label: msg("Boxes"), kinds: ["box", "incident", "journal"] },
  { key: "jira", label: msg("Jira"), kinds: ["jira"] },
  { key: "github", label: msg("GitHub"), kinds: ["github"] },
  { key: "reports", label: msg("Reports"), kinds: ["report"] },
];

const KIND_LABEL: Record<DayItemKind, string> = {
  prompt: msg("You asked"),
  answer: msg("Agent's answer"),
  message: msg("Agent message"),
  commit: msg("Commit"),
  box: msg("Box event"),
  incident: msg("Incident"),
  journal: msg("Journal"),
  jira: msg("Jira"),
  github: msg("Pull request"),
  report: msg("Report"),
};

/** What happened, by the service's fixed words in `DayItem.action`. */
const ACTION_LABEL: Record<string, string> = {
  opened: msg("Opened"),
  resolved: msg("Resolved"),
  changed: msg("Changed in Jira"),
  comment: msg("Comment posted"),
  move: msg("Moved"),
  assign: msg("Assigned"),
  edit: msg("Edited in Jira"),
  updated: msg("Updated"),
  merged: msg("Merged"),
  closed: msg("Closed"),
  morning: msg("Morning report"),
  weekly: msg("Weekly report"),
};

/** Kinds whose detail is the long text behind the line: folded under it. */
const FOLDED: Partial<Record<DayItemKind, true>> = {
  prompt: true,
  answer: true,
  message: true,
  journal: true,
  report: true,
  jira: true,
};

function Item({ item }: { item: DayItem }) {
  const nav = useNav();
  const where = item.box ?? (item.folder ? folderName(item.folder) : undefined);
  const action = item.action ? ACTION_LABEL[item.action] : undefined;
  const conversation = item.chatId
    ? { page: "chat" as const, chatId: item.chatId }
    : item.runId
      ? { page: "run" as const, runId: item.runId }
      : undefined;
  const folded = item.detail !== undefined && FOLDED[item.kind] === true;
  const meta = (
    <span className="today-item-meta">
      <span className="today-meta-kind">{t(KIND_LABEL[item.kind])}</span>
      {action && <span>{t(action)}</span>}
      {where && <span>{where}</span>}
      {item.who && <span>{item.who === "you" ? t("You") : item.who}</span>}
      {item.detail && !folded && <span>{item.detail}</span>}
    </span>
  );
  const title = item.url ? (
    <a className="today-item-title" href={item.url} target="_blank" rel="noreferrer">
      {item.title}
    </a>
  ) : (
    <span className="today-item-title">{item.title}</span>
  );
  return (
    <li className={`today-item today-kind-${item.kind}`}>
      <time dateTime={item.at}>{formatClock(item.at)}</time>
      <span className="today-kind">{t(KIND_LABEL[item.kind])}</span>
      <div className="today-item-body">
        {folded ? (
          <details>
            <summary>
              {title}
              {meta}
            </summary>
            <p className="today-item-detail">{item.detail}</p>
          </details>
        ) : (
          <>
            {title}
            {meta}
          </>
        )}
        {conversation && (
          <button type="button" className="link-button today-open" onClick={(e) => nav.open(conversation, e)}>
            {t("Open the conversation")}
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * One plain line for the day: the first line of its summary, else what was counted. Home shows it under
 * the greeting; the fold below it holds the rest.
 */
export function dayLine(view: TodayView | undefined, isToday: boolean): string | undefined {
  if (!view) return undefined;
  const first = view.summary?.text
    .split("\n")
    .map((line) =>
      line
        .replace(/^[\s#>*\-+\d.]+/, "")
        .replace(/[*_`]/g, "")
        .trim(),
    )
    .find(Boolean);
  if (first) return first;
  if (view.items.length === 0) return isToday ? t("Nothing recorded yet today.") : t(NOTHING);
  const parts = FILTERS.slice(1).flatMap((filter) => {
    const count = view.items.filter((item) => filter.kinds.includes(item.kind)).length;
    return count > 0 ? [`${t(filter.label)} ${count}`] : [];
  });
  return [
    isToday
      ? plural(view.items.length, "{count} thing happened today", "{count} things happened today")
      : plural(view.items.length, "{count} thing happened", "{count} things happened"),
    ...parts,
  ].join(" · ");
}

/**
 * The day's flow, folded under Home's day line: other days an arrow or a date away, the summary in full
 * with its button and its daily time, then the timeline it is written from, with a filter per kind.
 */
export function DayFlow({
  day,
  onDay,
  view,
}: {
  day: string;
  onDay: (day: string) => void;
  view: TodayView | undefined;
}) {
  const { request } = useStore();
  const current = dayOf(new Date());
  const [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);

  const counts = useMemo(() => {
    const items = view?.items ?? [];
    return new Map(
      FILTERS.map((f) => [
        f.key,
        f.kinds.length ? items.filter((i) => f.kinds.includes(i.kind)).length : items.length,
      ]),
    );
  }, [view]);
  // A filter with nothing on this day (chosen on another day) shows everything.
  const chosen = (counts.get(filter) ?? 0) > 0 ? filter : "all";
  const shown = useMemo(() => {
    const kinds = FILTERS.find((f) => f.key === chosen)?.kinds ?? [];
    // Each item keeps its place in the day's list as its key, whatever the filter shows.
    const items = (view?.items ?? []).map((item, place) => ({ item, key: `${item.at}:${place}` }));
    return (kinds.length ? items.filter(({ item }) => kinds.includes(item.kind)) : items).reverse();
  }, [view, chosen]);

  const make = async () => {
    setBusy(true);
    try {
      await request({ type: "today_make", day });
    } finally {
      setBusy(false);
    }
  };
  const setSettings = async (settings: { autoOn?: boolean; autoTime?: string; morningInclude?: boolean }) => {
    setSaving(true);
    try {
      await request({ type: "today_settings_set", settings });
      await request({ type: "today_get", day });
    } finally {
      setSaving(false);
    }
  };
  const making = busy || view?.making === true;
  const summary = view?.summary;
  const error = view?.error === NOTHING ? undefined : view?.error;

  return (
    <div className="day-flow">
      <div className="today-nav">
        <button
          type="button"
          className="icon-button"
          aria-label={t("Previous day")}
          title={t("Previous day")}
          onClick={() => onDay(shift(day, -1))}
        >
          <BackIcon />
        </button>
        <input
          type="date"
          value={day}
          max={current}
          aria-label={t("Day")}
          onChange={(e) => e.target.value && onDay(e.target.value)}
        />
        <button
          type="button"
          className="icon-button"
          aria-label={t("Next day")}
          title={t("Next day")}
          disabled={day >= current}
          onClick={() => onDay(shift(day, 1))}
        >
          <ForwardIcon />
        </button>
        {day !== current && (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => onDay(current)}
          >
            {t("Today")}
          </button>
        )}
        <span className="day-flow-date">{longDay(day)}</span>
        <button
          type="button"
          className="button button-secondary button-small day-flow-make"
          disabled={!view || making || view.items.length === 0}
          onClick={() => void make()}
        >
          {making ? t("Preparing…") : summary ? t("Prepare it again") : t("Prepare the summary")}
        </button>
      </div>

      {summary && (
        <div className="day-flow-summary">
          <MarkdownText className="markdown today-summary-text" text={summary.text} />
          <p className="today-made">
            {summary.by === "vidar"
              ? t("Counted by Vidar at {time}: no lead bot wrote it.", { time: formatClock(summary.madeAt) })
              : t("Written by {who} at {time}", { who: summary.by, time: formatClock(summary.madeAt) })}
          </p>
        </div>
      )}
      {error && <p className="today-error">{error}</p>}

      {view && view.items.length > 0 && (
        <div className="today-filters" role="toolbar" aria-label={t("Show")}>
          {FILTERS.filter((f) => f.key === "all" || (counts.get(f.key) ?? 0) > 0).map((f) => (
            <button
              key={f.key}
              type="button"
              className="chip today-filter"
              aria-pressed={chosen === f.key}
              onClick={() => setFilter(f.key)}
            >
              {t(f.label)} <span className="today-count">{counts.get(f.key) ?? 0}</span>
            </button>
          ))}
        </div>
      )}
      {!view ? (
        <p className="muted empty-line">{t("Loading…")}</p>
      ) : shown.length === 0 ? (
        <p className="muted empty-line">{t("Nothing was recorded on this day.")}</p>
      ) : (
        <ol className="today-items">
          {shown.map(({ item, key }) => (
            <Item key={key} item={item} />
          ))}
        </ol>
      )}

      {view && (
        <div className="today-settings">
          <label className="check">
            <input
              type="checkbox"
              checked={view.autoOn}
              disabled={saving}
              onChange={(e) => void setSettings({ autoOn: e.target.checked })}
            />
            {t("Prepare today's summary by itself at")}
          </label>
          <input
            type="time"
            value={view.autoTime}
            disabled={saving || !view.autoOn}
            aria-label={t("Time of the daily summary")}
            onChange={(e) => e.target.value && void setSettings({ autoTime: e.target.value })}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={view.morningInclude}
              disabled={saving}
              onChange={(e) => void setSettings({ morningInclude: e.target.checked })}
            />
            {t("Put the previous day's summary in the morning report")}
          </label>
        </div>
      )}
    </div>
  );
}
