import type { Ack, ClientRequest, Project } from "@cockpit/protocol";
import { useEffect, useState } from "react";
import { msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";

type Page = NonNullable<Ack["repository"]>;
type Row = Page["rows"][number];
type RepositoryChange = Extract<ClientRequest, { type: "project_git" }>["change"];
const labels: Record<Page["view"], string> = {
  changes: msg("Changes"),
  history: msg("History"),
  search: msg("Search at HEAD"),
  refs: msg("Branches and tags"),
  worktrees: msg("Worktrees"),
  stashes: msg("Stashes"),
  reflog: msg("Reference updates"),
  github: msg("GitHub issues and pull requests"),
  apiQuota: msg("GitHub API quota"),
  tree: msg("Revision file tree"),
  diff: msg("File changes"),
  commit: msg("Commit"),
  blame: msg("Blame"),
  files: msg("Changed files"),
  reviews: msg("Reviews"),
  checks: msg("Check runs"),
  statuses: msg("Commit statuses"),
};
const isPullView = (view: string) =>
  view === "files" || view === "reviews" || view === "checks" || view === "statuses";
/** Views reached from a row (a commit, a file, a folder): shown in the picker only while open. */
const isDrillView = (view: string) =>
  view === "tree" || view === "diff" || view === "commit" || view === "blame";
const isLineView = (view: string) => view === "diff" || view === "commit" || view === "blame";
/** Status codes Git uses for an unresolved merge conflict. */
const isConflict = (label: string) => /^(?:U.|.U|AA|DD)$/.test(label);

interface Query {
  view: Page["view"];
  page: number;
  pullNumber?: number;
  treeId?: string;
  commit?: string;
  path?: string;
  text?: string;
  /** For a diff: working tree against index, or index against HEAD (hunks can be moved between them). */
  side?: "worktree" | "index";
  /** The folders opened in a revision tree, to name a file for blame. */
  dir?: string[];
}

/**
 * A text lane graph for one page of history, like `git log --graph`: ● a commit, ◆ a merge, │ a branch
 * still waiting for its next commit. Lanes start fresh on every page.
 */
function lanes(rows: readonly Row[]): string[] {
  const active: (string | undefined)[] = [];
  return rows.map((row) => {
    const parents = row.parents ?? [];
    let column = row.commit ? active.indexOf(row.commit) : -1;
    if (column < 0) column = active.indexOf(undefined) >= 0 ? active.indexOf(undefined) : active.length;
    const mark = parents.length > 1 ? "◆" : "●";
    const width = Math.max(active.length, column + 1);
    const cells = Array.from({ length: width }, (_, i) => (i === column ? mark : active[i] ? "│" : " "));
    for (let i = 0; i < active.length; i++)
      if (i !== column && active[i] === row.commit) active[i] = undefined;
    active[column] = parents[0];
    for (const parent of parents.slice(1)) {
      if (active.includes(parent)) continue;
      const free = active.indexOf(undefined);
      if (free < 0) active.push(parent);
      else active[free] = parent;
    }
    while (active.length > 0 && active.at(-1) === undefined) active.pop();
    return cells.join(" ").trimEnd();
  });
}

export function RepositoryInspector({ project, close }: { project: Project; close: () => void }) {
  const { request } = useStore();
  const [trail, setTrail] = useState<Query[]>([]);
  const [query, setQuery] = useState<Query>({ view: "changes", page: 0 });
  const [search, setSearch] = useState("");
  const [result, setResult] = useState<Ack>();
  const [message, setMessage] = useState("");
  const [gitBusy, setGitBusy] = useState(false);
  const [gitNotice, setGitNotice] = useState("");
  /** A local Git change; the Changes page is read again afterwards either way. */
  const change = async (next: RepositoryChange, done: string) => {
    setGitBusy(true);
    const ack = await request({ type: "project_git", projectId: project.id, change: next });
    setGitBusy(false);
    setGitNotice(ack.ok ? done : (ack.error ?? t("Git refused the change.")));
    if (ack.ok && next.action === "commit") setMessage("");
    setResult(undefined);
    setQuery({ ...query });
  };
  useEffect(() => {
    let active = true;
    const { dir: _dir, ...asked } = query;
    void request({ type: "project_inspect", projectId: project.id, ...asked }).then((ack) => {
      if (active) setResult(ack);
    });
    return () => {
      active = false;
    };
  }, [request, project.id, query]);
  /** A top-level view: forgets where the drill-down came from. */
  const select = (view: Page["view"], page: number, pullNumber = query.pullNumber) => {
    setResult(undefined);
    setTrail([]);
    setQuery(pullNumber && isPullView(view) ? { view, page, pullNumber } : { view, page });
  };
  const turnPage = (page: number) => {
    setResult(undefined);
    setQuery({ ...query, page });
  };
  /** Opens something from a row; Back returns to this page. */
  const open = (next: Query) => {
    setTrail([...trail, query]);
    setResult(undefined);
    setQuery(next);
  };
  const back = () => {
    const last = trail.at(-1);
    if (!last) return;
    setResult(undefined);
    setQuery(last);
    setTrail(trail.slice(0, -1));
  };
  const rows = result?.repository?.rows;
  const graph = query.view === "history" && rows ? lanes(rows) : [];
  const heading =
    query.view === "tree"
      ? (query.dir ?? []).join(" / ")
      : query.view === "blame" || query.view === "diff"
        ? `${query.path}${query.side === "worktree" ? ` · ${t("not staged")}` : query.side === "index" ? ` · ${t("staged")}` : ""}`
        : query.view === "commit"
          ? query.commit?.slice(0, 12)
          : undefined;
  return (
    <section className="panel" aria-label={t("{name} repository", { name: project.name })}>
      <div className="panel-head">
        <h2 className="panel-title">{project.name}</h2>
        <button className="button button-secondary button-small" type="button" onClick={close}>
          {t("Close inspector")}
        </button>
      </div>
      <div className="repo-controls">
        {query.pullNumber && <strong>{t("Pull request #{number}", { number: query.pullNumber })}</strong>}
        {heading && <strong className="mono">{heading}</strong>}
        {trail.length > 0 && (
          <button type="button" className="button button-secondary button-small" onClick={back}>
            {t("Back")}
          </button>
        )}
        <label>
          {t("View")}{" "}
          <select value={query.view} onChange={(e) => select(e.target.value as Page["view"], 0)}>
            {Object.entries(labels)
              .filter(([key]) => query.pullNumber || !isPullView(key))
              .filter(([key]) => !isDrillView(key) || query.view === key)
              .map(([key, label]) => (
                <option key={key} value={key}>
                  {t(label)}
                </option>
              ))}
          </select>
        </label>
        <button
          className="button button-secondary button-small"
          type="button"
          disabled={!result}
          onClick={() => {
            setResult(undefined);
            setQuery({ ...query });
          }}
        >
          {t("Refresh")}
        </button>
      </div>
      {query.view === "changes" && (
        <form
          className="repo-controls"
          onSubmit={(event) => {
            event.preventDefault();
            if (message.trim()) void change({ action: "commit", message: message.trim() }, t("Committed."));
          }}
        >
          <label className="field">
            <span className="field-label">{t("Commit message for the staged changes")}</span>
            <textarea
              rows={2}
              maxLength={10_000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          <button type="submit" className="button button-small" disabled={gitBusy || !message.trim()}>
            {t("Commit staged")}
          </button>
        </form>
      )}
      {gitNotice && <p role="status">{gitNotice}</p>}
      {query.view === "search" && (
        <form
          className="repo-controls"
          onSubmit={(event) => {
            event.preventDefault();
            if (search.trim().length >= 2) {
              setResult(undefined);
              setQuery({ view: "search", page: 0, text: search.trim() });
            }
          }}
        >
          <label>
            {t("Text in tracked files at HEAD")}{" "}
            <input
              type="search"
              minLength={2}
              maxLength={200}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <button
            type="submit"
            className="button button-secondary button-small"
            disabled={search.trim().length < 2}
          >
            {t("Search")}
          </button>
        </form>
      )}
      {query.view === "search" && !query.text ? (
        <p className="muted">
          {t("Search matches the text literally, in every tracked file of the current commit.")}
        </p>
      ) : !result ? (
        <p role="status">{t("Loading {name}…", { name: t(labels[query.view]) })}</p>
      ) : !result.ok ? (
        <p className="inline-error" role="alert">
          {result.error}
        </p>
      ) : !rows?.length ? (
        <p className="muted">
          {query.view === "changes"
            ? t("The working tree is clean.")
            : query.view === "diff"
              ? t("This file has no changes against HEAD.")
              : t("No entries on this page.")}
        </p>
      ) : isLineView(query.view) ? (
        <ol className="repo-lines" aria-label={t(labels[query.view])}>
          {rows.map((row, position) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: patch and blame lines have no identity but their place; a page is replaced whole.
            <li key={`${query.page}:${position}`} data-kind={row.label}>
              <span className="repo-line-meta">
                {query.view === "blame" ? row.label : row.label === "+" || row.label === "-" ? row.label : ""}
                <small>{row.detail}</small>
              </span>
              <code>{row.title || " "}</code>
              {query.view === "diff" && query.side && row.label === "@@" && /^hunk \d+$/.test(row.detail) && (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={gitBusy}
                  onClick={() =>
                    query.path &&
                    void change(
                      {
                        action: query.side === "worktree" ? "stage_hunk" : "unstage_hunk",
                        path: query.path,
                        index: Number(row.detail.slice(5)) - 1,
                        header: row.title,
                      },
                      query.side === "worktree"
                        ? t("Staged {detail}.", { detail: row.detail })
                        : t("Unstaged {detail}.", { detail: row.detail }),
                    )
                  }
                >
                  {query.side === "worktree" ? t("Stage hunk") : t("Unstage hunk")}
                </button>
              )}
              {query.view === "blame" && row.commit && (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() => row.commit && open({ view: "commit", page: 0, commit: row.commit })}
                >
                  {t("Open commit")}
                </button>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <ul className="repo-entries">
          {rows.map((row, position) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows can repeat (two stashes with one subject); their place on the page is the identity.
            <li key={`${query.view}:${query.page}:${position}:${row.title}`}>
              <span className="repo-kind">
                {query.view === "history" && (
                  <span className="repo-lane mono" aria-hidden="true">
                    {graph[position]}
                  </span>
                )}
                {row.label}
              </span>
              <div>
                {row.url ? (
                  <a href={row.url} target="_blank" rel="noreferrer">
                    {row.title}
                  </a>
                ) : (
                  <strong>{row.title}</strong>
                )}
                <small>
                  {row.detail}
                  {(row.parents?.length ?? 0) > 1 ? ` · ${t("merge")}` : ""}
                </small>
                <div className="repo-row-actions">
                  {query.view === "history" && row.commit && (
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => row.commit && open({ view: "commit", page: 0, commit: row.commit })}
                    >
                      {t("Open commit")}
                    </button>
                  )}
                  {row.treeId && (
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() =>
                        row.treeId &&
                        open({
                          view: "tree",
                          page: 0,
                          treeId: row.treeId,
                          ...(query.view === "history" ? { commit: row.commit } : { commit: query.commit }),
                          dir: query.view === "history" ? [row.label] : [...(query.dir ?? []), row.title],
                        })
                      }
                    >
                      {query.view === "history"
                        ? t("Browse {name}", { name: row.label })
                        : t("Open {name}", { name: row.title })}
                    </button>
                  )}
                  {query.view === "tree" && row.label === "file" && query.commit && (
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() =>
                        query.commit &&
                        open({
                          view: "blame",
                          page: 0,
                          commit: query.commit,
                          path: [...(query.dir ?? []).slice(1), row.title].join("/"),
                        })
                      }
                    >
                      {t("Blame")}
                    </button>
                  )}
                  {query.view === "changes" && row.path && row.label !== "??" && (
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => row.path && open({ view: "diff", page: 0, path: row.path })}
                    >
                      {t("Show changes")}
                    </button>
                  )}
                  {query.view === "changes" &&
                    row.path &&
                    !isConflict(row.label) &&
                    /^.[MD]$/.test(row.label) && (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() =>
                          row.path && open({ view: "diff", page: 0, path: row.path, side: "worktree" })
                        }
                      >
                        {t("Stage hunks…")}
                      </button>
                    )}
                  {query.view === "changes" &&
                    row.path &&
                    !isConflict(row.label) &&
                    /^[MD]/.test(row.label) && (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() =>
                          row.path && open({ view: "diff", page: 0, path: row.path, side: "index" })
                        }
                      >
                        {t("Unstage hunks…")}
                      </button>
                    )}
                  {query.view === "changes" &&
                    row.path &&
                    isConflict(row.label) &&
                    (["ours", "theirs"] as const).map((side) => (
                      <button
                        key={side}
                        type="button"
                        className="button button-secondary button-small"
                        disabled={gitBusy}
                        onClick={() =>
                          row.path &&
                          void change(
                            { action: "resolve", path: row.path, side },
                            side === "ours"
                              ? t("Took our version of {path}.", { path: row.path })
                              : t("Took their version of {path}.", { path: row.path }),
                          )
                        }
                      >
                        {side === "ours" ? t("Take ours") : t("Take theirs")}
                      </button>
                    ))}
                  {query.view === "changes" && row.path && /^(?:\?\?|.[^ ])$/.test(row.label) && (
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={gitBusy}
                      onClick={() =>
                        row.path &&
                        void change(
                          { action: "stage", path: row.path },
                          isConflict(row.label)
                            ? t("Marked {path} resolved.", { path: row.path })
                            : t("Staged {path}.", { path: row.path }),
                        )
                      }
                    >
                      {isConflict(row.label) ? t("Mark resolved") : t("Stage")}
                    </button>
                  )}
                  {query.view === "changes" &&
                    row.path &&
                    !isConflict(row.label) &&
                    /^[^ ?]/.test(row.label) && (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={gitBusy}
                        onClick={() =>
                          row.path &&
                          void change(
                            { action: "unstage", path: row.path },
                            t("Unstaged {path}.", { path: row.path }),
                          )
                        }
                      >
                        {t("Unstage")}
                      </button>
                    )}
                  {query.view === "search" && row.commit && row.path && (
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() =>
                        row.commit &&
                        row.path &&
                        open({ view: "blame", page: 0, commit: row.commit, path: row.path })
                      }
                    >
                      {t("Blame")}
                    </button>
                  )}
                  {row.pullNumber && (
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => select("files", 0, row.pullNumber)}
                    >
                      {t("Inspect PR #{number}", { number: row.pullNumber })}
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {(query.page > 0 || result?.repository?.more) && (
        <nav className="repo-controls" aria-label={t("Repository pages")}>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={query.page === 0 || !result}
            onClick={() => turnPage(query.page - 1)}
          >
            {t("Previous")}
          </button>
          <span>{t("Page {n}", { n: query.page + 1 })}</span>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={!result?.repository?.more}
            onClick={() => turnPage(query.page + 1)}
          >
            {t("Next")}
          </button>
        </nav>
      )}
    </section>
  );
}
