/**
 * Home at the foot of the sidebar's list (ADR 0045, amended 2026-12-18): one quiet row while nothing needs
 * the owner (how many agents work, or "Nothing waits"), grown by itself into a short list of what waits
 * while something does (`sideNotices.ts`), and small again once that is answered. A click opens the Home
 * board, where each thing has its buttons. While the board is on screen the row stays small: the board
 * already says it. Styled under `.side-home` in `styles/shell.css`.
 */
import type { MouseEvent } from "react";
import { useFaultsSeen } from "./faultsSeen.ts";
import { healthErrors } from "./HealthStrip.tsx";
import { waitingFor } from "./Home.tsx";
import { plural, t } from "./i18n.tsx";
import { HomeIcon } from "./icons.tsx";
import { SIDE_NOTICES_SHOWN, sideNotices } from "./sideNotices.ts";
import { useStore } from "./store.tsx";
import { useUpdate } from "./updater.ts";

export function SideHome({
  current,
  boardShown,
  onOpen,
}: {
  /** The focused pane shows Home. */
  current: boolean;
  /** The Home board is on screen in some pane. */
  boardShown: boolean;
  onOpen: (event: MouseEvent) => void;
}) {
  const { workspace } = useStore();
  const update = useUpdate();
  const waiting = waitingFor(workspace, update, useFaultsSeen());
  const notices = sideNotices(workspace, waiting);
  const problems = workspace?.health.length ?? 0;
  const errors = healthErrors(workspace);
  const working =
    (workspace?.runs ?? []).filter((run) => run.status === "starting" || run.status === "working").length +
    (workspace?.chats ?? []).filter((chat) => chat.status === "working").length;
  const grown = notices.length > 0 && !boardShown;
  const rows = notices.slice(0, SIDE_NOTICES_SHOWN);
  const more = notices.length - rows.length;
  return (
    <div className="side-foot">
      <button
        type="button"
        className="side-home"
        data-grown={grown || undefined}
        data-tone={errors > 0 ? "error" : undefined}
        aria-current={current ? "page" : undefined}
        onClick={onOpen}
      >
        <span className="side-home-head">
          <HomeIcon />
          <span className="side-home-name">{t("Home")}</span>
          {waiting.length > 0 && (
            <span className="side-home-count num" data-tone="wait">
              {waiting.length}
              <span className="visually-hidden"> {t("waiting for you")}</span>
            </span>
          )}
          {problems > 0 && (
            <span className="side-home-count num" data-tone={errors > 0 ? "error" : "warning"}>
              {problems}
              <span className="visually-hidden"> {t("problems")}</span>
            </span>
          )}
          {notices.length === 0 && (
            <span className="side-home-meta">
              {working > 0 ? t("{count} working", { count: working }) : t("Nothing waits")}
            </span>
          )}
        </span>
        {grown && (
          <span className="side-home-fold">
            <span className="side-home-rows">
              {rows.map((notice) => (
                <span key={notice.key} className="side-home-row" data-tone={notice.tone}>
                  <i className="side-home-dot" aria-hidden="true" />
                  <span className="side-home-who">{notice.who}</span>
                  <span className="side-home-what">{notice.what}</span>
                </span>
              ))}
              {more > 0 && (
                <span className="side-home-more">{plural(more, "and {count} more", "and {count} more")}</span>
              )}
            </span>
          </span>
        )}
      </button>
    </div>
  );
}
