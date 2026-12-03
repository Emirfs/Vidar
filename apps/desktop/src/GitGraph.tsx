import type { GitCommitRow } from "@vidar/protocol";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { GraphRow } from "./GitLanes.ts";
import { locale, t } from "./i18n.tsx";

/** Row height in pixels: rows are positioned by index, so only the visible ones are drawn. */
const ROW = 28;
const LANE = 14;
/** Rows drawn above and below the visible ones, so a fast scroll shows no gap. */
const OVERSCAN = 12;
/** Ask for the next page this many rows before the end. */
const AHEAD = 60;
/** Fork-like lane colours, readable on both themes. */
const COLORS = ["#3b82f6", "#d97757", "#22a06b", "#a855f7", "#e5a50a", "#0ea5b7", "#e0457b", "#6366f1"];
export const colorOf = (index: number) => COLORS[index % COLORS.length];

export interface RefBadge {
  name: string;
  kind: "head" | "branch" | "remote" | "tag";
  /** A local branch level with its upstream: the remote's name (`origin`) shows inside its badge. */
  synced?: string;
}

const x = (lane: number) => lane * LANE + LANE / 2;

function Lanes({ row, width }: { row: GraphRow; width: number }) {
  const mid = ROW / 2;
  return (
    <svg className="git-lanes" width={width} height={ROW} aria-hidden="true">
      {row.segments.map((segment) => {
        const [top, bottom] = segment.half === "top" ? [0, mid] : [mid, ROW];
        const [x1, x2] = [x(segment.from), x(segment.to)];
        const bend = (top + bottom) / 2;
        return (
          <path
            key={`${segment.half}:${segment.from}:${segment.to}`}
            d={
              x1 === x2
                ? `M${x1} ${top}V${bottom}`
                : `M${x1} ${top}C${x1} ${bend} ${x2} ${bend} ${x2} ${bottom}`
            }
            stroke={colorOf(segment.color)}
            strokeWidth={2}
            fill="none"
          />
        );
      })}
      <circle
        cx={x(row.column)}
        cy={mid}
        r={4.5}
        fill={colorOf(row.color)}
        stroke="var(--surface)"
        strokeWidth={1.5}
      />
    </svg>
  );
}

/** An author's initials on a colour of their own, as Fork shows them beside each commit. */
function Avatar({ name, email }: { name: string; email: string }) {
  let hash = 0;
  for (const char of email || name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const words = name.trim().split(/\s+/).filter(Boolean);
  const initials = (words.length > 1 ? [words[0], words.at(-1)] : [words[0]])
    .map((word) => [...(word ?? "")][0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span className="git-avatar" style={{ background: colorOf(hash) }} aria-hidden="true">
      {initials || "?"}
    </span>
  );
}

const date = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });

/** How long ago, as a list reads it ("3 hours ago"); the full date is the tooltip. */
function ago(seconds: number): string {
  const elapsed = seconds - Date.now() / 1000;
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  const format = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });
  for (const [unit, size] of units)
    if (Math.abs(elapsed) >= size) return format.format(Math.round(elapsed / size), unit);
  return format.format(0, "minute");
}

/**
 * The commit list with its lanes, virtualized: however long the history, only the rows on screen exist,
 * and the next page is asked for as the end comes near (no fixed number of commits is ever the limit).
 * Branch badges take their lane's colour, so a name and its line read as one.
 */
