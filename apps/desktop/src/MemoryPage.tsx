/**
 * The one place for the user's memory cards (ADR 0028): searching, editing and forgetting them as a list,
 * or every card at once as a graph, with the recent changes and their Undo under the list, and the team
 * pool below. The page opens on the list, or on the view this browser last chose (`memoryNav.ts`).
 */
import {
  type MemoryDraft,
  type MemoryEntry,
  type MemoryOrigin,
  type MemoryRoute,
  memoryOrigin,
} from "@vidar/protocol";
import { useEffect, useState } from "react";
import { msg, t } from "./i18n.tsx";
import { MemoryChanges } from "./MemoryChanges.tsx";
import { MemoryGraph } from "./MemoryGraph.tsx";
import { MemorySelection } from "./MemorySelection.tsx";
import {
  cardCount,
  cardsInUse,
  keepMemoryView,
  kindLabel,
  type MemoryViewMode,
  storedMemoryView,
} from "./memoryNav.ts";
import { useStore } from "./store.tsx";
import { TeamPool } from "./TeamPool.tsx";

/** The memory page's two views: searching and editing the cards as a list, or every card as a graph. */
const VIEWS: readonly (readonly [MemoryViewMode, string])[] = [
  ["list", msg("List")],
  ["graph", msg("Graph")],
];

/** The most cards one `memory_list` answers with (`Memories.search` in the service). */
const LIST_LIMIT = 30;

/** Where a card came from (ADR 0047), as the filter and each card name it. Product names stay as they are. */
const ORIGINS: readonly (readonly [MemoryOrigin, string])[] = [
  ["claude-code", "Claude Code"],
  ["vidar", "Vidar"],
  ["manual", msg("By hand")],
];
const originLabel = (origin: MemoryOrigin) => {
  const label = ORIGINS.find(([value]) => value === origin)?.[1] ?? "";
  return origin === "manual" ? t(label) : label;
};

