/**
 * Parts (ADR 0027, phase 5): the library circuit boards take real parts from. Search the library or a
 * supplier (JLCPCB/LCSC, Mouser, DigiKey), bring a part in with its footprint, pin names, photo and 3D
 * model, or a KiCad footprint by "Library:Name"; give a part a 3D model drawn in the CAD workspace. The
 * suppliers' keys are the computer owner's, kept in the OS credential store.
 */
import type { LibraryPart, PartHit, PartSearchSource, PartSources } from "@vidar/protocol";
import { useCallback, useEffect, useState } from "react";
import { msg, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";

const SOURCES: readonly [PartSearchSource, string][] = [
  ["library", msg("This library")],
  ["jlc", "JLCPCB / LCSC"],
  ["mouser", "Mouser"],
  ["digikey", "DigiKey"],
];

/** A library part's photo, read once from the service as a data URL. */
export function PartPhoto({
  part,
  size = 72,
}: {
  part: Pick<LibraryPart, "id" | "image" | "name">;
  size?: number;
}) {
  const { request } = useStore();
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!part.image) return;
    let current = true;
    void request({ type: "part_image", partId: part.id }).then((ack) => {
      if (current && ack.ok && ack.partImage) setSrc(ack.partImage);
    });
    return () => {
      current = false;
    };
  }, [part.id, part.image, request]);
  return src ? (
    <img className="part-photo" src={src} alt={part.name} width={size} height={size} />
  ) : (
    <span className="part-photo part-photo-empty" style={{ width: size, height: size }} aria-hidden="true" />
  );
}

function Keys({ sources, onSaved }: { sources: PartSources | undefined; onSaved: () => void }) {
  const { request } = useStore();
  const [mouser, setMouser] = useState("");
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const [note, setNote] = useState<string>();
  const save = (source: "mouser" | "digikey", key?: string, value?: string) =>
    void request({
      type: "part_keys",
      source,
      ...(key ? { key } : {}),
      ...(value ? { secret: value } : {}),
    }).then((ack) => {
      setNote(ack.ok ? t("Saved in the credential store.") : (ack.error ?? t("The key could not be saved.")));
      if (ack.ok) {
        setMouser("");
        setId("");
        setSecret("");
        onSaved();
      }
    });
  return (
    <details className="parts-keys">
      <summary>{t("Supplier keys")}</summary>
      <p className="muted">
        {t(
          "Mouser and DigiKey search with your own API keys; they are kept in this computer's credential store, never in Vidar's database. JLCPCB/LCSC needs none.",
        )}
      </p>
      <form
        className="designs-new"
        onSubmit={(event) => {
          event.preventDefault();
          save("mouser", mouser.trim());
        }}
      >
        <input
          type="password"
          autoComplete="off"
          aria-label={t("Mouser API key")}
          placeholder={sources?.mouser ? t("Mouser: set up; type to replace") : t("Mouser API key")}
          value={mouser}
          onChange={(event) => setMouser(event.target.value)}
        />
        <button type="submit" className="button button-secondary" disabled={!mouser.trim()}>
          {t("Save")}
        </button>
        {sources?.mouser && (
          <button type="button" className="button button-secondary" onClick={() => save("mouser")}>
            {t("Remove")}
          </button>
        )}
      </form>
      <form
        className="designs-new"
        onSubmit={(event) => {
          event.preventDefault();
          save("digikey", id.trim(), secret.trim());
        }}
      >
        <input
          autoComplete="off"
          aria-label={t("DigiKey client id")}
          placeholder={sources?.digikey ? t("DigiKey: set up; type to replace") : t("DigiKey client id")}
          value={id}
          onChange={(event) => setId(event.target.value)}
        />
        <input
          type="password"
          autoComplete="off"
          aria-label={t("DigiKey client secret")}
          placeholder={t("DigiKey client secret")}
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
        />
        <button type="submit" className="button button-secondary" disabled={!id.trim() || !secret.trim()}>
          {t("Save")}
        </button>
        {sources?.digikey && (
          <button type="button" className="button button-secondary" onClick={() => save("digikey")}>
            {t("Remove")}
          </button>
        )}
      </form>
      {note && <p className="muted">{note}</p>}
    </details>
  );
}

