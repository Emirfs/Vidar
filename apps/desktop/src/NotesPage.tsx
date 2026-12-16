/**
 * The notes app (ADR 0048): the user's private notes and the memory cards bots read, in one place with
 * three columns like Bear. The sidebar (`NotesNav.tsx`) picks a filter; the middle lists the notes (pinned
 * first) or the cards; the right edits the open note in a live-preview Markdown editor (`noteEditor.ts`) or
 * shows the open card. One search covers both. Notes never reach agents: only a selection the user adds to
 * memory with "Add to memory" becomes a card. A note saves itself a moment after typing stops, from the
 * revision it started from (a save on top of a newer one is refused and both texts are offered); unsaved
 * text waits in local storage (`noteDrafts.ts`).
 */
import type { EditorView } from "@codemirror/view";
import {
  type MemoryDraft,
  type MemoryEntry,
  type MemoryKind,
  type MemoryRecall,
  type MemoryRoute,
  memoryOrigin,
  NOTE_TAG,
  NOTE_TEXT_CHARS,
  type Note,
  type NoteHit,
  type NoteSummary,
  type PaneView,
  readNote,
  type WorkspaceState,
} from "@vidar/protocol";
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { chatFace, Face } from "./Face.tsx";
import { locale, msg, plural, t } from "./i18n.tsx";
import {
  BackIcon,
  BranchIcon,
  CameraIcon,
  CardsIcon,
  CheckIcon,
  ChipIcon,
  CodeIcon,
  EditIcon,
  FormatIcon,
  GraphIcon,
  InfoIcon,
  JiraIcon,
  LinkIcon,
  ListIcon,
  LockIcon,
  MoreIcon,
  NoteIcon,
  PenIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  SortIcon,
  TableIcon,
  TeamIcon,
  TerminalIcon,
  TrashIcon,
  UndoIcon,
} from "./icons.tsx";
import { IconButton, keyLabel } from "./keys.tsx";
import { MemoryChanges } from "./MemoryChanges.tsx";
import { MemoryGraph } from "./MemoryGraph.tsx";
import { MemorySelection } from "./MemorySelection.tsx";
import { cardCount, keepInfoOpen, kindLabel, storedInfoOpen } from "./memoryNav.ts";
import { type Recaller, recallersByCard, recallTip } from "./memoryRecalls.ts";
import { useMenu } from "./menu.tsx";
import { PaneFocusContext, useNav, usePaneBack } from "./nav.tsx";
import { dropDraft, readDraft, writeDraft } from "./noteDrafts.ts";
import {
  createNoteEditor,
  formatNote,
  insertBlock,
  type NoteFormat,
  replaceText,
  TAG_LINE,
} from "./noteEditor.ts";
import {
  cardsIn,
  createNote,
  notesIn,
  notesScope,
  reloadNotes,
  selectNote,
  tagColour,
  useNotes,
} from "./notesStore.ts";
import { RetroPanel } from "./RetroPanels.tsx";
import { useStore } from "./store.tsx";
import { TeamPool } from "./TeamPool.tsx";

/** How long typing must pause before the note saves itself. */
const AUTOSAVE_MS = 800;
/** How long typing in the search must pause before the service is asked. */
const SEARCH_MS = 200;
/** How long a toast with Undo stays. */
const TOAST_MS = 6000;
const SORT_KEY = "vidar.notes.sort";

type NotesView = Extract<PaneView, { page: "notebook" | "memory" }>;
type SaveState = "saved" | "unsaved" | "saving" | "conflict" | "error";
type NoteSort = "updated" | "created" | "title";

/** The kinds "Add to memory" offers, as the prototype's karar / ders / tercih / proje. */
const ADD_KINDS: readonly MemoryKind[] = ["decision", "lesson", "preference", "project"];

const FILTER_LABELS: Record<string, string> = {
  pinned: msg("Pinned notes"),
  todo: msg("To do"),
  "claude-code": msg("From Claude Code"),
  decision: msg("Decisions"),
  lesson: msg("Lessons"),
  preference: msg("Preferences"),
  project: msg("Projects"),
};

/** The filter's name in the list's head and the editor's crumb. */
function filterLabel(view: NotesView): string {
  if (view.filter?.startsWith("tag:")) return `#${view.filter.slice(4)}`;
  if (view.filter && FILTER_LABELS[view.filter]) return t(FILTER_LABELS[view.filter] as string);
  return view.page === "memory" ? t("All cards") : t("All");
}

/** A day as the list says it: the time today, Yesterday, a weekday this week, else the date. */
function when(iso: string, withTime = false): string {
  const date = new Date(iso);
  const now = new Date();
  const days = Math.round(
    (new Date(now.toDateString()).getTime() - new Date(date.toDateString()).getTime()) / 86_400_000,
  );
  const time = date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  if (days === 0) return withTime ? `${t("Today")} ${time}` : time;
  if (days === 1) return t("Yesterday");
  if (days > 1 && days < 7) return date.toLocaleDateString(locale(), { weekday: "short" });
  return date.toLocaleDateString(locale(), { day: "numeric", month: "short" });
}