export function MemoryPage() {
  const { workspace } = useStore();
  const [mode, setModeState] = useState<MemoryViewMode>(storedMemoryView);
  const setMode = (next: MemoryViewMode) => {
    setModeState(next);
    keepMemoryView(next);
  };
  const writable = workspace?.team.me.role !== "viewer";
  return workspace ? (
    <>
      {/* Memory is a place of its own on the rail: the page names itself, like GitHub. */}
      <div className="title-row">
        <h1>{t("Memory")}</h1>
        <div className="memory-page-bar">
          <span className="muted">
            {workspace.memories.length === 0 ? t("No cards yet") : cardCount(workspace.memories)}
          </span>
          <div className="segmented" role="radiogroup" aria-label={t("Memory view")}>
            {VIEWS.map(([value, text]) => (
              <label key={value} className="segment">
                <input type="radio" checked={mode === value} onChange={() => setMode(value)} />
                {t(text)}
              </label>
            ))}
          </div>
        </div>
      </div>
      {mode === "graph" ? (
        <section className="panel" aria-label={t("Memory graph")}>
          <h2 className="panel-title">{t("Memory graph")}</h2>
          <p className="muted">
            {t(
              "Every card you and the agent keep, linked by the tags they share. Bigger dots are read more often; a ring marks a pinned card.",
            )}
          </p>
          <MemoryGraph memories={workspace.memories} canChange={writable} />
        </section>
      ) : (
        <Memory key={workspace.team.me.userId} writable={writable} />
      )}
      <TeamPool key={`pool-${workspace.team.me.userId}`} workspace={workspace} />
    </>
  ) : (
    <p role="status">{t("Waiting for service…")}</p>
  );
}
function Memory({ writable }: { writable: boolean }) {
  const { request, workspace } = useStore();
  const projects = workspace?.projects ?? [];
  const cards = workspace?.memories ?? [];
  // Read the list again whenever a card changes anywhere: the agent, the distillation, an undo, a clear.
  const stamp = `${cards.length}:${cards[0]?.updatedAt ?? ""}`;
  const [project, setProject] = useState(""),
    [origin, setOrigin] = useState<MemoryOrigin | "">(""),
    [input, setInput] = useState(""),
    [query, setQuery] = useState("");
  const [entries, setEntries] = useState<MemoryEntry[]>([]),
    [version, refresh] = useState(0);
  const [draft, setDraft] = useState<MemoryDraft>(),
    [remove, setRemove] = useState<string>();
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  /** The memory being offered to the team pool, and where it would be readable. */
  const [offer, setOffer] = useState<{ entry: MemoryEntry; projectId: string }>();
  async function propose() {
    if (!offer) return;
    setBusy(true);
    const ack = await request({
      type: "pool_propose",
      memoryId: offer.entry.id,
      revision: offer.entry.revision,
      ...(offer.projectId ? { projectId: offer.projectId } : {}),
    });
    setBusy(false);
    setOffer(undefined);
    setNotice(
      ack.ok
        ? t("Sent to the owner for review. Nobody else reads it before approval.")
        : (ack.error ?? t("Refused.")),
    );
  }
  const [route, setRoute] = useState<MemoryRoute | null>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` and `stamp` are refresh triggers; a change means read again.
  useEffect(() => {
    let active = true;
    void request({
      type: "memory_list",
      query,
      ...(project ? { projectId: project } : {}),
      ...(origin ? { origin } : {}),
    }).then((a) => {
      if (active) {
        setEntries(a.memories ?? []);
        setRoute(a.ok ? (a.memoryRoute ?? null) : undefined);
        if (!a.ok) setNotice(a.error ?? t("Could not load memory."));
      }
    });
    return () => {
      active = false;
    };
  }, [project, origin, query, request, version, stamp]);
  async function change(action: "save" | "forget", entry: MemoryDraft) {
    setBusy(true);
    const ack = await request(
      action === "save"
        ? { type: "memory_save", draft: entry }
        : { type: "memory_forget", memoryId: entry.id, revision: entry.revision },
    );
    setBusy(false);
    if (!ack.ok) {
      setNotice(ack.error ?? t("Change refused."));
      return;
    }
    setDraft(undefined);
    setRemove(undefined);
    setNotice(action === "save" ? t("Memory saved.") : t("Memory forgotten."));
    refresh((v) => v + 1);
  }
  return (
    <section className="panel notebook" aria-labelledby="memory-cards-title">
      <h2 className="panel-title" id="memory-cards-title">
        {t("Memory cards")}
      </h2>
      <p className="muted">
        {t("Private to you. In a chat that is not forwarded,")} <code>/recall search words</code>{" "}
        {t(
          "adds matching cards; the chat keeps them, visible to the service owner, after you forget a card.",
        )}
      </p>
      <div className="repo-controls">
        <label>
          {t("Search scope")}{" "}
          <select
            disabled={!!draft}
            value={project}
            onChange={(e) => {
              setProject(e.target.value);
              setRemove(undefined);
            }}
          >
            <option value="">{t("All cards")}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {t("{name} + personal", { name: p.name })}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("Where from")}{" "}
          <select
            disabled={!!draft}
            value={origin}
            onChange={(e) => {
              setOrigin(e.target.value as MemoryOrigin | "");
              setRemove(undefined);
            }}
          >
            <option value="">{t("Everywhere")}</option>
            {ORIGINS.map(([value]) => (
              <option key={value} value={value}>
                {originLabel(value)}
              </option>
            ))}
          </select>
        </label>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(input);
            refresh((v) => v + 1);
          }}
        >
          <label>
            {t("Search memory")}{" "}
            <input type="search" value={input} maxLength={200} onChange={(e) => setInput(e.target.value)} />
          </label>{" "}
          <button type="submit" className="button button-secondary">
            {t("Search")}
          </button>
        </form>
        {writable && !draft && (
          <button
            type="button"
            className="button"
            onClick={() => {
              setRemove(undefined);
              setDraft({
                id: crypto.randomUUID(),
                revision: 0,
                title: "",
                text: "",
                source: "",
                ...(project ? { projectId: project } : {}),
              });
            }}
          >
            {t("New memory")}
          </button>
        )}
      </div>
      {writable && route !== undefined && (
        <MemorySelection
          key={JSON.stringify([project, query, version, route])}
          route={route}
          saved={setRoute}
          query={query}
          projectId={project || undefined}
        />
      )}
      {draft && (
        <form
          className="notebook"
          onSubmit={(e) => {
            e.preventDefault();
            void change("save", draft);
          }}
        >
          <strong>
            {draft.revision ? t("Edit") : t("New")} ·{" "}
            {projects.find((p) => p.id === draft.projectId)?.name ?? t("Personal")}
          </strong>
          <label>
            {t("Title")}{" "}
            <input
              required
              maxLength={120}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
          </label>
          <label>
            {t("Fact")}
            <textarea
              required
              maxLength={4000}
              value={draft.text}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            />
          </label>
          <label>
            {t("Source")}{" "}
            <input
              required
              maxLength={500}
              value={draft.source}
              onChange={(e) => setDraft({ ...draft, source: e.target.value })}
            />
          </label>
          <label>
            {t("Expires on (UTC, optional)")}{" "}
            <input
              type="date"
              value={draft.expiresAt?.slice(0, 10) ?? ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  expiresAt: e.target.value ? `${e.target.value}T23:59:59.999Z` : undefined,
                })
              }
            />
          </label>
          <div className="repo-controls">
            <button className="button" disabled={busy} type="submit">
              {t("Save memory")}
            </button>
            <button
              type="button"
              className="button button-secondary"
              disabled={busy}
              onClick={() => setDraft(undefined)}
            >
              {t("Cancel edit")}
            </button>
          </div>
        </form>
      )}
      <p role="status">{notice}</p>
      {entries.length === 0 ? (
        <p className="muted">{t("No matching memories.")}</p>
      ) : (
        <ul className="repo-entries">
          {entries.map((e) => (
            <li key={e.id}>
              <span>{e.projectId ? t("Project") : t("Personal")}</span>
              <div>
                <strong>{e.title}</strong>
                <p>{e.text}</p>
                <span className="muted memory-meta">
                  <span className="pill memory-tag">{kindLabel(e.kind)}</span>
                  <span className="pill memory-tag">{originLabel(memoryOrigin(e.source))}</span>
                  {e.pinned && <span className="pill memory-tag">{t("pinned")}</span>}
                  {e.distilled && <span className="pill memory-tag">{t("distilled")}</span>}
                  {e.tags?.map((tag) => (
                    <span key={tag} className="pill memory-tag">
                      {tag}
                    </span>
                  ))}
                </span>
                <small>
                  {t("Source: {source} · revision {n}", { source: e.source, n: e.revision })}
                  {e.expiresAt ? ` · ${t("expires {date}", { date: e.expiresAt.slice(0, 10) })}` : ""}
                </small>
                {writable && !draft && (
                  <div className="repo-controls">
                    <button
                      type="button"
                      className="button button-secondary"
                      onClick={() => {
                        setDraft(e);
                        setRemove(undefined);
                      }}
                    >
                      {t("Edit")}
                    </button>
                    <button
                      type="button"
                      className="button button-secondary"
                      disabled={busy}
                      onClick={() => (remove === e.id ? void change("forget", e) : setRemove(e.id))}
                    >
                      {remove === e.id ? t("Confirm forget") : t("Forget")}
                    </button>
                    {remove === e.id && (
                      <button type="button" onClick={() => setRemove(undefined)}>
                        {t("Keep")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="button button-secondary"
                      disabled={busy}
                      onClick={() => {
                        setRemove(undefined);
                        setOffer({ entry: e, projectId: e.projectId ?? "" });
                      }}
                    >
                      {t("Offer to team…")}
                    </button>
                  </div>
                )}
                {offer?.entry.id === e.id && (
                  <fieldset className="notebook">
                    <legend>{t("Offer to team")}</legend>
                    <p>
                      {t(
                        "Revision {n} is copied as it is now and sent to the owner for review. Later edits here do not change it.",
                        { n: e.revision },
                      )}
                    </p>
                    <label>
                      {t("Readable by")}{" "}
                      <select
                        value={offer.projectId}
                        onChange={(event) => setOffer({ entry: e, projectId: event.target.value })}
                      >
                        <option value="">{t("The whole team")}</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {t("{name} room members", { name: p.name })}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="repo-controls">
                      <button type="button" className="button" disabled={busy} onClick={() => void propose()}>
                        {t("Send for review")}
                      </button>
                      <button
                        type="button"
                        className="button button-secondary"
                        onClick={() => setOffer(undefined)}
                      >
                        {t("Cancel")}
                      </button>
                    </div>
                  </fieldset>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {entries.length === LIST_LIMIT && (
        <p className="field-hint">
          {query || project
            ? t("Showing {shown} results. Narrow your search for older entries.", { shown: LIST_LIMIT })
            : t("Showing the {shown} newest of {count}. Search to find the others.", {
                shown: LIST_LIMIT,
                count: cardsInUse(cards),
              })}
        </p>
      )}
      <MemoryChanges canChange={writable} />
    </section>
  );
}
