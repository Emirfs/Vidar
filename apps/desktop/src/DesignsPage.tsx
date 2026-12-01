/**
 * Designs (ADR 0023, 0027): every CAD part and circuit board the user may open, their own and those shared
 * with the team. A new one opens in its pane; a design opens with a click (Shift: beside this pane, Ctrl: a
 * new tab).
 */
import { useState } from "react";
import { AsciiScene } from "./AsciiIntro.tsx";
import { t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo } from "./ui.tsx";

export function DesignsPage() {
  const { workspace, request } = useStore();
  const { open } = useNav();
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
  const words = query.trim().toLowerCase();
  const designs = (workspace?.designs ?? []).filter(
    (d) =>
      (kind === "all" || d.kind === kind) &&
      (!words || `${d.name} ${d.description} ${d.ownerName}`.toLowerCase().includes(words)),
  );

  const create = (made: "cad" | "board" = "cad") => {
    const title = name.trim() || (made === "board" ? t("Untitled board") : t("Untitled design"));
    setError(undefined);
    void request({ type: "design_create", name: title, kind: made }).then((ack) => {
      if (!ack.ok || !ack.createdId) return setError(ack.error ?? t("The design could not be made."));
      setName("");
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
      setImportPath("");
      open({ page: "design", designId: ack.createdId }, "here");
    });
  };

  return (
    <section className="designs-page" aria-label={t("Designs")}>
      <header className="page-hero">
        <h1>{t("Designs")}</h1>
        <p className="muted">
          {t(
            "3D parts made in the CAD pane with SolidCraft and circuit boards made in the board pane, by you or the agent. Each keeps every saved revision.",
          )}
        </p>
      </header>
      {!viewer && (
        <form
          className="designs-new"
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
        >
          <input
            aria-label={t("New design name")}
            placeholder={t("New design name")}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit" className="button button-primary">
            {t("New design")}
          </button>
          <button type="button" className="button button-secondary" onClick={() => create("board")}>
            {t("New circuit board")}
          </button>
        </form>
      )}
      {owner && (
        <form
          className="designs-new"
          onSubmit={(event) => {
            event.preventDefault();
            bringIn();
          }}
        >
          <input
            aria-label={t("File to bring in")}
            placeholder={t("Bring in a file: path to a .step, .stl, .kicad_pcb, .sc or .json")}
            value={importPath}
            onChange={(event) => setImportPath(event.target.value)}
          />
          <button
            type="submit"
            className="button button-secondary"
            disabled={importing || !importPath.trim()}
          >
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
        </form>
      )}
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
      {error && <p className="inline-error">{error}</p>}
      {designs.length === 0 && (
        <div className="empty">
          {!workspace?.designs.length && <AsciiScene scene="mark" />}
          <strong>{workspace?.designs.length ? t("Nothing matches") : t("No designs yet")}</strong>
          <span className="muted">
            {workspace?.designs.length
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
            {design.ownerUserId === me && (
              <button
                type="button"
                className={`button ${deleting === design.id ? "button-danger" : "button-secondary"}`}
                onClick={() => {
                  if (deleting !== design.id) return setDeleting(design.id);
                  setDeleting(undefined);
                  void request({ type: "design_delete", designId: design.id }).then((ack) => {
                    if (!ack.ok) setError(ack.error ?? t("The design could not be deleted."));
                  });
                }}
                onBlur={() => setDeleting((current) => (current === design.id ? undefined : current))}
              >
                {deleting === design.id ? t("Delete for good?") : t("Delete")}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
