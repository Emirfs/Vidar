/**
 * The notebook: one user's private Markdown notes, as a notes app. The list on the left (pinned first,
 * then the most recent, with a search over titles and whole texts that shows where each matched), the open
 * note on the right with its title, an editor, a live preview or both, and saves on their own a moment
 * after typing stops. Saves are revision-checked: when another window saved first, nothing is overwritten
 * and both texts are offered. Unsaved text waits in local storage (`noteDrafts.ts`), so a reload or a
 * closed window brings it back. Notes never reach agents, broadcasts or the team.
 */
import type { Note, NoteHit, NoteSummary } from "@vidar/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { locale, t } from "./i18n.tsx";
import { NotebookIcon, PlusIcon, SearchIcon, TrashIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { MarkdownText } from "./markdown.tsx";
import { dropDraft, type NoteDraft, readDraft, writeDraft } from "./noteDrafts.ts";
import { SERVICE_URL } from "./pwa.ts";
import { useStore } from "./store.tsx";

/** How long typing must pause before the note saves itself. */
const AUTOSAVE_MS = 800;
/** How long typing in the search must pause before the service is asked. */
const SEARCH_MS = 200;
const MODE_KEY = "vidar.notes.mode";
const LAST_KEY = "vidar.notes.last";

type Mode = "edit" | "split" | "preview";
type SaveState = "saved" | "unsaved" | "saving" | "conflict" | "error";

function storedMode(): Mode {
  try {
    const value = localStorage.getItem(MODE_KEY);
    return value === "edit" || value === "preview" || value === "split" ? value : "split";
  } catch {
    return "split";
  }
}

function when(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(locale(), { month: "short", day: "numeric" });
}

function words(text: string): number {
  return text.trim() === "" ? 0 : text.trim().split(/\s+/).length;
}

export function NotebookPage() {
  const { workspace } = useStore();
  if (!workspace) return <p role="status">{t("Waiting for the service…")}</p>;
  const { userId, role } = workspace.team.me;
  const scope = JSON.stringify(["vidar.notes", new URL(SERVICE_URL).origin, userId]);
  return <Notes key={scope} scope={scope} readOnly={role === "viewer"} />;
}

function Notes({ scope, readOnly }: { scope: string; readOnly: boolean }) {
  const { request } = useStore();
  const [list, setList] = useState<NoteSummary[]>();
  const [listError, setListError] = useState<string>();
  const [query, setQuery] = useState("");
  /** The service's matches for `query`, by note; undefined while nothing is searched. */
  const [hits, setHits] = useState<Map<string, NoteHit>>();
  const [selected, setSelected] = useState<string | undefined>(() => {
    try {
      return localStorage.getItem(`${LAST_KEY}:${scope}`) ?? undefined;
    } catch {
      return undefined;
    }
  });
  /** The note as the service last had it. */
  const [base, setBase] = useState<Note>();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [state, setState] = useState<SaveState>("saved");
  const [conflict, setConflict] = useState<Note>();
  const [notice, setNotice] = useState("");
  const [mode, setModeState] = useState<Mode>(storedMode);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** Narrow panes show the list or the note, not both. */
  const [narrowView, setNarrowView] = useState<"list" | "note">("list");
  const titleRef = useRef<HTMLInputElement>(null);

  const setMode = (next: Mode) => {
    setModeState(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      /* The choice lasts for this window. */
    }
  };

  const loadList = useCallback(async () => {
    const ack = await request({ type: "note_list" });
    if (ack.ok) {
      setList(ack.notes ?? []);
      setListError(undefined);
    } else setListError(ack.error ?? t("Could not load your notes."));
  }, [request]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  // Searches the whole text of every note on the service; again when the list changes (a save).
  useEffect(() => {
    const needle = query.trim();
    if (!needle || !list) {
      setHits(undefined);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void request({ type: "note_search", query: needle }).then((ack) => {
        if (!live) return;
        if (ack.ok) setHits(new Map((ack.noteHits ?? []).map((hit) => [hit.noteId, hit])));
        else {
          setHits(new Map());
          setListError(ack.error ?? t("The search failed."));
        }
      });
    }, SEARCH_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [request, query, list]);

  // Opens the selected note, with its unsaved draft if there is one.
  useEffect(() => {
    if (!selected) {
      setBase(undefined);
      return;
    }
    let live = true;
    try {
      localStorage.setItem(`${LAST_KEY}:${scope}`, selected);
    } catch {
      /* Remembering the last note is a convenience. */
    }
    void request({ type: "note_read", noteId: selected }).then((ack) => {
      if (!live) return;
      if (!ack.ok || !ack.note) {
        setBase(undefined);
        setSelected(undefined);
        return;
      }
      const note = ack.note;
      setBase(note);
      setConflict(undefined);
      setConfirmDelete(false);
      const draft = readDraft(localStorage, scope, note.id);
      if (draft && !readOnly && (draft.title !== note.title || draft.text !== note.text)) {
        setTitle(draft.title);
        setText(draft.text);
        setNotice(t("Recovered unsaved changes."));
        if (draft.revision !== note.revision) {
          setConflict(note);
          setState("conflict");
          setBase({ ...note, revision: draft.revision });
        } else setState("unsaved");
      } else {
        setTitle(note.title);
        setText(note.text);
        setNotice("");
        setState("saved");
      }
    });
    return () => {
      live = false;
    };
  }, [request, selected, readOnly, scope]);

  const dirty = base !== undefined && (title !== base.title || text !== base.text);

  const save = useCallback(async (): Promise<boolean> => {
    if (!base || readOnly || conflict) return false;
    const sent = { title, text };
    setState("saving");
    const ack = await request({ type: "note_save", noteId: base.id, revision: base.revision, ...sent });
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
    void loadList();
    return true;
  }, [base, readOnly, conflict, title, text, request, loadList, scope]);

  // Saves itself a moment after typing stops.
  useEffect(() => {
    if (!dirty || conflict || readOnly) return;
    setState((current) => (current === "saving" ? current : "unsaved"));
    const timer = window.setTimeout(() => void save(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [dirty, conflict, readOnly, save]);

  function edit(next: Partial<NoteDraft>) {
    if (!base) return;
    if (next.title !== undefined) setTitle(next.title);
    if (next.text !== undefined) setText(next.text);
    if (!writeDraft(localStorage, scope, base.id, { revision: base.revision, title, text, ...next }))
      setNotice(t("This window cannot keep a draft; the note still saves itself."));
  }

  async function open(noteId: string) {
    if (noteId === selected) {
      setNarrowView("note");
      return;
    }
    if (dirty && !conflict) await save();
    setSelected(noteId);
    setNarrowView("note");
  }

  async function create() {
    if (readOnly) return;
    if (dirty && !conflict) await save();
    const ack = await request({ type: "note_save", revision: 0, title: t("Untitled"), text: "" });
    if (!ack.ok || !ack.note) {
      setListError(ack.error ?? t("Could not create a note."));
      return;
    }
    await loadList();
    setSelected(ack.note.id);
    setNarrowView("note");
    setMode(mode === "preview" ? "split" : mode);
    window.setTimeout(() => titleRef.current?.select(), 50);
  }

  async function remove() {
    if (!base) return;
    const ack = await request({ type: "note_delete", noteId: base.id });
    if (!ack.ok) {
      setNotice(ack.error ?? t("Could not delete the note."));
      return;
    }
    dropDraft(localStorage, scope, base.id);
    setSelected(undefined);
    setNarrowView("list");
    await loadList();
  }

  async function pin(note: NoteSummary) {
    await request({ type: "note_pin", noteId: note.id, pinned: !note.pinned });
    await loadList();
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

  // The service orders hits like the list (pinned, then recent), so filtering keeps the list's order.
  const filtered = useMemo(
    () => (hits ? (list ?? []).filter((note) => hits.has(note.id)) : (list ?? [])),
    [list, hits],
  );

  const status =
    state === "saving"
      ? t("Saving…")
      : state === "conflict"
        ? t("Saved elsewhere too")
        : state === "error"
          ? t("Not saved")
          : dirty || state === "unsaved"
            ? t("Editing")
            : base
              ? t("Saved {time}", { time: when(base.updatedAt) })
              : "";

  return (
    <div className="notes" data-view={narrowView}>
      <aside className="notes-list" aria-label={t("Notes")}>
        <div className="notes-list-head">
          <h1>
            <NotebookIcon />
            {t("Notebook")}
          </h1>
          {!readOnly && (
            <IconButton label={t("New note")} onClick={() => void create()}>
              <PlusIcon />
            </IconButton>
          )}
        </div>
        <label className="notes-search">
          <SearchIcon />
          <input
            type="search"
            placeholder={t("Search notes")}
            aria-label={t("Search notes")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {listError && <p className="inline-error">{listError}</p>}
        {!list && !listError && <p className="muted notes-empty">{t("Loading…")}</p>}
        {list && filtered.length === 0 && (
          <p className="muted notes-empty">
            {list.length === 0
              ? t("No notes yet. Only you can read what you write here.")
              : t("No note matches.")}
          </p>
        )}
        <ul>
          {filtered.map((note) => {
            const hit = hits?.get(note.id);
            return (
              <li key={note.id}>
                <button
                  type="button"
                  className="note-item"
                  aria-current={note.id === selected ? "true" : undefined}
                  onClick={() => void open(note.id)}
                >
                  <span className="note-item-title">
                    {note.pinned && (
                      <span className="note-pin" title={t("Pinned")}>
                        <PinGlyph />
                      </span>
                    )}
                    {note.title || t("Untitled")}
                  </span>
                  <span className="note-item-meta">
                    <span className="note-item-date">{when(note.updatedAt)}</span>
                    {!hit?.mark && <span className="note-item-excerpt">{note.excerpt || t("No text")}</span>}
                  </span>
                  {hit?.mark && (
                    <span className="note-item-snippet">
                      {hit.snippet.slice(0, hit.mark[0])}
                      <mark>{hit.snippet.slice(hit.mark[0], hit.mark[1])}</mark>
                      {hit.snippet.slice(hit.mark[1])}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="notes-private muted">{t("Private to you. Never sent to agents or the team.")}</p>
      </aside>

      <section className="note-editor" aria-label={t("Note")}>
        {!base ? (
          <div className="note-blank">
            <NotebookIcon />
            <p>
              {list && list.length > 0
                ? t("Choose a note, or start a new one.")
                : t("Write your first note.")}
            </p>
            {!readOnly && (
              <button type="button" className="button button-primary" onClick={() => void create()}>
                {t("New note")}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="note-toolbar">
              <button type="button" className="link-button note-back" onClick={() => setNarrowView("list")}>
                ‹ {t("Notes")}
              </button>
              <fieldset className="segmented note-modes">
                <legend className="visually-hidden">{t("View")}</legend>
                {(["edit", "split", "preview"] as const).map((choice) => (
                  <label key={choice} className="segment">
                    <input
                      type="radio"
                      className="visually-hidden"
                      name="note-mode"
                      checked={mode === choice}
                      onChange={() => setMode(choice)}
                    />
                    {choice === "edit" ? t("Write") : choice === "split" ? t("Split") : t("Read")}
                  </label>
                ))}
              </fieldset>
              <span className="note-status muted" role="status" data-state={state}>
                {status}
              </span>
              <IconButton
                label={list?.find((n) => n.id === base.id)?.pinned ? t("Unpin") : t("Pin to the top")}
                pressed={list?.find((n) => n.id === base.id)?.pinned ?? false}
                disabled={readOnly}
                onClick={() => {
                  const summary = list?.find((n) => n.id === base.id);
                  if (summary) void pin(summary);
                }}
              >
                <PinGlyph />
              </IconButton>
              <IconButton label={t("Export as Markdown")} onClick={download}>
                <DownloadGlyph />
              </IconButton>
              {!readOnly &&
                (confirmDelete ? (
                  <span className="note-confirm">
                    {t("Delete this note?")}
                    <button type="button" className="link-button link-danger" onClick={() => void remove()}>
                      {t("Delete")}
                    </button>
                    <button type="button" className="link-button" onClick={() => setConfirmDelete(false)}>
                      {t("Keep")}
                    </button>
                  </span>
                ) : (
                  <IconButton label={t("Delete note")} onClick={() => setConfirmDelete(true)}>
                    <TrashIcon />
                  </IconButton>
                ))}
            </div>
            {conflict && (
              <div className="note-conflict" role="alert">
                <p>
                  <strong>{t("This note was saved in another window.")}</strong>{" "}
                  {t("Your text is still here; choose which to keep.")}
                </p>
                <div>
                  <button
                    type="button"
                    className="button button-primary"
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
                    className="button button-secondary"
                    onClick={() => {
                      setBase(conflict);
                      setTitle(conflict.title);
                      setText(conflict.text);
                      setConflict(undefined);
                      setState("saved");
                      dropDraft(localStorage, scope, conflict.id);
                    }}
                  >
                    {t("Use the saved one")}
                  </button>
                </div>
              </div>
            )}
            {notice && !conflict && <p className="note-notice muted">{notice}</p>}
            <div className="note-body" data-mode={mode}>
              {mode !== "preview" && (
                <div className="note-write">
                  <input
                    ref={titleRef}
                    className="note-title"
                    aria-label={t("Title")}
                    placeholder={t("Title")}
                    maxLength={200}
                    readOnly={readOnly}
                    value={title}
                    onChange={(event) => edit({ title: event.target.value })}
                  />
                  <textarea
                    className="note-text"
                    aria-label={t("Note text")}
                    placeholder={t(
                      "Start writing. Markdown works: # headings, - lists, **bold**, ```code```.",
                    )}
                    readOnly={readOnly}
                    maxLength={200_000}
                    value={text}
                    onChange={(event) => edit({ text: event.target.value })}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                        event.preventDefault();
                        void save();
                      }
                    }}
                  />
                </div>
              )}
              {mode !== "edit" && (
                <article className="note-read">
                  {mode === "preview" && <h1 className="note-read-title">{title || t("Untitled")}</h1>}
                  {text.trim() ? (
                    <MarkdownText text={text} />
                  ) : (
                    <p className="muted">{t("Nothing written yet.")}</p>
                  )}
                </article>
              )}
            </div>
            <footer className="note-foot muted">
              {t("{words} words · {chars} characters · created {date}", {
                words: words(text),
                chars: text.length,
                date: when(base.createdAt),
              })}
            </footer>
          </>
        )}
      </section>
    </div>
  );
}

const PinGlyph = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M10 1.75l4.25 4.25-2.5 1-2.25 2.25.25 3L8 14 2 8l1.75-1.75 3 .25L9 4.25z" />
    <path d="M5 11l-3 3" />
  </svg>
);

const DownloadGlyph = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M8 2v8.5M4.5 7L8 10.5 11.5 7M2.5 13.5h11" />
  </svg>
);
