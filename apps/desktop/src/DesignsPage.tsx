/**
 * Designs (ADR 0023, 0027): every CAD part and circuit board the user may open, their own and those shared
 * with the team. The list comes first; "New" opens a menu (a design, a circuit board, or a file brought in),
 * each with its own small form, and a row's ⋯ holds Delete. Search and the kind filter show once the list is
 * long. A new one opens in its pane; a design opens with a click (Shift: beside this pane, Ctrl: a new tab).
 */
import { useState } from "react";
import { AsciiScene } from "./AsciiIntro.tsx";
import { t } from "./i18n.tsx";
import { ChevronIcon, MoreIcon } from "./icons.tsx";
import { useMenu } from "./menu.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo } from "./ui.tsx";

/** Past this many designs the list gets its search and kind filter. */
const SEARCH_FROM = 8;

/** The small form "New" opened: a CAD part, a circuit board, or a file to bring in. */
type Making = "cad" | "board" | "file";

export function DesignsPage() {
  const { workspace, request } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const [making, setMaking] = useState<Making>();
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string>();
  const [kind, setKind] = useState<"all" | "cad" | "board">("all");
  const [deleting, setDeleting] = useState<string>();
  const [importPath, setImportPath] = useState("");
  const [importing, setImporting] = useState(false);
  const owner = workspace?.team.me.role === "owner";
  const me = workspace?.team.me.userId;
  const viewer = workspace?.team.me.role === "viewer";
  const all = workspace?.designs ?? [];
  // A short list needs no search: what is typed or picked only counts while the controls show.
  const searching = all.length > SEARCH_FROM;
  const words = searching ? query.trim().toLowerCase() : "";
  const shownKind = searching ? kind : "all";
  const designs = all.filter(
    (d) =>
      (shownKind === "all" || d.kind === shownKind) &&
      (!words || `${d.name} ${d.description} ${d.ownerName}`.toLowerCase().includes(words)),
  );

  const close = () => {
    setMaking(undefined);
    setName("");
    setImportPath("");
  };

  const create = (made: "cad" | "board") => {
    const title = name.trim() || (made === "board" ? t("Untitled board") : t("Untitled design"));
    setError(undefined);
    void request({ type: "design_create", name: title, kind: made }).then((ack) => {
      if (!ack.ok || !ack.createdId) return setError(ack.error ?? t("The design could not be made."));
      close();
      open({ page: "design", designId: ack.createdId }, "here");
    });
  };

  /**
   * Brings a file on this computer in as a design: SolidCraft's command-line program opens it, or, for a
   * KiCad board asked for as a circuit board, the board pane's own import.
   */
  const bringIn = (asBoard = false) => {
    const path = importPath.trim().replace(/^"|"$/g, "");
    if (!path) return;
    setError(undefined);
    setImporting(true);
    void request(asBoard ? { type: "board_import", path } : { type: "design_import", path }).then((ack) => {
      setImporting(false);
      if (!ack.ok || !ack.createdId) return setError(ack.error ?? t("The file could not be brought in."));
      close();
      open({ page: "design", designId: ack.createdId }, "here");
    });
  };

  const remove = (designId: string) => {
    setDeleting(undefined);
    void request({ type: "design_delete", designId }).then((ack) => {
      if (!ack.ok) setError(ack.error ?? t("The design could not be deleted."));
    });
  };

  const start = (next: Making) => {
    setError(undefined);
    setName("");
    setImportPath("");
    setMaking(next);
  };

  return (
    <section className="designs-page" aria-label={t("Designs")}>
      <header className="page-hero designs-head">
        <div>
          <h1>{t("Designs")}</h1>
          <p className="muted" data-about="">
            {t(
              "3D parts made in the CAD pane with SolidCraft and circuit boards made in the board pane, by you or the agent. Each keeps every saved revision.",
            )}
          </p>
        </div>
        {!viewer && (
          <button
            type="button"
            className="button button-primary"
            aria-haspopup="menu"
            onClick={(event) =>
              menu.below(event, [
                { label: t("Design"), run: () => start("cad") },
                { label: t("Circuit board"), run: () => start("board") },
                ...(owner ? [{ label: t("Bring in a file"), run: () => start("file") }] : []),
              ])
            }
          >
            {t("New")}
            <ChevronIcon />
          </button>
        )}
      </header>
      {(making === "cad" || making === "board") && (
        <form
          className="designs-new"
          onSubmit={(event) => {
            event.preventDefault();
            create(making);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: the form opens from the New menu to be typed into.
            autoFocus
            aria-label={making === "board" ? t("New circuit board name") : t("New design name")}
            placeholder={making === "board" ? t("New circuit board name") : t("New design name")}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit" className="button button-primary">
            {making === "board" ? t("New circuit board") : t("New design")}
          </button>
          <button type="button" className="button button-secondary" onClick={close}>
            {t("Cancel")}
          </button>
        </form>
      )}
      {making === "file" && owner && (
        <form
          className="designs-new"
          onSubmit={(event) => {
            event.preventDefault();
            bringIn();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: the form opens from the New menu to be typed into.
            autoFocus
            aria-label={t("File to bring in")}
            placeholder={t("Bring in a file: path to a .step, .stl, .kicad_pcb, .sc or .json")}
            value={importPath}
            onChange={(event) => setImportPath(event.target.value)}
          />
          <button type="submit" className="button button-primary" disabled={importing || !importPath.trim()}>
            {importing ? t("Bringing in…") : t("Bring in")}
          </button>
          {/\.kicad_pcb"?$/i.test(importPath.trim()) && (
            <button
              type="button"
              className="button button-secondary"
              disabled={importing}
              onClick={() => bringIn(true)}
            >
              {t("Bring in as a circuit board")}
            </button>
          )}
          <button type="button" className="button button-secondary" onClick={close}>
            {t("Cancel")}
          </button>
        </form>
      )}
      {searching && (
        <div className="designs-filters">
          <input
            type="search"
            className="designs-search"
            placeholder={t("Search designs")}
            aria-label={t("Search designs")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="designs-kinds" role="radiogroup" aria-label={t("Show")}>
            {(
              [
                ["all", t("All")],
                ["cad", t("CAD parts")],
                ["board", t("Circuit boards")],
              ] as const
            ).map(([id, label]) => (
              // biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons reads better than radios here.
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={kind === id}
                className={`button ${kind === id ? "button-primary" : "button-secondary"}`}
                onClick={() => setKind(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {error && <p className="inline-error">{error}</p>}
      {designs.length === 0 && (
        <div className="empty">
          {!all.length && <AsciiScene scene="mark" />}
          <strong>{all.length ? t("Nothing matches") : t("No designs yet")}</strong>
          <span className="muted">
            {all.length
              ? t("Try another word.")
              : t("Make one here, or ask the agent in a chat to draw a part.")}
          </span>
        </div>
      )}
      <ul className="designs-list">
        {designs.map((design) => (
          <li key={design.id} className="designs-item">
            <button
              type="button"
              className="designs-open"
              onClick={(event) => open({ page: "design", designId: design.id }, event)}
            >
              <strong className="designs-name">{design.name}</strong>
              <span className="muted">
                {design.kind === "board" ? t("Circuit board") : t("CAD part")} ·{" "}
                {design.revision === 0 ? t("Empty") : t("Revision {n}", { n: design.revision })} ·{" "}
                {timeAgo(design.updatedAt)}
                {design.ownerUserId !== me ? ` · ${t("by {name}", { name: design.ownerName })}` : ""}
                {design.sharing === "team" ? ` · ${t("shared with the team")}` : ""}
              </span>
              {design.description && <span className="designs-description">{design.description}</span>}
            </button>
            {design.ownerUserId === me &&
              (deleting === design.id ? (
                <span className="row-actions designs-confirm">
                  <button
                    type="button"
                    className="button button-danger button-small"
                    onClick={() => remove(design.id)}
                  >
                    {t("Delete for good?")}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => setDeleting(undefined)}
                  >
                    {t("Keep")}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="button button-secondary button-small dp-more"
                  aria-label={t("More actions")}
                  title={t("More actions")}
                  aria-haspopup="menu"
                  onClick={(event) =>
                    menu.below(event, [
                      { label: t("Delete"), danger: true, run: () => setDeleting(design.id) },
                    ])
                  }
                >
                  <MoreIcon />
                </button>
              ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
