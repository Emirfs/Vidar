import type { Ack, Project } from "@cockpit/protocol";
import { useEffect, useState } from "react";
import { useStore } from "./store.tsx";

type Page = NonNullable<Ack["repository"]>;
const labels: Record<Page["view"], string> = {
  changes: "Changes",
  history: "History",
  tree: "Revision file tree",
  refs: "Branches and tags",
  worktrees: "Worktrees",
  stashes: "Stashes",
  reflog: "Reference updates",
  github: "GitHub issues and pull requests",
  files: "Changed files",
  reviews: "Reviews",
  checks: "Check runs",
  statuses: "Commit statuses",
  apiQuota: "GitHub API quota",
};
const isPullView = (view: string) =>
  view === "files" || view === "reviews" || view === "checks" || view === "statuses";

export function RepositoryInspector({ project, close }: { project: Project; close: () => void }) {
  const { request } = useStore();
  type Query = { view: Page["view"]; page: number; pullNumber?: number; treeId?: string };
  const [trail, setTrail] = useState<{ from: Query; name: string }[]>([]);
  const [query, setQuery] = useState<Query>({
    view: "changes",
    page: 0,
  });
  const [result, setResult] = useState<Ack>();
  useEffect(() => {
    let active = true;
    void request({ type: "project_inspect", projectId: project.id, ...query }).then((ack) => {
      if (active) setResult(ack);
    });
    return () => {
      active = false;
    };
  }, [request, project.id, query]);
  const select = (view: Page["view"], page: number, pullNumber = query.pullNumber) => {
    setResult(undefined);
    if (view !== "tree") setTrail([]);
    setQuery(
      view === "tree"
        ? { view, page, treeId: query.treeId }
        : pullNumber && isPullView(view)
          ? { view, page, pullNumber }
          : { view, page },
    );
  };
  const descend = (id: string, name: string) => {
    setTrail([...trail, { from: query, name }]);
    setResult(undefined);
    setQuery({ view: "tree", treeId: id, page: 0 });
  };
  const rows = result?.repository?.rows;
  return (
    <section className="panel" aria-label={`${project.name} repository`}>
      <div className="panel-head">
        <h2 className="panel-title">{project.name}</h2>
        <button className="button button-secondary button-small" type="button" onClick={close}>
          Close inspector
        </button>
      </div>
      <div className="repo-controls">
        {query.pullNumber && <strong>Pull request #{query.pullNumber}</strong>}
        {query.view === "tree" && trail.length > 0 && (
          <>
            <strong>{trail.map((item) => item.name).join(" / ")}</strong>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => {
                const last = trail.at(-1);
                if (last) {
                  setResult(undefined);
                  setQuery(last.from);
                  setTrail(trail.slice(0, -1));
                }
              }}
            >
              Back
            </button>
          </>
        )}
        <label>
          View{" "}
          <select value={query.view} onChange={(e) => select(e.target.value as Page["view"], 0)}>
            {Object.entries(labels)
              .filter(([key]) => query.pullNumber || !isPullView(key))
              .filter(([key]) => key !== "tree" || query.view === "tree")
              .map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
          </select>
        </label>
        <button
          className="button button-secondary button-small"
          type="button"
          disabled={!result}
          onClick={() => select(query.view, query.page)}
        >
          Refresh
        </button>
      </div>
      {!result ? (
        <p role="status">Loading {labels[query.view]}…</p>
      ) : !result.ok ? (
        <p className="inline-error" role="alert">
          {result.error}
        </p>
      ) : !rows?.length ? (
        <p className="muted">
          {query.view === "changes" ? "The working tree is clean." : "No entries on this page."}
        </p>
      ) : (
        <ul className="repo-entries">
          {rows.map((row, position) => (
            <li key={`${query.view}:${query.page}:${position}:${row.title}`}>
              <span className="repo-kind">{row.label}</span>
              <div>
                {row.url ? (
                  <a href={row.url} target="_blank" rel="noreferrer">
                    {row.title}
                  </a>
                ) : (
                  <strong>{row.title}</strong>
                )}
                <small>{row.detail}</small>
                {row.treeId && (
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() =>
                      row.treeId && descend(row.treeId, query.view === "history" ? row.label : row.title)
                    }
                  >
                    {query.view === "history" ? `Browse ${row.label}` : `Open ${row.title}`}
                  </button>
                )}
                {row.pullNumber && (
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => select("files", 0, row.pullNumber)}
                  >
                    Inspect PR #{row.pullNumber}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {(query.page > 0 || result?.repository?.more) && (
        <nav className="repo-controls" aria-label="Repository pages">
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={query.page === 0 || !result}
            onClick={() => select(query.view, query.page - 1)}
          >
            Previous
          </button>
          <span>Page {query.page + 1}</span>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={!result?.repository?.more}
            onClick={() => select(query.view, query.page + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}
