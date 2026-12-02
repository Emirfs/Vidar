import type { MemoryDraft, MemoryEntry, MemoryRoute } from "@vidar/protocol";
import { useEffect, useState } from "react";
import { msg, t } from "./i18n.tsx";
import { MemoryGraph } from "./MemoryGraph.tsx";
import { MemorySelection } from "./MemorySelection.tsx";
import { useStore } from "./store.tsx";
import { TeamPool } from "./TeamPool.tsx";

/** The memory page's two views: every card as a graph, or searching and editing them as a list. */
const VIEWS = [
  ["graph", msg("Graph")],
  ["list", msg("List")],
] as const;
type MemoryViewMode = (typeof VIEWS)[number][0];

export function MemoryPage() {
  const { workspace } = useStore();
  const [mode, setMode] = useState<MemoryViewMode>("graph");
  const writable = workspace?.team.me.role !== "viewer";
  return workspace ? (
    <>
      <div className="segmented" role="radiogroup" aria-label={t("Memory view")}>
        {VIEWS.map(([value, text]) => (
          <label key={value} className="segment">
            <input type="radio" checked={mode === value} onChange={() => setMode(value)} />
            {t(text)}
          </label>
        ))}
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
  const [project, setProject] = useState(""),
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is a refresh trigger; a change means read again.
  useEffect(() => {
    let active = true;
    setEntries([]);
    void request({ type: "memory_list", query, ...(project ? { projectId: project } : {}) }).then((a) => {
      if (active) {
        setEntries(a.memories ?? []);
        setRoute(a.ok ? (a.memoryRoute ?? null) : undefined);
        if (!a.ok) setNotice(a.error ?? t("Could not load memory."));
      }
    });
    return () => {
      active = false;
    };
  }, [project, query, request, version]);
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
    <section className="panel notebook" aria-label={t("Private memory")}>
      <h2 className="panel-title">{t("Private memory")}</h2>
      <p className="muted">
        {t(
          "Save facts you want Vidar to recall, with a source. Project entries are still private to your account.",
        )}{" "}
        {t("In a non-forwarded chat, use")} <code>/recall search words</code>{" "}
        {t("to include matching excerpts in that conversation.")}
      </p>
      <p className="muted">
        {t(
          "Recall sends excerpts to the chat model. They remain in chat history, visible to the service owner, even after you forget the original.",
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
            <option value="">{t("Personal only")}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {t("{name} + personal", { name: p.name })}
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
      {entries.length === 30 && (
        <small>{t("Showing 30 results. Narrow your search for older entries.")}</small>
      )}
    </section>
  );
}
