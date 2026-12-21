/**
 * The sidebar's list while the notes app is in the focused pane (ADR 0048), in place of the conversations:
 * the notes (all, pinned, with open checklist items), their `#tags` with counts, and the memory cards the
 * bots read (all, from Claude Code, decisions, lessons). Each row sets the focused pane's view and filter.
 */
import type { PaneView } from "@vidar/protocol";
import type { ReactNode } from "react";
import { t } from "./i18n.tsx";
import {
  ArtifactIcon,
  CardsIcon,
  CheckIcon,
  CloseIcon,
  NoteIcon,
  PenIcon,
  PinIcon,
  SidebarIcon,
  TerminalIcon,
} from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { useNav } from "./nav.tsx";
import { cardsIn, createNote, notesIn, notesScope, tagColour, tagCounts, useNotes } from "./notesStore.ts";
import { useStore } from "./store.tsx";

export function NotesNav({
  view,
  narrow,
  onCloseMenu,
  onCollapse,
  collapseCombo,
  foot,
}: {
  /** The focused pane's view: the notes app on one of its filters. */
  view: Extract<PaneView, { page: "notebook" | "memory" }>;
  narrow: boolean;
  onCloseMenu: () => void;
  onCollapse: () => void;
  collapseCombo?: string;
  /** Under the list, as under the conversations: Home's summary. */
  foot?: ReactNode;
}) {
  const { workspace, request } = useStore();
  const { go } = useNav();
  const userId = workspace?.team.me.userId ?? "";
  const { notes = [] } = useNotes(notesScope(userId), request);
  const memories = workspace?.memories ?? [];
  const writable = workspace?.team.me.role !== "viewer";
  const here = (page: "notebook" | "memory", filter?: string) =>
    view.page === page && (view.filter ?? undefined) === filter;
  const pick = (next: PaneView) => {
    go(next);
    if (narrow) onCloseMenu();
  };
  const row = (
    page: "notebook" | "memory",
    filter: string | undefined,
    icon: ReactNode,
    label: string,
    count: number,
  ) => (
    <button
      key={`${page}:${filter ?? ""}`}
      type="button"
      className="notes-nav-row"
      aria-current={here(page, filter) ? "page" : undefined}
      onClick={() => pick(filter === undefined ? { page } : { page, filter })}
    >
      <span className="notes-nav-icon">{icon}</span>
      <span className="notes-nav-label">{label}</span>
      <span className="notes-nav-count num">{count}</span>
    </button>
  );

  return (
    <div className="side-list notes-nav">
      <div className="side-list-head" data-tauri-drag-region>
        <b className="notes-nav-title">{t("Notes")}</b>
        {writable && (
          <IconButton
            label={t("New note")}
            onClick={async () => {
              if ((await createNote(request, t("Untitled"))) !== undefined) pick({ page: "notebook" });
            }}
          >
            <PenIcon />
          </IconButton>
        )}
        {narrow ? (
          <IconButton label={t("Close menu")} onClick={onCloseMenu}>
            <CloseIcon />
          </IconButton>
        ) : (
          <IconButton label={t("Collapse sidebar")} combo={collapseCombo} onClick={onCollapse}>
            <SidebarIcon />
          </IconButton>
        )}
      </div>
      <nav className="notes-nav-body" aria-label={t("Notes")}>
        {row("notebook", undefined, <NoteIcon />, t("All"), notes.length)}
        {row("notebook", "pinned", <PinIcon />, t("Pinned notes"), notesIn(notes, "pinned").length)}
        {row("notebook", "todo", <CheckIcon />, t("To do"), notesIn(notes, "todo").length)}
        {notes.length > 0 && <h2 className="notes-nav-section">{t("Tags")}</h2>}
        {tagCounts(notes).map(([tag, count]) =>
          row(
            "notebook",
            `tag:${tag}`,
            <span className="notes-nav-hash" style={{ color: tagColour(tag) }}>
              #
            </span>,
            tag,
            count,
          ),
        )}
        <h2 className="notes-nav-section notes-nav-memory">
          {t("Memory")}
          <span className="notes-nav-lock" title={t("Bots read these cards")}>
            {t("bots read")}
          </span>
        </h2>
        {row("memory", undefined, <CardsIcon />, t("All cards"), cardsIn(memories, undefined).length)}
        {row(
          "memory",
          "claude-code",
          <TerminalIcon />,
          t("From Claude Code"),
          cardsIn(memories, "claude-code").length,
        )}
        {row(
          "memory",
          "decision",
          <i className="notes-kind-dot" data-kind="decision" />,
          t("Decisions"),
          cardsIn(memories, "decision").length,
        )}
        {row(
          "memory",
          "lesson",
          <i className="notes-kind-dot" data-kind="lesson" />,
          t("Lessons"),
          cardsIn(memories, "lesson").length,
        )}
      </nav>
      <button
        type="button"
        className="notes-nav-row notes-nav-foot"
        onClick={() => pick({ page: "artifacts" })}
      >
        <span className="notes-nav-icon">
          <ArtifactIcon />
        </span>
        <span className="notes-nav-label">{t("Artifacts")}</span>
      </button>
      {foot}
    </div>
  );
}