export function GitGraph({
  commits,
  rows,
  refs,
  head,
  selected,
  more,
  loading,
  loadMore,
  select,
  menu,
}: {
  commits: readonly GitCommitRow[];
  /** The lanes of each commit (`graphRows`); empty for a file's history, whose parents are not the graph's. */
  rows: readonly GraphRow[];
  refs: ReadonlyMap<string, RefBadge[]>;
  head: string | undefined;
  selected: string | undefined;
  more: boolean;
  loading: boolean;
  loadMore: () => void;
  select: (commit: GitCommitRow) => void;
  menu: (commit: GitCommitRow, event: MouseEvent) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const width = useMemo(() => {
    let widest = 0;
    for (const row of rows)
      for (const segment of row.segments) widest = Math.max(widest, segment.from, segment.to, row.column);
    return (widest + 1) * LANE + 4;
  }, [rows]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => setView({ top: element.scrollTop, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const first = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const last = Math.min(commits.length, Math.ceil((view.top + view.height) / ROW) + OVERSCAN);
  useEffect(() => {
    if (more && !loading && last + AHEAD >= commits.length) loadMore();
  }, [more, loading, last, commits.length, loadMore]);

  const index = commits.findIndex((commit) => commit.id === selected);
  // A commit chosen elsewhere (a branch in the sidebar) is brought into view.
  useEffect(() => {
    const element = scroller.current;
    if (!element || index < 0) return;
    const at = index * ROW;
    if (at < element.scrollTop || at + ROW > element.scrollTop + element.clientHeight)
      element.scrollTop = Math.max(0, at - element.clientHeight / 3);
  }, [index]);
  const move = (event: KeyboardEvent) => {
    const step =
      event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowUp"
          ? -1
          : event.key === "PageDown"
            ? 20
            : event.key === "PageUp"
              ? -20
              : 0;
    if (!step) return;
    event.preventDefault();
    const next = commits[Math.min(commits.length - 1, Math.max(0, index + step))];
    if (!next) return;
    select(next);
    const element = scroller.current;
    const at = commits.indexOf(next) * ROW;
    if (element && (at < element.scrollTop || at + ROW > element.scrollTop + element.clientHeight))
      element.scrollTop = at - element.clientHeight / 2;
  };

  return (
    <div
      ref={scroller}
      className="git-graph"
      role="listbox"
      aria-label={t("Commits")}
      aria-activedescendant={selected ? `git-commit-${selected}` : undefined}
      tabIndex={0}
      onKeyDown={move}
      onScroll={(event) =>
        setView({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight })
      }
    >
      <div className="git-graph-body" style={{ height: commits.length * ROW }}>
        {commits.slice(first, last).map((commit, offset) => {
          const position = first + offset;
          const row = rows[position];
          const badges = refs.get(commit.id) ?? [];
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the list itself takes the arrow keys.
            <div
              key={commit.id}
              id={`git-commit-${commit.id}`}
              tabIndex={-1}
              role="option"
              aria-selected={commit.id === selected}
              className="git-row"
              data-head={commit.id === head || undefined}
              style={{ top: position * ROW, height: ROW }}
              onClick={() => select(commit)}
              onContextMenu={(event) => {
                event.preventDefault();
                select(commit);
                menu(commit, event);
              }}
            >
              {row && <Lanes row={row} width={width} />}
              <span className="git-subject">
                {badges.map((badge) => (
                  <span
                    key={`${badge.kind}:${badge.name}`}
                    className="git-badge"
                    data-kind={badge.kind}
                    title={
                      badge.synced
                        ? t("{branch}, level with {remote}", {
                            branch: badge.name,
                            remote: `${badge.synced}/${badge.name}`,
                          })
                        : badge.name
                    }
                    style={
                      row && (badge.kind === "branch" || badge.kind === "head")
                        ? ({ "--lane": colorOf(row.color) } as CSSProperties)
                        : undefined
                    }
                  >
                    {badge.name}
                    {badge.synced && <span className="git-badge-remote">{badge.synced}</span>}
                  </span>
                ))}
                <span className="git-subject-text">{commit.subject}</span>
              </span>
              <span className="git-author" title={commit.email}>
                <Avatar name={commit.author} email={commit.email} />
                <span className="git-author-name">{commit.author}</span>
              </span>
              <span className="git-date" title={date(commit.time)}>
                {ago(commit.time)}
              </span>
              <span className="git-sha mono">{commit.id.slice(0, 8)}</span>
            </div>
          );
        })}
      </div>
      {loading && <p className="muted git-graph-note">{t("Loading commits…")}</p>}
      {!loading && commits.length === 0 && <p className="muted git-graph-note">{t("No commits yet.")}</p>}
    </div>
  );
}