/** One part of the library: what it is, what it has, and its 3D model. */
function PartCard({ part, onChanged }: { part: LibraryPart; onChanged: () => void }) {
  const { request, workspace } = useStore();
  const { open } = useNav();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const cadDesigns = (workspace?.designs ?? []).filter((d) => d.kind === "cad");
  const hasFootprint = Boolean(part.element.children?.length || part.element.props.footprint);
  const viewer = workspace?.team.me.role === "viewer";

  /** A new CAD design for the part's body, opened beside; link it once it is drawn. */
  const makeModel = () =>
    void request({
      type: "design_create",
      name: t("{name} 3D model", { name: part.name }),
      kind: "cad",
    }).then((ack) => {
      if (!ack.ok || !ack.createdId) return setError(ack.error ?? t("The design could not be made."));
      open({ page: "design", designId: ack.createdId }, "right");
    });

  return (
    <li className="part-card">
      <PartPhoto part={part} />
      <div className="part-card-text">
        <strong>{part.name}</strong>
        <span className="muted">
          {[part.manufacturer, part.package, `${part.source}${part.sourceId ? ` ${part.sourceId}` : ""}`]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {part.description && <span className="part-description">{part.description}</span>}
        <span className="part-badges">
          <span data-on={hasFootprint || undefined}>{hasFootprint ? t("Footprint") : t("No footprint")}</span>
          <span data-on={part.model !== undefined || undefined}>
            {part.model ? t("3D model") : t("No 3D model")}
          </span>
          {part.stock !== undefined && <span>{t("Stock {n}", { n: part.stock })}</span>}
          {part.price !== undefined && (
            <span>
              {part.price} {part.currency ?? ""}
            </span>
          )}
          {part.datasheet && (
            <a href={part.datasheet} target="_blank" rel="noreferrer">
              {t("Datasheet")}
            </a>
          )}
          {part.url && (
            <a href={part.url} target="_blank" rel="noreferrer">
              {t("Supplier page")}
            </a>
          )}
        </span>
        {!viewer && (
          <div className="part-actions">
            {!part.model && (
              <button type="button" className="button button-secondary" onClick={makeModel}>
                {t("Make its 3D model in the CAD workspace")}
              </button>
            )}
            {cadDesigns.length > 0 && (
              <select
                className="cad-export"
                aria-label={t("Use a CAD design as its 3D model")}
                value=""
                disabled={busy}
                onChange={(event) => {
                  const designId = event.target.value;
                  if (!designId) return;
                  setBusy(true);
                  setError(undefined);
                  void request({ type: "part_model", partId: part.id, designId }).then((ack) => {
                    setBusy(false);
                    if (!ack.ok) setError(ack.error ?? t("The model could not be kept."));
                    else onChanged();
                  });
                }}
              >
                <option value="">{busy ? t("Exporting…") : t("Use a CAD design as its 3D model")}</option>
                {cadDesigns.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className={`button ${deleting ? "button-danger" : "button-secondary"}`}
              onBlur={() => setDeleting(false)}
              onClick={() => {
                if (!deleting) return setDeleting(true);
                void request({ type: "part_delete", partId: part.id }).then((ack) => {
                  if (!ack.ok) setError(ack.error ?? t("The part could not be removed."));
                  else onChanged();
                });
              }}
            >
              {deleting ? t("Remove for good?") : t("Remove")}
            </button>
          </div>
        )}
        {error && <span className="inline-error">{error}</span>}
      </div>
    </li>
  );
}

export function PartsPage() {
  const { request, workspace } = useStore();
  const [parts, setParts] = useState<LibraryPart[]>([]);
  const [sources, setSources] = useState<PartSources>();
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<PartSearchSource>("jlc");
  const [hits, setHits] = useState<PartHit[]>();
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState<string>();
  const [kicad, setKicad] = useState("");
  const [error, setError] = useState<string>();
  const owner = workspace?.team.me.role === "owner";
  const viewer = workspace?.team.me.role === "viewer";

  const reload = useCallback(() => {
    void request({ type: "part_list" }).then((ack) => {
      if (ack.ok) setParts(ack.parts ?? []);
    });
    void request({ type: "part_sources" }).then((ack) => {
      if (ack.ok && ack.partSources) setSources(ack.partSources);
    });
  }, [request]);
  useEffect(reload, [reload]);

  const search = () => {
    if (!query.trim()) return;
    setSearching(true);
    setError(undefined);
    void request({ type: "part_search", query: query.trim(), source }).then((ack) => {
      setSearching(false);
      if (!ack.ok) return setError(ack.error ?? t("The search failed."));
      setHits(ack.partHits ?? []);
    });
  };

  const bringIn = (from: "jlc" | "mouser" | "digikey" | "kicad", sourceId: string) => {
    setImporting(`${from}:${sourceId}`);
    setError(undefined);
    void request({ type: "part_import", source: from, sourceId }).then((ack) => {
      setImporting(undefined);
      if (!ack.ok) return setError(ack.error ?? t("The part could not be brought in."));
      reload();
      setHits((list) =>
        list?.map((h) =>
          h.sourceId === sourceId ? { ...h, ...(ack.createdId ? { partId: ack.createdId } : {}) } : h,
        ),
      );
    });
  };

  const unavailable = (s: PartSearchSource) =>
    s === "mouser" ? !sources?.mouser : s === "digikey" ? !sources?.digikey : false;

  return (
    <section className="designs-page parts-page" aria-label={t("Parts")}>
      <header className="page-hero">
        <h1>{t("Parts")}</h1>
        <p className="muted" data-about="">
          {t(
            "Real parts for circuit boards: their footprint, pin names, photo and 3D model. A board uses a part from here, so a better footprint or model reaches every board that has it.",
          )}
        </p>
      </header>
      <form
        className="designs-new"
        onSubmit={(event) => {
          event.preventDefault();
          search();
        }}
      >
        <select
          aria-label={t("Where to search")}
          value={source}
          onChange={(e) => setSource(e.target.value as PartSearchSource)}
        >
          {SOURCES.map(([id, label]) => (
            <option key={id} value={id} disabled={unavailable(id)}>
              {t(label)}
              {unavailable(id) ? ` (${t("no key")})` : ""}
            </option>
          ))}
        </select>
        <input
          aria-label={t("Search parts")}
          placeholder={t("A part number, a name or a value: AMS1117, C6186, 10k 0603")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="submit" className="button button-primary" disabled={searching || !query.trim()}>
          {searching ? t("Searching…") : t("Search")}
        </button>
      </form>
      {!viewer && (
        <form
          className="designs-new"
          onSubmit={(event) => {
            event.preventDefault();
            if (kicad.trim()) bringIn("kicad", kicad.trim());
          }}
        >
          <input
            aria-label={t("KiCad footprint")}
            placeholder={t("A KiCad footprint as Library:Name, e.g. Package_TO_SOT_SMD:SOT-223-3_TabPin2")}
            value={kicad}
            onChange={(event) => setKicad(event.target.value)}
          />
          <button
            type="submit"
            className="button button-secondary"
            disabled={!kicad.trim() || importing !== undefined}
          >
            {t("Bring in")}
          </button>
        </form>
      )}
      {owner && <Keys sources={sources} onSaved={reload} />}
      {error && <p className="inline-error">{error}</p>}
      {hits && (
        <section aria-label={t("Search results")}>
          <h2 className="parts-heading">{t("Found ({n})", { n: hits.length })}</h2>
          <ul className="part-hits">
            {hits.map((hit) => (
              <li key={`${hit.source}:${hit.sourceId}`} className="part-hit">
                <div className="part-card-text">
                  <strong>{hit.name}</strong>
                  <span className="muted">
                    {[hit.manufacturer, hit.package, `${hit.source} ${hit.sourceId}`]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {hit.description && <span className="part-description">{hit.description}</span>}
                  <span className="part-badges">
                    {hit.stock !== undefined && <span>{t("Stock {n}", { n: hit.stock })}</span>}
                    {hit.price !== undefined && (
                      <span>
                        {hit.price} {hit.currency ?? ""}
                      </span>
                    )}
                    {hit.url && (
                      <a href={hit.url} target="_blank" rel="noreferrer">
                        {t("Supplier page")}
                      </a>
                    )}
                  </span>
                </div>
                {hit.partId ? (
                  <span className="muted">{t("In the library")}</span>
                ) : (
                  hit.source !== "library" &&
                  !viewer && (
                    <button
                      type="button"
                      className="button button-secondary"
                      disabled={importing !== undefined}
                      onClick={() => bringIn(hit.source as "jlc" | "mouser" | "digikey", hit.sourceId)}
                    >
                      {importing === `${hit.source}:${hit.sourceId}` ? t("Bringing in…") : t("Bring in")}
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <h2 className="parts-heading">{t("Library ({n})", { n: parts.length })}</h2>
      {parts.length === 0 ? (
        <div className="empty">
          <strong>{t("The library is empty")}</strong>
          <span className="muted">
            {t("Search a supplier above and bring a part in, or ask the agent for one.")}
          </span>
        </div>
      ) : (
        <ul className="part-list">
          {parts.map((part) => (
            <PartCard key={part.id} part={part} onChanged={reload} />
          ))}
        </ul>
      )}
    </section>
  );
}