/** The words a reader reads: no code, images, Markdown marks or tags. */
function wordCount(text: string): number {
  const prose = text
    .replace(/^\s*(```|~~~)[\s\S]*?^\s*\1\s*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(NOTE_TAG, " ")
    .replace(/<\/?u>/g, " ");
  return prose.match(/[\p{L}\p{N}][\p{L}\p{N}'.,]*/gu)?.length ?? 0;
}

/** A selection as a card's text: Markdown's marks off, one paragraph. */
function cardText(selection: string): string {
  return selection
    .replace(/^\s*[-*+] \[[ xX]\] |^\s*[-*+] |^\s*#{1,6} /gm, "")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/<\/?u>|\*\*|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4000);
}

/** A card's title: its first sentence, as the service names the agent's cards. */
function cardTitle(text: string): string {
  const first = text.split(/(?<=[.!?])\s/, 1)[0] ?? text;
  return first.length > 120 ? `${first.slice(0, 119)}…` : first;
}

export function NotesPage({ view }: { view: NotesView }) {
  const { workspace } = useStore();
  if (!workspace) return <p role="status">{t("Waiting for the service…")}</p>;
  return <NotesApp key={workspace.team.me.userId} view={view} workspace={workspace} />;
}

/** A toast at the foot of the open item: what just happened, with its undo or a way there. */
interface Toast {
  id: number;
  body: ReactNode;
}

function NotesApp({ view, workspace }: { view: NotesView; workspace: WorkspaceState }) {
  const { request } = useStore();
  const { go } = useNav();
  const focused = useContext(PaneFocusContext);
  const { userId, role } = workspace.team.me;
  const readOnly = role === "viewer";
  const scope = notesScope(userId);
  const { notes, error: listError, selected } = useNotes(scope, request);
  const [infoOpen, setInfoOpenState] = useState(storedInfoOpen);
  const setInfoOpen = (open: boolean) => {
    setInfoOpenState(open);
    keepInfoOpen(open);
  };
  /** A narrow pane shows the list or the open item, not both. */
  const [show, setShow] = useState<"list" | "item">("list");
  const [card, setCard] = useState<MemoryEntry>();
  const [route, setRoute] = useState<MemoryRoute | null>();
  const [toast, setToastState] = useState<Toast>();
  const toastTimer = useRef(0);
  const setToast = useCallback((body: ReactNode | undefined) => {
    window.clearTimeout(toastTimer.current);
    if (body === undefined) return setToastState(undefined);
    setToastState({ id: Date.now(), body });
    toastTimer.current = window.setTimeout(() => setToastState(undefined), TOAST_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  const searchRef = useRef<HTMLInputElement>(null);
  // One column at a time below this width (as `notes.css` lays it out): there Back returns to the list.
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setNarrow((entry?.contentRect.width ?? 1000) <= 640));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const backToList = useCallback(() => setShow("list"), []);
  usePaneBack(narrow && show === "item" ? backToList : undefined);

  // With no note of the list open, its first one opens, as a notes app does.
  const listed = notes && view.page === "notebook" ? notesIn(notes, view.filter) : undefined;
  const firstShown = listed?.[0]?.id;
  const selectedListed = listed?.some((note) => note.id === selected) ?? true;
  useEffect(() => {
    if (firstShown && !selectedListed) selectNote(firstShown);
  }, [firstShown, selectedListed]);

  // Ctrl+K inside the app searches notes and memory, in place of the command palette.
  useEffect(() => {
    if (!focused) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
      if ((event.ctrlKey || event.metaKey) && event.key === ".") {
        event.preventDefault();
        setInfoOpenState((open) => {
          keepInfoOpen(!open);
          return !open;
        });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [focused]);

  const openNote = (noteId: string) => {
    const summary = notes?.find((note) => note.id === noteId);
    const listed =
      summary && notesIn([summary], view.page === "notebook" ? view.filter : undefined).length > 0;
    if (view.page !== "notebook" || !listed) go({ page: "notebook" });
    selectNote(noteId);
    setShow("item");
  };
  const openCard = (entry: MemoryEntry) => {
    if (view.page !== "memory" || view.filter === "graph" || view.filter === "pool") go({ page: "memory" });
    setCard(entry);
    setShow("item");
  };
  const openByTitle = async (title: string) => {
    const wanted = title.trim().toLocaleLowerCase(locale());
    const found = notes?.find((note) => note.title.trim().toLocaleLowerCase(locale()) === wanted);
    if (found) openNote(found.id);
    else if (!readOnly && (await createNote(request, title.trim())) !== undefined) {
      go({ page: "notebook" });
      setShow("item");
    }
  };

  const memoryWide = view.page === "memory" && (view.filter === "graph" || view.filter === "pool");

  return (
    <div ref={root} className="notes-app" data-show={show} data-info={infoOpen || undefined}>
      <div className="notes-top">
        {show === "item" && (
          <IconButton label={t("Back")} className="notes-back" onClick={() => setShow("list")}>
            <BackIcon />
          </IconButton>
        )}
        <SearchBox inputRef={searchRef} notes={notes ?? []} onNote={openNote} onCard={openCard} />
        <IconButton
          label={t("Info")}
          combo="mod+."
          pressed={infoOpen}
          className="notes-info-toggle"
          onClick={() => setInfoOpen(!infoOpen)}
        >
          <InfoIcon />
        </IconButton>
      </div>
      {memoryWide ? (
        <section className="notes-card notes-wide" aria-label={filterLabel(view)}>
          <header className="notes-head">
            <button type="button" className="notes-crumb-button" onClick={() => go({ page: "memory" })}>
              <CardsIcon />
              {t("Memory")}
            </button>
            <span className="notes-crumb-sep">›</span>
            <b>{view.filter === "graph" ? t("Memory graph") : t("Team pool")}</b>
          </header>
          <div className="notes-wide-body">
            {view.filter === "graph" ? (
              <MemoryGraph memories={workspace.memories} canChange={!readOnly} />
            ) : (
              <TeamPool workspace={workspace} />
            )}
          </div>
        </section>
      ) : (
        <div className="notes-panes">
          {view.page === "notebook" ? (
            <>
              <NoteList
                view={view}
                notes={notes}
                error={listError}
                selected={selected}
                readOnly={readOnly}
                onOpen={openNote}
              />
              {selected && notes?.some((note) => note.id === selected) ? (
                <NoteEditor
                  key={selected}
                  noteId={selected}
                  scope={scope}
                  view={view}
                  summary={notes.find((note) => note.id === selected)}
                  readOnly={readOnly}
                  infoOpen={infoOpen}
                  onWiki={(title) => void openByTitle(title)}
                  onToast={setToast}
                  onShowCard={openCard}
                  onDeleted={() => setShow("list")}
                />
              ) : (
                <section className="notes-card notes-editor notes-blank" aria-label={t("Note")}>
                  <NoteIcon />
                  <p>
                    {notes && notes.length > 0
                      ? t("Choose a note, or start a new one.")
                      : t("Write your first note.")}
                  </p>
                  {!readOnly && (
                    <button
                      type="button"
                      className="button button-primary"
                      onClick={async () => {
                        if ((await createNote(request, t("Untitled"))) !== undefined) setShow("item");
                      }}
                    >
                      {t("New note")}
                    </button>
                  )}
                </section>
              )}
            </>
          ) : (
            <MemoryPanes
              view={view}
              workspace={workspace}
              card={card}
              onCard={(entry) => {
                setCard(entry);
                if (entry) setShow("item");
              }}
              route={route}
              onRoute={setRoute}
              infoOpen={infoOpen}
              onToast={setToast}
            />
          )}
        </div>
      )}
      {toast && (
        <div key={toast.id} className="notes-toast" role="status">
          {toast.body}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------------
 * Search: one box over the notes (the service's full-text `note_search`) and the cards (`memory_list`).
 * ---------------------------------------------------------------------------------------------------- */

function SearchBox({
  inputRef,
  notes,
  onNote,
  onCard,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  notes: readonly NoteSummary[];
  onNote: (noteId: string) => void;
  onCard: (entry: MemoryEntry) => void;
}) {
  const { request } = useStore();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<{ notes: NoteHit[]; cards: MemoryEntry[] }>();
  const [active, setActive] = useState(0);

  useEffect(() => {
    const needle = query.trim();
    if (!needle) {
      setHits(undefined);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void Promise.all([
        request({ type: "note_search", query: needle }),
        request({ type: "memory_list", query: needle }),
      ]).then(([found, cards]) => {
        if (!live) return;
        setHits({ notes: found.noteHits ?? [], cards: (cards.memories ?? []).slice(0, 8) });
        setActive(0);
      });
    }, SEARCH_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [request, query]);

  const rows: ({ kind: "note"; hit: NoteHit } | { kind: "card"; entry: MemoryEntry })[] = [
    ...(hits?.notes ?? []).map((hit) => ({ kind: "note" as const, hit })),
    ...(hits?.cards ?? []).map((entry) => ({ kind: "card" as const, entry })),
  ];
  const choose = (index: number) => {
    const row = rows[index];
    if (!row) return;
    setOpen(false);
    inputRef.current?.blur();
    if (row.kind === "note") onNote(row.hit.noteId);
    else onCard(row.entry);
  };
  const noteHits = hits?.notes ?? [];
  const cardHits = hits?.cards ?? [];

  return (
    <div className="notes-search" data-open={(open && hits !== undefined) || undefined}>
      <SearchIcon />
      <input
        ref={inputRef}
        type="search"
        value={query}
        placeholder={t("Search notes and memory")}
        aria-label={t("Search notes and memory")}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (rows.length)
              setActive((at) => (at + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
          } else if (event.key === "Enter") {
            event.preventDefault();
            choose(active);
          } else if (event.key === "Escape") {
            setOpen(false);
            event.currentTarget.blur();
          }
        }}
      />
      <kbd className="notes-kbd">{keyLabel("mod+k")}</kbd>
      {open && hits !== undefined && (
        <div className="notes-results" role="listbox" aria-label={t("Search results")}>
          {noteHits.length > 0 && (
            <div className="notes-results-head">
              <NoteIcon />
              {t("Notes")}
              <span className="num">{noteHits.length}</span>
            </div>
          )}
          {noteHits.map((hit, index) => {
            const title = notes.find((note) => note.id === hit.noteId)?.title ?? t("Untitled");
            return (
              <button
                key={hit.noteId}
                type="button"
                role="option"
                aria-selected={index === active}
                className="notes-result"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(index)}
              >
                <b>{title}</b>
                <span>
                  {hit.mark ? (
                    <>
                      {hit.snippet.slice(0, hit.mark[0])}
                      <mark>{hit.snippet.slice(hit.mark[0], hit.mark[1])}</mark>
                      {hit.snippet.slice(hit.mark[1])}
                    </>
                  ) : (
                    hit.snippet
                  )}
                </span>
              </button>
            );
          })}
          {cardHits.length > 0 && (
            <div className="notes-results-head">
              <CardsIcon />
              {t("Memory")}
              <span className="num">{cardHits.length}</span>
            </div>
          )}
          {cardHits.map((entry, index) => (
            <button
              key={entry.id}
              type="button"
              role="option"
              aria-selected={noteHits.length + index === active}
              className="notes-result notes-result-card"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(noteHits.length + index)}
            >
              <KindChip kind={entry.kind} />
              <span>
                <Marked
                  text={entry.title === entry.text ? entry.text : `${entry.title} ${entry.text}`}
                  query={query}
                />
              </span>
            </button>
          ))}
          {rows.length === 0 && <p className="notes-results-none">{t("Nothing found")}</p>}
        </div>
      )}
    </div>
  );
}

/** A text with the first place a word of the query starts marked, the words before it cut short. */
function Marked({ text, query }: { text: string; query: string }) {
  const word = query.trim().split(/\s+/)[0]?.toLocaleLowerCase(locale()) ?? "";
  const at = word ? text.toLocaleLowerCase(locale()).indexOf(word) : -1;
  if (at < 0) return <>{text}</>;
  const from = Math.max(0, at - 28);
  return (
    <>
      {from > 0 ? "…" : ""}
      {text.slice(from, at)}
      <mark>{text.slice(at, at + word.length)}</mark>
      {text.slice(at + word.length)}
    </>
  );
}

/* ------------------------------------------------------------------------------------------------------
 * Notes: the list and the editor.
 * ---------------------------------------------------------------------------------------------------- */

function storedSort(): NoteSort {
  try {
    const value = localStorage.getItem(SORT_KEY);
    return value === "created" || value === "title" ? value : "updated";
  } catch {
    return "updated";
  }
}

const SORT_LABELS: Record<NoteSort, string> = {
  updated: msg("Sort: last changed"),
  created: msg("Sort: newest first"),
  title: msg("Sort: by title"),
};

function NoteList({
  view,
  notes,
  error,
  selected,
  readOnly,
  onOpen,
}: {
  view: NotesView;
  notes?: readonly NoteSummary[];
  error?: string;
  selected?: string;
  readOnly: boolean;
  onOpen: (noteId: string) => void;
}) {
  const { request } = useStore();
  const [sort, setSortState] = useState<NoteSort>(storedSort);
  const setSort = (next: NoteSort) => {
    setSortState(next);
    try {
      localStorage.setItem(SORT_KEY, next);
    } catch {
      /* The order lasts for this window. */
    }
  };
  const shown = useMemo(() => {
    const list = notesIn(notes ?? [], view.filter);
    if (sort === "created") list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (sort === "title") list.sort((a, b) => a.title.localeCompare(b.title, locale()));
    return list;
  }, [notes, view.filter, sort]);
  const grouped = view.filter !== "pinned" && shown.some((note) => note.pinned);
  const pinned = grouped ? shown.filter((note) => note.pinned) : [];
  const rest = grouped ? shown.filter((note) => !note.pinned) : shown;

  const row = (note: NoteSummary) => (
    <button
      key={note.id}
      type="button"
      className="notes-item"
      aria-current={note.id === selected ? "true" : undefined}
      onClick={() => onOpen(note.id)}
    >
      <b className="notes-item-title">{note.title || t("Untitled")}</b>
      <span className="notes-item-excerpt">{note.excerpt || t("No text")}</span>
      <span className="notes-item-meta">
        <span>{when(note.updatedAt, true)}</span>
        {note.tasks && <Tasks tasks={note.tasks} />}
        {note.tags.map((tag) => (
          <span key={tag} className="notes-tag" style={{ "--tc": tagColour(tag) } as React.CSSProperties}>
            #{tag}
          </span>
        ))}
        {note.image && <span className="notes-tag notes-tag-image">{t("image")}</span>}
      </span>
    </button>
  );

  return (
    <section className="notes-card notes-list" aria-label={filterLabel(view)}>
      <header className="notes-head">
        <b className="notes-head-title">{filterLabel(view)}</b>
        <span className="notes-head-count">{plural(shown.length, "{count} note", "{count} notes")}</span>
        <span className="notes-head-end">
          <Segment page="notebook" />
          <IconButton
            label={t(SORT_LABELS[sort])}
            onClick={() => setSort(sort === "updated" ? "created" : sort === "created" ? "title" : "updated")}
          >
            <SortIcon />
          </IconButton>
          {!readOnly && (
            <IconButton
              label={t("New note")}
              onClick={() => void createNote(request, t("Untitled")).then((id) => id && onOpen(id))}
            >
              <PlusIcon />
            </IconButton>
          )}
        </span>
      </header>
      <div className="notes-items">
        {error && <p className="inline-error">{error}</p>}
        {!notes && !error && <p className="notes-empty">{t("Loading…")}</p>}
        {notes && shown.length === 0 && (
          <p className="notes-empty">
            {notes.length === 0
              ? t("No notes yet. Only you can read what you write here.")
              : t("No note here.")}
          </p>
        )}
        {grouped && (
          <h3 className="notes-group">
            <PinIcon />
            {t("On top")}
          </h3>
        )}
        {pinned.map(row)}
        {grouped && <h3 className="notes-group">{t("Last changed")}</h3>}
        {rest.map(row)}
      </div>
    </section>
  );
}

/** On a phone the list's head switches between notes and memory, as the sidebar is a drawer there. */
function Segment({ page }: { page: "notebook" | "memory" }) {
  const { go } = useNav();
  return (
    <span className="notes-segment" role="radiogroup" aria-label={t("Notes or memory")}>
      <button type="button" aria-pressed={page === "notebook"} onClick={() => go({ page: "notebook" })}>
        {t("Notes")}
      </button>
      <button type="button" aria-pressed={page === "memory"} onClick={() => go({ page: "memory" })}>
        {t("Memory")}
      </button>
    </span>
  );
}

function Tasks({ tasks }: { tasks: readonly [number, number] }) {
  return (
    <span className="notes-tasks" data-all={tasks[0] === tasks[1] || undefined}>
      <CheckIcon />
      {tasks[0]}/{tasks[1]}
    </span>
  );
}

function NoteEditor({
  noteId,
  scope,
  view,
  summary,
  readOnly,
  infoOpen,
  onWiki,
  onToast,
  onShowCard,
  onDeleted,
}: {
  noteId: string;
  scope: string;
  view: NotesView;
  summary?: NoteSummary;
  readOnly: boolean;
  infoOpen: boolean;
  onWiki: (title: string) => void;
  onToast: (body: ReactNode | undefined) => void;
  onShowCard: (entry: MemoryEntry) => void;
  onDeleted: () => void;
}) {
  const { request, workspace } = useStore();
  const { go } = useNav();
  const menu = useMenu();
  /** The note as the service last had it. */
  const [base, setBase] = useState<Note>();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [state, setState] = useState<SaveState>("saved");
  const [conflict, setConflict] = useState<Note>();
  const [notice, setNotice] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selection, setSelection] = useState<{ left: number; right: number; top: number; bottom: number }>();
  const [asking, setAsking] = useState(false);
  const [phoneBar, setPhoneBar] = useState(false);
  const [addingTag, setAddingTag] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(undefined);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);

  // Opens the note, with its unsaved draft if there is one.
  useEffect(() => {
    let live = true;
    void request({ type: "note_read", noteId }).then((ack) => {
      if (!live) return;
      if (!ack.ok || !ack.note) {
        selectNote(undefined);
        return;
      }
      const note = ack.note;
      const draft = readDraft(localStorage, scope, note.id);
      if (draft && !readOnly && (draft.title !== note.title || draft.text !== note.text)) {
        setTitle(draft.title);
        setText(draft.text);
        setNotice(t("Recovered unsaved changes."));
        if (draft.revision !== note.revision) {
          setConflict(note);
          setState("conflict");
          setBase({ ...note, revision: draft.revision });
        } else {
          setBase(note);
          setState("unsaved");
        }
      } else {
        setBase(note);
        setTitle(note.title);
        setText(note.text);
        setState("saved");
      }
    });
    return () => {
      live = false;
    };
  }, [request, noteId, readOnly, scope]);

  const dirty = base !== undefined && (title !== base.title || text !== base.text);

  const save = useCallback(async (): Promise<boolean> => {
    if (!base || readOnly || conflict) return false;
    setState("saving");
    const ack = await request({ type: "note_save", noteId: base.id, revision: base.revision, title, text });
    if (!ack.ok || !ack.note) {
      setState("error");
      setNotice(ack.error ?? t("Saving failed. Your text is still here."));
      return false;
    }
    if (ack.noteConflict) {
      setConflict(ack.note);
      setState("conflict");
      return false;
    }
    setBase(ack.note);
    setState("saved");
    setNotice("");
    dropDraft(localStorage, scope, ack.note.id);
    void reloadNotes(request);
    return true;
  }, [base, readOnly, conflict, title, text, request, scope]);

  // Saves itself a moment after typing stops, and once more when the note closes with something unsaved.
  const pending = useRef<(() => Promise<boolean>) | undefined>(undefined);
  pending.current = dirty && !conflict && !readOnly ? save : undefined;
  useEffect(() => () => void pending.current?.(), []);
  useEffect(() => {
    if (!dirty || conflict || readOnly) return;
    setState((current) => (current === "saving" ? current : "unsaved"));
    const timer = window.setTimeout(() => void save(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [dirty, conflict, readOnly, save]);

  const keep = useRef({ base, title, text });
  keep.current = { base, title, text };
  const remember = useCallback(
    (next: { title?: string; text?: string }) => {
      const { base: from, title: lastTitle, text: lastText } = keep.current;
      if (!from) return;
      if (
        !writeDraft(localStorage, scope, from.id, {
          revision: from.revision,
          title: next.title ?? lastTitle,
          text: next.text ?? lastText,
        })
      )
        setNotice(t("This window cannot keep a draft; the note still saves itself."));
    },
    [scope],
  );

  // The editor, once the note is read; it lives as long as this note is open.
  const hooks = useRef({ onWiki, go, workspace, save });
  hooks.current = { onWiki, go, workspace, save };
  const loaded = base !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the editor is made once per note, from the text first read.
  useEffect(() => {
    if (!loaded || !host.current || editor.current) return;
    const made = createNoteEditor(host.current, text, {
      readOnly,
      placeholder: t("Start writing. # headings, - lists, - [ ] to-dos, ``` code, [[another note]], #tags."),
      hooks: {
        change: (next) => {
          setText(next);
          remember({ text: next });
        },
        select: setSelection,
        wiki: (wanted) => hooks.current.onWiki(wanted),
        reference: (kind, id) => {
          const site = hooks.current.workspace?.jira.site;
          if (kind === "issue" && site)
            window.open(`${site.replace(/\/$/, "")}/browse/${id}`, "_blank", "noreferrer");
          else if (kind === "pull") hooks.current.go({ page: "github" });
        },
        tag: (tag) => hooks.current.go({ page: "notebook", filter: `tag:${tag}` }),
        save: () => void hooks.current.save(),
      },
    });
    editor.current = made.view;
    return () => {
      made.view.destroy();
      editor.current = undefined;
    };
  }, [loaded]);

  // A new note starts with its title selected.
  useEffect(() => {
    if (loaded && base?.revision === 1 && !base.text && !readOnly) titleRef.current?.select();
  }, [loaded, base, readOnly]);

  // The title grows to fit, as a heading does.
  useEffect(() => {
    const box = titleRef.current;
    if (!box) return;
    box.style.height = "0";
    box.style.height = `${box.scrollHeight}px`;
  });

  const outline = useMemo(() => readNote(text), [text]);
  const words = useMemo(() => wordCount(text), [text]);

  function addTag(tag: string) {
    const clean = tag.trim().replace(/^#/, "").replace(/\s+/g, "-");
    const target = editor.current;
    if (!clean || !target || outline.tags.includes(clean)) return;
    const doc = target.state.doc;
    // Into the first line that holds only tags, else a line of its own on top, under the title.
    for (let n = 1; n <= doc.lines; n++) {
      const row = doc.line(n);
      if (TAG_LINE.test(row.text)) {
        target.dispatch({ changes: { from: row.to, insert: ` #${clean}` } });
        return;
      }
    }
    target.dispatch({ changes: { from: 0, insert: `#${clean}\n\n` } });
  }
  // Tags written in the prose get a chip under the title too; a line of tags is its own row of chips.
  const looseTags = useMemo(() => {
    const lined = new Set(
      text
        .split("\n")
        .flatMap((row) => (TAG_LINE.test(row) ? [...row.matchAll(NOTE_TAG)].map((m) => m[1]) : [])),
    );
    return outline.tags.filter((tag) => !lined.has(tag));
  }, [text, outline.tags]);

  async function remove() {
    if (!base) return;
    const ack = await request({ type: "note_delete", noteId: base.id });
    if (!ack.ok) {
      setNotice(ack.error ?? t("Could not delete the note."));
      return;
    }
    pending.current = undefined;
    dropDraft(localStorage, scope, base.id);
    selectNote(undefined);
    onDeleted();
    await reloadNotes(request);
  }

  function download() {
    const name = (title.trim() || "note").replace(/[\\/:*?"<>|]+/g, "-");
    const url = URL.createObjectURL(
      new Blob([`# ${title}\n\n${text}`], { type: "text/markdown;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}.md`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function addToMemory(kind: MemoryKind) {
    const target = editor.current;
    if (!target || !base) return;
    const { main } = target.state.selection;
    const body = cardText(target.state.sliceDoc(main.from, main.to));
    setAsking(false);
    if (!body) return;
    const draft = {
      id: crypto.randomUUID(),
      revision: 0,
      title: cardTitle(body),
      text: body,
      source: `note:${base.id}`,
      kind,
    };
    const ack = await request({ type: "memory_save", draft });
    if (!ack.ok) {
      onToast(<span className="inline-error">{ack.error ?? t("Change refused.")}</span>);
      return;
    }
    target.dispatch({ selection: { anchor: main.to } });
    const now = new Date().toISOString();
    onToast(
      <>
        <CardsIcon />
        {t("Added to memory")}
        <KindChip kind={kind} />
        <button
          type="button"
          onClick={() => {
            onToast(undefined);
            onShowCard({ ...draft, revision: 1, createdAt: now, updatedAt: now });
          }}
        >
          {t("Show")}
        </button>
      </>,
    );
  }

  async function addImage(file: File) {
    const target = editor.current;
    if (!target) return;
    const room = NOTE_TEXT_CHARS - target.state.doc.length - 200;
    const url = await shrinkImage(file, room);
    if (!url) {
      setNotice(t("This image is too big for a note."));
      return;
    }
    insertBlock(target, `![${file.name.replace(/\.[^.]+$/, "").replace(/[[\]]/g, "")}](${url})`);
  }

  const format = (kind: NoteFormat) => {
    if (editor.current) formatNote(editor.current, kind);
  };

  const pinned = summary?.pinned ?? false;
  const status =
    state === "saving" || state === "unsaved" || dirty
      ? t("Writing")
      : state === "conflict"
        ? t("Saved elsewhere too")
        : state === "error"
          ? t("Not saved")
          : t("Saved");

  const wikiLinks = useMemo(
    () => [...new Set([...text.matchAll(/\[\[([^[\]\n]+)\]\]/g)].map((m) => m[1] as string))],
    [text],
  );
  const references = useMemo(
    () => [...new Set([...text.matchAll(/\b[A-Z][A-Z0-9]{1,9}-\d+\b|\bPR #\d+\b/g)].map((m) => m[0]))],
    [text],
  );

  return (
    <>
      <section className="notes-card notes-editor" aria-label={t("Note")} data-focus="">
        <header className="notes-head">
          <span className="notes-crumb">
            <NoteIcon />
            <span>{filterLabel(view)}</span>
            <span className="notes-crumb-sep">›</span>
            <b>{title || t("Untitled")}</b>
          </span>
          <span className="notes-head-end">
            <span
              className="notes-saved"
              data-state={dirty && state === "saved" ? "unsaved" : state}
              role="status"
            >
              <i />
              <span>{status}</span>
            </span>
            <IconButton
              label={pinned ? t("Unpin") : t("Pin to the top")}
              pressed={pinned}
              disabled={readOnly}
              className="notes-pin"
              onClick={async () => {
                await request({ type: "note_pin", noteId, pinned: !pinned });
                await reloadNotes(request);
              }}
            >
              <PinIcon />
            </IconButton>
            <IconButton
              label={t("More")}
              onClick={(event) =>
                menu.below(event, [
                  { label: t("Export as Markdown"), run: download },
                  ...(readOnly
                    ? []
                    : [null, { label: t("Delete note"), danger: true, run: () => setConfirmDelete(true) }]),
                ])
              }
            >
              <MoreIcon />
            </IconButton>
          </span>
        </header>
        {confirmDelete && (
          <div className="notes-banner" role="alert">
            <span>{t("Delete this note?")}</span>
            <button type="button" className="button button-small button-danger" onClick={() => void remove()}>
              {t("Delete")}
            </button>
            <button
              type="button"
              className="button button-small button-secondary"
              onClick={() => setConfirmDelete(false)}
            >
              {t("Keep")}
            </button>
          </div>
        )}
        {conflict && (
          <div className="notes-banner" role="alert">
            <span>
              <strong>{t("This note was saved in another window.")}</strong>{" "}
              {t("Your text is still here; choose which to keep.")}
            </span>
            <button
              type="button"
              className="button button-small button-primary"
              onClick={() => {
                // Mine wins: save it on top of the newer revision.
                setBase(conflict);
                setConflict(undefined);
                setState("unsaved");
              }}
            >
              {t("Keep mine")}
            </button>
            <button
              type="button"
              className="button button-small button-secondary"
              onClick={() => {
                setBase(conflict);
                setTitle(conflict.title);
                setText(conflict.text);
                if (editor.current) replaceText(editor.current, conflict.text);
                setConflict(undefined);
                setState("saved");
                dropDraft(localStorage, scope, conflict.id);
              }}
            >
              {t("Use the saved one")}
            </button>
          </div>
        )}
        {notice && !conflict && <p className="notes-notice">{notice}</p>}
        <div className="notes-doc-scroll">
          {base && (
            <article className="notes-doc">
              <textarea
                ref={titleRef}
                className="notes-title"
                rows={1}
                aria-label={t("Title")}
                placeholder={t("Title")}
                maxLength={200}
                readOnly={readOnly}
                value={title}
                onChange={(event) => {
                  const next = event.target.value.replace(/\n/g, " ");
                  setTitle(next);
                  remember({ title: next });
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || (event.key === "ArrowDown" && !event.shiftKey)) {
                    event.preventDefault();
                    editor.current?.focus();
                  }
                }}
              />
              <div className="notes-tagrow" data-empty={looseTags.length === 0 || undefined}>
                {looseTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="notes-tag notes-tag-big"
                    style={{ "--tc": tagColour(tag) } as React.CSSProperties}
                    onClick={() => go({ page: "notebook", filter: `tag:${tag}` })}
                  >
                    #{tag}
                  </button>
                ))}
                {!readOnly &&
                  (addingTag ? (
                    <input
                      className="notes-tag-input"
                      // biome-ignore lint/a11y/noAutofocus: the input appears because the user asked to add a tag.
                      autoFocus
                      aria-label={t("New tag")}
                      placeholder={t("tag")}
                      maxLength={40}
                      onBlur={() => setAddingTag(false)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          addTag(event.currentTarget.value);
                          setAddingTag(false);
                        }
                        if (event.key === "Escape") setAddingTag(false);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="notes-tag notes-tag-add"
                      onClick={() => setAddingTag(true)}
                    >
                      {t("+ tag")}
                    </button>
                  ))}
              </div>
              <div ref={host} className="notes-cm" />
            </article>
          )}
        </div>
        <footer className="notes-foot">
          <span>
            <LockIcon />
            {t("Only you")}
          </span>
          <span className="notes-foot-gap" />
          {outline.tasks && <Tasks tasks={outline.tasks} />}
          <span>{plural(words, "{count} word", "{count} words")}</span>
          <span>{t("{count} min read", { count: Math.max(1, Math.round(words / 200)) })}</span>
        </footer>
        {phoneBar && !readOnly && (
          <div className="notes-phone-format">
            <FormatButtons format={format} />
          </div>
        )}
        {!readOnly && (
          <div className="notes-phone-tools">
            <IconButton label={t("Formatting")} pressed={phoneBar} onClick={() => setPhoneBar(!phoneBar)}>
              <FormatIcon />
            </IconButton>
            <IconButton label={t("To-do")} onClick={() => format("task")}>
              <CheckIcon />
            </IconButton>
            <IconButton
              label={t("Table")}
              onClick={() => editor.current && insertBlock(editor.current, "| | |\n|---|---|\n| | |")}
            >
              <TableIcon />
            </IconButton>
            <IconButton label={t("Photo")} onClick={() => imageInput.current?.click()}>
              <CameraIcon />
            </IconButton>
            <IconButton label={t("New note")} onClick={() => void createNote(request, t("Untitled"))}>
              <PenIcon />
            </IconButton>
            <input
              ref={imageInput}
              type="file"
              accept="image/*"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void addImage(file);
              }}
            />
          </div>
        )}
      </section>
      {selection &&
        !readOnly &&
        createPortal(
          <div
            className="notes-fbar"
            role="toolbar"
            aria-label={t("Formatting")}
            style={{
              left: Math.max(
                8,
                Math.min(
                  window.innerWidth - (asking ? 380 : 420),
                  (selection.left + selection.right) / 2 - 190,
                ),
              ),
              top: Math.max(52, selection.top - 44),
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            {asking ? (
              <>
                <span className="notes-fbar-ask">{t("Keep as")}</span>
                {ADD_KINDS.map((kind) => (
                  <button key={kind} type="button" onClick={() => void addToMemory(kind)}>
                    <KindChip kind={kind} />
                  </button>
                ))}
                <button type="button" className="notes-fbar-cancel" onClick={() => setAsking(false)}>
                  {t("Cancel")}
                </button>
              </>
            ) : (
              <>
                <FormatButtons format={format} />
                <span className="notes-fbar-sep" />
                <button
                  type="button"
                  className="notes-fbar-memory"
                  title={t("Add the selection to memory as a card")}
                  onClick={() => setAsking(true)}
                >
                  <CardsIcon />
                  {t("Add to memory")}
                </button>
              </>
            )}
          </div>,
          document.body,
        )}
      {infoOpen && base && (
        <aside className="notes-card notes-info" aria-label={t("Info")}>
          <header className="notes-head">
            <b className="notes-head-title">
              <InfoIcon />
              {t("Info")}
            </b>
          </header>
          <div className="notes-info-body">
            <dl className="notes-facts">
              <dt>{t("Words")}</dt>
              <dd>{words}</dd>
              <dt>{t("Created")}</dt>
              <dd>{when(base.createdAt, true)}</dd>
              <dt>{t("Changed")}</dt>
              <dd>{when(base.updatedAt, true)}</dd>
            </dl>
            {(wikiLinks.length > 0 || references.length > 0) && <h4>{t("Links")}</h4>}
            {wikiLinks.map((link) => (
              <button key={link} type="button" className="notes-link" onClick={() => onWiki(link)}>
                <NoteIcon />
                <span>{link}</span>
                <span className="notes-link-meta">{t("note")}</span>
              </button>
            ))}
            {references.map((reference) => (
              <span key={reference} className="notes-link">
                {reference.startsWith("PR") ? <BranchIcon /> : <JiraIcon />}
                <span>{reference}</span>
              </span>
            ))}
            <RelatedCards tags={outline.tags} title={title} onOpen={onShowCard} />
          </div>
        </aside>
      )}
    </>
  );
}

function FormatButtons({ format }: { format: (kind: NoteFormat) => void }) {
  const button = (kind: NoteFormat, label: string, body: ReactNode) => (
    <button key={kind} type="button" title={label} aria-label={label} onClick={() => format(kind)}>
      {body}
    </button>
  );
  return (
    <>
      {button("bold", t("Bold"), <b>B</b>)}
      {button("italic", t("Italic"), <i>I</i>)}
      {button("underline", t("Underline"), <u>U</u>)}
      {button("strike", t("Strikethrough"), <s>S</s>)}
      {button("code", t("Code"), <CodeIcon />)}
      {button("link", t("Link"), <LinkIcon />)}
      <span className="notes-fbar-sep" />
      {button("heading", t("Heading"), "H")}
      {button("list", t("List"), <ListIcon />)}
      {button("task", t("To-do"), <CheckIcon />)}
    </>
  );
}

/** The cards that share the note's tags or title words, from the service's memory search. */
function RelatedCards({
  tags,
  title,
  onOpen,
}: {
  tags: readonly string[];
  title: string;
  onOpen: (entry: MemoryEntry) => void;
}) {
  const { request, workspace } = useStore();
  const [cards, setCards] = useState<MemoryEntry[]>([]);
  const query = [...tags, ...(title.match(/[\p{L}\p{N}-]{4,}/gu) ?? [])].slice(0, 8).join(" ");
  const stamp = workspace?.memories.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` reads the cards again when they change.
  useEffect(() => {
    if (!query) {
      setCards([]);
      return;
    }
    let live = true;
    void request({ type: "memory_list", query }).then(
      (ack) => live && setCards((ack.memories ?? []).slice(0, 3)),
    );
    return () => {
      live = false;
    };
  }, [request, query, stamp]);
  return (
    <>
      <h4>{t("Related in memory")}</h4>
      {cards.length === 0 && <p className="notes-link-meta">{t("None")}</p>}
      {cards.map((entry) => (
        <button
          key={entry.id}
          type="button"
          className="notes-link notes-link-card"
          onClick={() => onOpen(entry)}
        >
          <KindChip kind={entry.kind} />
          <span>{entry.title}</span>
        </button>
      ))}
    </>
  );
}

/** An image as a `data:` URL small enough for the note: shrunk to fit, JPEG unless it is a PNG drawing. */
async function shrinkImage(file: File, room: number): Promise<string | undefined> {
  const bitmap = await createImageBitmap(file).catch(() => undefined);
  if (!bitmap) return undefined;
  for (const [side, quality] of [
    [1280, 0.82],
    [960, 0.75],
    [720, 0.7],
    [520, 0.65],
  ] as const) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= room) return url;
  }
  return undefined;
}

/* ------------------------------------------------------------------------------------------------------
 * Memory: the cards bots read.
 * ---------------------------------------------------------------------------------------------------- */

/** The filters that are a card kind (`memory_list`'s `kind`). */
const KIND_FILTERS: Record<string, MemoryKind> = {
  decision: "decision",
  lesson: "lesson",
  preference: "preference",
  project: "project",
};

function KindChip({ kind, big }: { kind?: string; big?: boolean }) {
  return (
    <span className="notes-kind" data-kind={kind ?? "fact"} data-big={big || undefined}>
      {kindLabel(kind)}
    </span>
  );
}

/** Where a card came from, as its list row and its page say it. */
function Source({ entry, workspace }: { entry: MemoryEntry; workspace: WorkspaceState }) {
  const source = entry.source;
  if (memoryOrigin(source) === "claude-code") {
    const folder = entry.tags?.find((tag) => tag !== "claude-code");
    return (
      <>
        <TerminalIcon />
        <span>{folder ? `Claude Code · ${folder}` : "Claude Code"}</span>
      </>
    );
  }
  if (source.startsWith("chat:")) {
    const chatId = source.slice(5);
    const chat = workspace.chats.find((c) => c.id === chatId);
    const bot = workspace.bots.find((b) => b.chatId === chatId);
    return (
      <>
        {chat ? <Face {...chatFace(chat, workspace)} size="xs" /> : <TerminalIcon />}
        <span>{t("Vidar chat · {name}", { name: bot?.name ?? chat?.title ?? t("a chat") })}</span>
      </>
    );
  }
  if (source.startsWith("run:") || source === "agent")
    return (
      <>
        <Face mood="awake" seed={source} size="xs" />
        <span>{source === "agent" ? t("Vidar chat") : t("Vidar run")}</span>
      </>
    );
  if (source.startsWith("note:")) {
    return (
      <>
        <NoteIcon />
        <span>{t("from a note")}</span>
      </>
    );
  }
  return (
    <>
      <PenIcon />
      <span>{t("by hand")}</span>
    </>
  );
}

/** The faces of who recalled a card, latest first, each with its count and last time on hover; past `max` a "+N". */
function RecallFaces({ recallers, max }: { recallers: readonly Recaller[]; max: number }) {
  if (recallers.length === 0) return null;
  return (
    <span className="notes-recallers">
      {recallers.slice(0, max).map((recaller) => (
        <span key={recaller.by} className="notes-recaller" title={recallTip(recaller, when(recaller.lastAt))}>
          <Face hue={recaller.hue} mood="awake" seed={recaller.by} size="xs" />
        </span>
      ))}
      {recallers.length > max && <span className="notes-recallers-more">+{recallers.length - max}</span>}
    </span>
  );
}

function MemoryPanes({
  view,
  workspace,
  card,
  onCard,
  route,
  onRoute,
  infoOpen,
  onToast,
}: {
  view: NotesView;
  workspace: WorkspaceState;
  card?: MemoryEntry;
  onCard: (entry: MemoryEntry | undefined) => void;
  route?: MemoryRoute | null;
  onRoute: (route: MemoryRoute | null) => void;
  infoOpen: boolean;
  onToast: (body: ReactNode | undefined) => void;
}) {
  const { request } = useStore();
  const { go } = useNav();
  const writable = workspace.team.me.role !== "viewer";
  const [entries, setEntries] = useState<MemoryEntry[]>();
  const [recalls, setRecalls] = useState<readonly MemoryRecall[]>([]);
  const [error, setError] = useState("");
  const [byUse, setByUse] = useState(false);
  // Read the list again whenever a card changes anywhere: the agent, the distillation, an undo, a forget, or
  // a bot reading one whole (a use), so the faces of who recalled it follow.
  let latest = "";
  let uses = 0;
  for (const card of workspace.memories) {
    if (card.updatedAt > latest) latest = card.updatedAt;
    uses += card.uses ?? 0;
  }
  const stamp = `${workspace.memories.length}:${latest}:${uses}`;
  const filter = view.filter;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` is the refresh trigger.
  useEffect(() => {
    let live = true;
    void request({
      type: "memory_list",
      query: "",
      ...(filter === "claude-code" ? { origin: "claude-code" as const } : {}),
      ...(filter && KIND_FILTERS[filter] ? { kind: KIND_FILTERS[filter] } : {}),
    }).then((ack) => {
      if (!live) return;
      if (!ack.ok) {
        setError(ack.error ?? t("Could not load memory."));
        return;
      }
      setError("");
      setEntries(ack.memories ?? []);
      setRecalls(ack.memoryRecalls ?? []);
      onRoute(ack.memoryRoute ?? null);
    });
    return () => {
      live = false;
    };
  }, [request, filter, stamp]);

  const shown = useMemo(
    () => (byUse ? [...(entries ?? [])].sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0)) : (entries ?? [])),
    [entries, byUse],
  );
  // The open card follows the list: fresh after an edit, the next one after a forget, the first at the start.
  useEffect(() => {
    if (!entries) return;
    const fresh = card && entries.find((entry) => entry.id === card.id);
    if (fresh && fresh !== card) onCard(fresh);
    else if (!card || (!fresh && workspace.memories.every((m) => m.id !== card.id))) onCard(shown[0]);
  }, [entries, card, shown, workspace.memories, onCard]);

  const total = cardsIn(workspace.memories, filter).length;
  const recallers = useMemo(
    () => recallersByCard(recalls, workspace.bots, workspace.devices.list),
    [recalls, workspace.bots, workspace.devices.list],
  );

  async function forget(entry: MemoryEntry) {
    const ack = await request({ type: "memory_forget", memoryId: entry.id, revision: entry.revision });
    if (!ack.ok) {
      onToast(<span className="inline-error">{ack.error ?? t("Change refused.")}</span>);
      return;
    }
    const index = shown.findIndex((item) => item.id === entry.id);
    onCard(shown[index + 1] ?? shown[index - 1]);
    onToast(<ForgotToast entry={entry} onDone={() => onToast(undefined)} />);
  }

  return (
    <>
      <section className="notes-card notes-list" aria-label={filterLabel(view)}>
        <header className="notes-head">
          <b className="notes-head-title">{filterLabel(view)}</b>
          <span className="notes-head-count">{plural(total, "{count} card", "{count} cards")}</span>
          <span className="notes-head-end">
            <Segment page="memory" />
            <IconButton
              label={byUse ? t("Sort: most recalled") : t("Sort: newest first")}
              pressed={byUse}
              onClick={() => setByUse(!byUse)}
            >
              <SortIcon />
            </IconButton>
            <IconButton label={t("Memory graph")} onClick={() => go({ page: "memory", filter: "graph" })}>
              <GraphIcon />
            </IconButton>
            <IconButton label={t("Team pool")} onClick={() => go({ page: "memory", filter: "pool" })}>
              <TeamIcon />
            </IconButton>
          </span>
        </header>
        <div className="notes-items">
          {error && <p className="inline-error">{error}</p>}
          {entries && shown.length === 0 && <p className="notes-empty">{t("No cards here.")}</p>}
          {shown.map((entry) => (
            // biome-ignore lint/a11y/useSemanticElements: a row holds its own buttons, so it cannot be one.
            <div
              key={entry.id}
              role="button"
              tabIndex={0}
              className="notes-item notes-card-item"
              aria-current={entry.id === card?.id ? "true" : undefined}
              onClick={() => onCard(entry)}
              onKeyDown={(event) => {
                if (event.key === "Enter") onCard(entry);
              }}
            >
              <span className="notes-item-top">
                <KindChip kind={entry.kind} />
                {entry.pinned && (
                  <span className="notes-item-pin" title={t("In every chat")}>
                    <PinIcon />
                  </span>
                )}
                <span className="notes-item-date">{when(entry.updatedAt)}</span>
              </span>
              <span className="notes-item-text">{entry.title}</span>
              <span className="notes-item-source">
                <Source entry={entry} workspace={workspace} />
                {entry.projectId && (
                  <span className="notes-item-project">
                    {workspace.projects.find((p) => p.id === entry.projectId)?.name ?? ""}
                  </span>
                )}
                <RecallFaces recallers={recallers.get(entry.id) ?? []} max={4} />
              </span>
              {writable && (
                <span className="notes-item-hover">
                  <IconButton
                    label={t("Forget")}
                    onClick={(event) => {
                      event.stopPropagation();
                      void forget(entry);
                    }}
                  >
                    <TrashIcon />
                  </IconButton>
                </span>
              )}
            </div>
          ))}
          {entries?.length === 30 && (
            <p className="notes-empty">{t("Showing the 30 newest. Search to find the others.")}</p>
          )}
        </div>
      </section>
      {card ? (
        <CardPage
          key={card.id}
          entry={card}
          recallers={recallers.get(card.id) ?? []}
          workspace={workspace}
          writable={writable}
          filterName={filterLabel(view)}
          onForget={() => void forget(card)}
          onToast={onToast}
          onCreated={onCard}
        />
      ) : (
        <section className="notes-card notes-editor notes-blank" aria-label={t("Memory card")}>
          <Face mood="asleep" seed="memory" size="medium" />
          <p>{t("No cards yet")}</p>
        </section>
      )}
      {infoOpen && (
        <aside className="notes-card notes-info" aria-label={t("Info")}>
          <header className="notes-head">
            <b className="notes-head-title">
              <InfoIcon />
              {t("Info")}
            </b>
          </header>
          <div className="notes-info-body">
            {card && (
              <>
                <dl className="notes-facts">
                  <dt>{t("Kind")}</dt>
                  <dd>{kindLabel(card.kind)}</dd>
                  <dt>{t("Added")}</dt>
                  <dd>{when(card.createdAt ?? card.updatedAt, true)}</dd>
                  <dt>{t("Version")}</dt>
                  <dd>{card.revision}</dd>
                </dl>
                <h4>{t("History")}</h4>
                {workspace.memoryChanges
                  .filter((change) => change.memoryId === card.id)
                  .map((change) => (
                    <span key={change.id} className="notes-link">
                      <span className="notes-link-meta">{when(change.at)}</span>
                      <span>{change.text}</span>
                    </span>
                  ))}
              </>
            )}
            <MemoryChanges canChange={writable} />
            <RetroPanel />
            {writable && route !== undefined && <MemorySelection route={route} saved={onRoute} query="" />}
          </div>
        </aside>
      )}
    </>
  );
}

/** "Forgotten", with Undo: the forget's change in the timeline, taken back. */
function ForgotToast({ entry, onDone }: { entry: MemoryEntry; onDone: () => void }) {
  const { request, workspace } = useStore();
  const change = workspace?.memoryChanges.find(
    (item) => item.memoryId === entry.id && item.action === "deleted" && !item.undone,
  );
  return (
    <>
      <Face mood="asleep" seed={entry.id} size="xs" />
      <b>{t("Forgotten")}</b>
      <span className="notes-toast-text">{entry.title}</span>
      {change && (
        <button
          type="button"
          onClick={async () => {
            await request({ type: "memory_undo", changeId: change.id });
            onDone();
          }}
        >
          <UndoIcon />
          {t("Undo")}
        </button>
      )}
    </>
  );
}

function CardPage({
  entry,
  recallers,
  workspace,
  writable,
  filterName,
  onForget,
  onToast,
  onCreated,
}: {
  entry: MemoryEntry;
  /** Who recalled it, latest first. */
  recallers: readonly Recaller[];
  workspace: WorkspaceState;
  writable: boolean;
  filterName: string;
  onForget: () => void;
  onToast: (body: ReactNode | undefined) => void;
  onCreated: (entry: MemoryEntry) => void;
}) {
  const { request } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const [draft, setDraft] = useState<MemoryEntry>();
  const [teach, setTeach] = useState("");
  const [offer, setOffer] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const project = workspace.projects.find((p) => p.id === entry.projectId);
  // The text before the last edit, from the timeline: the change before the newest one of this card.
  const history = workspace.memoryChanges.filter(
    (change) => change.memoryId === entry.id && change.action !== "deleted" && !change.undone,
  );
  const previous = entry.revision > 1 && history.length > 1 ? history[1]?.text : undefined;
  const replaced = workspace.memories.filter((m) => m.supersededBy !== undefined).length;

  async function save(next: MemoryEntry) {
    setBusy(true);
    const { updatedAt: _updated, ...fields } = next;
    const ack = await request({ type: "memory_save", draft: fields });
    setBusy(false);
    if (!ack.ok) {
      setNotice(ack.error ?? t("Change refused."));
      return false;
    }
    setNotice("");
    return true;
  }

  async function openSession() {
    const ack = await request({
      type: "claude_code_session",
      sessionId: entry.source.slice("claude-code:".length),
    });
    if (ack.ok && ack.sessionChatId) open({ page: "chat", chatId: ack.sessionChatId }, "right");
    else setNotice(ack.error ?? t("This Claude Code session is no longer kept."));
  }

  async function sendTeach() {
    const body = teach.trim();
    if (!body) return;
    const now = new Date().toISOString();
    const fresh: MemoryDraft = {
      id: crypto.randomUUID(),
      revision: 0,
      title: cardTitle(body),
      text: body,
      source: "manual",
      kind: entry.kind ?? "fact",
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
    };
    const ack = await request({ type: "memory_save", draft: fresh });
    if (!ack.ok) {
      setNotice(ack.error ?? t("Change refused."));
      return;
    }
    setTeach("");
    onCreated({ ...fresh, revision: 1, createdAt: now, updatedAt: now });
    onToast(
      <>
        <CardsIcon />
        {t("Memory saved.")}
      </>,
    );
  }

  const sourceButton = (() => {
    if (entry.source.startsWith("claude-code:"))
      return { label: t("Open the session"), run: () => void openSession() };
    if (entry.source.startsWith("chat:")) {
      const chatId = entry.source.slice(5);
      const chat = workspace.chats.find((c) => c.id === chatId);
      return { label: chat?.title ?? t("Open the chat"), run: () => open({ page: "chat", chatId }, "right") };
    }
    if (entry.source.startsWith("run:"))
      return {
        label: t("Open the run"),
        run: () => open({ page: "run", runId: entry.source.slice(4) }, "right"),
      };
    if (entry.source.startsWith("note:"))
      return {
        label: t("Open the note"),
        run: () => {
          selectNote(entry.source.slice(5));
          open({ page: "notebook" });
        },
      };
    return undefined;
  })();

  return (
    <section className="notes-card notes-editor notes-memory" aria-label={t("Memory card")} data-focus="">
      <header className="notes-head">
        <span className="notes-crumb">
          <CardsIcon />
          <span>{t("Memory")}</span>
          <span className="notes-crumb-sep">›</span>
          <b>{filterName}</b>
        </span>
        <span className="notes-head-end">
          {draft ? (
            <>
              <button
                type="button"
                className="button button-small button-secondary"
                onClick={() => setDraft(undefined)}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button button-small button-primary"
                disabled={busy || !draft.title.trim() || !draft.text.trim()}
                onClick={async () => {
                  if (await save(draft)) {
                    setDraft(undefined);
                    onToast(
                      <>
                        <CheckIcon />
                        {t("Card updated · version {n}", { n: entry.revision + 1 })}
                      </>,
                    );
                  }
                }}
              >
                {t("Save")}
              </button>
            </>
          ) : (
            writable && (
              <>
                <IconButton
                  label={entry.pinned ? t("Unpin") : t("Pin: remembered in every chat")}
                  pressed={entry.pinned ?? false}
                  className="notes-pin"
                  disabled={busy}
                  onClick={() => void save({ ...entry, pinned: !entry.pinned })}
                >
                  <PinIcon />
                </IconButton>
                <button
                  type="button"
                  className="button button-small button-secondary"
                  onClick={() => setDraft(entry)}
                >
                  <EditIcon />
                  {t("Edit")}
                </button>
                <button type="button" className="button button-small notes-forget" onClick={onForget}>
                  <TrashIcon />
                  {t("Forget")}
                </button>
                <IconButton
                  label={t("More")}
                  onClick={(event) =>
                    menu.below(event, [
                      { label: t("Offer to team…"), run: () => setOffer(entry.projectId ?? "") },
                    ])
                  }
                >
                  <MoreIcon />
                </IconButton>
              </>
            )
          )}
        </span>
      </header>
      <div className="notes-doc-scroll">
        <article className="notes-card-page">
          <div className="notes-card-top">
            <KindChip kind={draft?.kind ?? entry.kind} big />
            {entry.pinned && (
              <span className="notes-card-pinned">
                <PinIcon />
                {t("in every chat")}
              </span>
            )}
            <span className="notes-card-date">
              {when(entry.updatedAt)}
              {entry.revision > 1 ? ` · ${t("version {n}", { n: entry.revision })}` : ""}
            </span>
          </div>
          {draft ? (
            <div className="notes-card-edit">
              <input
                className="notes-card-title"
                aria-label={t("Title")}
                maxLength={120}
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
              <textarea
                aria-label={t("Fact")}
                maxLength={4000}
                rows={4}
                value={draft.text}
                onChange={(event) => setDraft({ ...draft, text: event.target.value })}
              />
              <div className="notes-card-fields">
                <label>
                  {t("Kind")}
                  <select
                    value={draft.kind ?? "fact"}
                    onChange={(event) => setDraft({ ...draft, kind: event.target.value as MemoryKind })}
                  >
                    {["fact", "decision", "lesson", "preference", "project", "task"].map((kind) => (
                      <option key={kind} value={kind}>
                        {kindLabel(kind)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("Project")}
                  <select
                    value={draft.projectId ?? ""}
                    onChange={(event) => {
                      const { projectId: _old, ...rest } = draft;
                      setDraft(event.target.value ? { ...rest, projectId: event.target.value } : rest);
                    }}
                  >
                    <option value="">{t("Personal")}</option>
                    {workspace.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("Expires on (UTC, optional)")}
                  <input
                    type="date"
                    value={draft.expiresAt?.slice(0, 10) ?? ""}
                    onChange={(event) => {
                      const { expiresAt: _old, ...rest } = draft;
                      setDraft(
                        event.target.value
                          ? { ...rest, expiresAt: `${event.target.value}T23:59:59.999Z` }
                          : rest,
                      );
                    }}
                  />
                </label>
              </div>
            </div>
          ) : (
            <>
              <h2 className="notes-card-title">{entry.title}</h2>
              {entry.text.trim() !== entry.title.trim() && <p className="notes-card-why">{entry.text}</p>}
              {previous && previous !== entry.text && (
                <p className="notes-card-previous">
                  <span>{t("before")}</span>
                  <s>{previous}</s>
                </p>
              )}
            </>
          )}
          {notice && <p className="inline-error">{notice}</p>}
          <div className="notes-card-rows">
            <div className="notes-card-row">
              <span className="notes-card-key">{t("Source")}</span>
              <span className="notes-card-value">
                <Source entry={entry} workspace={workspace} />
                {sourceButton && (
                  <button type="button" className="notes-card-go" onClick={sourceButton.run}>
                    {sourceButton.label} ›
                  </button>
                )}
              </span>
            </div>
            {project && (
              <div className="notes-card-row">
                <span className="notes-card-key">{t("Project")}</span>
                <span className="notes-card-value">
                  <ChipIcon />
                  {project.name}
                </span>
              </div>
            )}
            <div className="notes-card-row">
              <span className="notes-card-key">{t("Recalled by")}</span>
              <span className="notes-card-value">
                <RecallFaces recallers={recallers} max={8} />
                <span className="notes-card-meta">
                  {recallers.length > 0
                    ? plural(
                        recallers.reduce((sum, recaller) => sum + recaller.count, 0),
                        "{count} time",
                        "{count} times",
                      )
                    : (entry.uses ?? 0) > 0
                      ? plural(entry.uses ?? 0, "{count} time", "{count} times")
                      : t("nobody yet")}
                </span>
              </span>
            </div>
            {entry.expiresAt && (
              <div className="notes-card-row">
                <span className="notes-card-key">{t("Expires")}</span>
                <span className="notes-card-value">{when(entry.expiresAt)}</span>
              </div>
            )}
          </div>
          {recallers.length > 0 && (
            <>
              <h5 className="notes-card-uses-head">{t("Last used")}</h5>
              {recallers.slice(0, 3).map((recaller) => (
                <div
                  key={recaller.by}
                  className="notes-card-use"
                  title={recallTip(recaller, when(recaller.lastAt))}
                >
                  <Face hue={recaller.hue} mood="awake" seed={recaller.by} size="xs" />
                  <span className="notes-card-use-name">{recaller.name}</span>
                  <span>{plural(recaller.count, "{count} time", "{count} times")}</span>
                  <span className="notes-card-use-time">{when(recaller.lastAt, true)}</span>
                </div>
              ))}
            </>
          )}
          {offer !== undefined && (
            <fieldset className="notes-offer">
              <legend>{t("Offer to team")}</legend>
              <p>
                {t(
                  "Revision {n} is copied as it is now and sent to the owner for review. Later edits here do not change it.",
                  { n: entry.revision },
                )}
              </p>
              <label>
                {t("Readable by")}{" "}
                <select value={offer} onChange={(event) => setOffer(event.target.value)}>
                  <option value="">{t("The whole team")}</option>
                  {workspace.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {t("{name} room members", { name: p.name })}
                    </option>
                  ))}
                </select>
              </label>
              <div className="notes-offer-actions">
                <button
                  type="button"
                  className="button button-small button-primary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    const ack = await request({
                      type: "pool_propose",
                      memoryId: entry.id,
                      revision: entry.revision,
                      ...(offer ? { projectId: offer } : {}),
                    });
                    setBusy(false);
                    setOffer(undefined);
                    setNotice(
                      ack.ok
                        ? t("Sent to the owner for review. Nobody else reads it before approval.")
                        : (ack.error ?? t("Refused.")),
                    );
                  }}
                >
                  {t("Send for review")}
                </button>
                <button
                  type="button"
                  className="button button-small button-secondary"
                  onClick={() => setOffer(undefined)}
                >
                  {t("Cancel")}
                </button>
              </div>
            </fieldset>
          )}
        </article>
        {writable && (
          <form
            className="notes-teach"
            onSubmit={(event) => {
              event.preventDefault();
              void sendTeach();
            }}
          >
            <input
              value={teach}
              maxLength={4000}
              placeholder={t("Correct it, or teach something new")}
              aria-label={t("Correct it, or teach something new")}
              onChange={(event) => setTeach(event.target.value)}
            />
            <button
              type="submit"
              className="notes-teach-send"
              aria-label={t("Save memory")}
              disabled={!teach.trim()}
            >
              <SendGlyph />
            </button>
          </form>
        )}
      </div>
      <footer className="notes-foot">
        <span>
          <CardsIcon />
          {cardCount(workspace.memories.filter((m) => m.supersededBy === undefined))}
        </span>
        <span className="notes-foot-gap" />
        {replaced > 0 && <span>{plural(replaced, "{count} old version", "{count} old versions")}</span>}
      </footer>
    </section>
  );
}

const SendGlyph = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    aria-hidden="true"
  >
    <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
