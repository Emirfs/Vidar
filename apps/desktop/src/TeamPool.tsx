import type { PoolPage, WorkspaceState } from "@vidar/protocol";
import { useEffect, useState } from "react";
import { locale, msg, t } from "./i18n.tsx";
import { type Request, useStore } from "./store.tsx";

const STATUS_LABEL = {
  pending: msg("Waiting for review"),
  approved: msg("Approved"),
  rejected: msg("Rejected"),
} as const;

/** The team memory pool: approved items for everyone, the asker's own proposals, and review for the owner. */
export function TeamPool({ workspace }: { workspace: WorkspaceState }) {
  const { request } = useStore();
  const { me, users, poolRevision } = workspace.team;
  const owner = me.role === "owner";
  const [input, setInput] = useState(""),
    [query, setQuery] = useState("");
  const [page, setPage] = useState<PoolPage>(),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({}),
    [confirm, setConfirm] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `poolRevision` is the service's refresh signal; items never travel in state.
  useEffect(() => {
    let active = true;
    void request({ type: "pool_list", query }).then((ack) => {
      if (!active) return;
      if (ack.ok && ack.pool) setPage(ack.pool);
      else setNotice(ack.error ?? t("Could not load the team pool."));
    });
    return () => {
      active = false;
    };
  }, [query, request, poolRevision]);
  const name = (id: string) => users.find((u) => u.id === id)?.name ?? t("Removed person");
  const project = (id?: string) =>
    id
      ? t("{name} room", { name: workspace.projects.find((p) => p.id === id)?.name ?? t("Removed project") })
      : t("Whole team");
  async function act(req: Request, done: string) {
    setBusy(true);
    const ack = await request(req);
    setBusy(false);
    setConfirm(undefined);
    setNotice(ack.ok ? done : (ack.error ?? t("Refused.")));
  }
  return (
    <section className="panel notebook" aria-label={t("Team memory pool")}>
      <h2 className="panel-title">{t("Team memory pool")}</h2>
      <p className="muted">
        {t(
          "Memories a teammate offered and the owner approved. Each item is a copy of one revision with its author and source.",
        )}{" "}
        {t("In a chat that is not forwarded, /recall also finds the approved items you may read.")
          .split("/recall")
          .flatMap((part, i) => (i === 0 ? [part] : [<code key={part}>/recall</code>, part]))}
      </p>
      <form
        className="repo-controls"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(input);
        }}
      >
        <label>
          {t("Search team pool")}{" "}
          <input type="search" value={input} maxLength={200} onChange={(e) => setInput(e.target.value)} />
        </label>
        <button type="submit" className="button button-secondary">
          {t("Search")}
        </button>
      </form>
      <p role="status">{notice}</p>
      {!page ? (
        <p className="muted">{t("Loading…")}</p>
      ) : page.items.length === 0 ? (
        <p className="muted">{query ? t("No matching items.") : t("Nothing in the team pool yet.")}</p>
      ) : (
        <ul className="repo-entries">
          {page.items.map((item) => (
            <li key={item.id}>
              <span>{t(STATUS_LABEL[item.status])}</span>
              <div>
                <strong>{item.title}</strong>
                <p>{item.text}</p>
                <small>
                  {t("{place} · by {author} · source: {source} · memory revision {n}", {
                    place: project(item.projectId),
                    author: item.authorName,
                    source: item.source,
                    n: item.origin.revision,
                  })}
                  {item.reviewer
                    ? ` · ${item.status === "approved" ? t("approved by {name}", { name: name(item.reviewer) }) : t("rejected by {name}", { name: name(item.reviewer) })}${item.reviewNote ? `: ${item.reviewNote}` : ""}`
                    : ""}
                </small>
                <div className="repo-controls">
                  {owner && item.status === "pending" && (
                    <>
                      <label>
                        {t("Review note")}{" "}
                        <input
                          maxLength={500}
                          value={notes[item.id] ?? ""}
                          onChange={(e) => setNotes({ ...notes, [item.id]: e.target.value })}
                        />
                      </label>
                      {(["approve", "reject"] as const).map((verdict) => (
                        <button
                          key={verdict}
                          type="button"
                          className={verdict === "approve" ? "button" : "button button-secondary"}
                          disabled={busy}
                          onClick={() =>
                            void act(
                              {
                                type: "pool_review",
                                itemId: item.id,
                                approve: verdict === "approve",
                                ...(notes[item.id]?.trim() ? { note: notes[item.id]?.trim() } : {}),
                              },
                              verdict === "approve" ? t("Approved.") : t("Rejected."),
                            )
                          }
                        >
                          {verdict === "approve" ? t("Approve") : t("Reject")}
                        </button>
                      ))}
                    </>
                  )}
                  {(owner || item.author === me.userId) && me.role !== "viewer" && (
                    <button
                      type="button"
                      className="button button-secondary"
                      disabled={busy}
                      onClick={() =>
                        confirm === item.id
                          ? void act(
                              { type: "pool_delete", itemId: item.id },
                              t("Deleted from the team pool."),
                            )
                          : setConfirm(item.id)
                      }
                    >
                      {confirm === item.id ? t("Confirm delete") : t("Delete")}
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {owner && page?.audit && page.audit.length > 0 && (
        <details>
          <summary>{t("Audit trail ({n} latest)", { n: page.audit.length })}</summary>
          <ol className="repo-entries">
            {page.audit.map((entry) => (
              <li key={entry.seq}>
                <span>{entry.action}</span>
                <div>
                  <small>
                    {new Date(entry.at).toLocaleString(locale())} · {name(entry.actor)} ·{" "}
                    {t("item {id}", { id: entry.itemId.slice(0, 8) })}
                    {entry.note ? ` · ${entry.note}` : ""}
                  </small>
                </div>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
