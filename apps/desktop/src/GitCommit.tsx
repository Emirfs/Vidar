import type { GitChangedFile, GitCommitDetail, GitDiff } from "@cockpit/protocol";
import { useEffect, useState } from "react";
import type { GitApi } from "./GitClient.tsx";
import { GitDiffView } from "./GitDiff.tsx";
import { locale, t } from "./i18n.tsx";

const when = (iso: string) =>
  iso ? new Date(iso).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" }) : "";

/**
 * One commit: message, author, parents, the files it changed against its first parent, and the selected
 * file's diff. "File history" lists the commits that changed that file.
 */
export function GitCommitView({
  api,
  commit,
  openCommit,
  fileHistory,
}: {
  api: GitApi;
  commit: string;
  openCommit: (id: string) => void;
  fileHistory: (path: string) => void;
}) {
  const { read } = api;
  const [detail, setDetail] = useState<GitCommitDetail>();
  const [error, setError] = useState<string>();
  const [file, setFile] = useState<GitChangedFile>();
  const [diff, setDiff] = useState<GitDiff>();

  useEffect(() => {
    let active = true;
    setDetail(undefined);
    setError(undefined);
    read({ kind: "commit", commit }).then(
      (reply) => {
        if (!active || reply.kind !== "commit") return;
        setDetail(reply);
        // Like Fork: the first changed file is open at once.
        setFile((current) => reply.files.find((entry) => entry.path === current?.path) ?? reply.files[0]);
      },
      (failure: Error) => active && setError(failure.message),
    );
    return () => {
      active = false;
    };
  }, [commit, read]);

  useEffect(() => {
    if (!file || !detail) return;
    let active = true;
    setDiff(undefined);
    read({
      kind: "diff",
      commit: detail.id,
      path: file.path,
      ...(file.oldPath ? { oldPath: file.oldPath } : {}),
    }).then(
      (reply) => active && reply.kind === "diff" && setDiff(reply),
      (failure: Error) => active && setError(failure.message),
    );
    return () => {
      active = false;
    };
  }, [file, detail, read]);

  if (error)
    return (
      <p className="inline-error git-detail-note" role="alert">
        {error}
      </p>
    );
  if (!detail) return <p className="muted git-detail-note">{t("Loading the commit…")}</p>;
  const [subject, ...body] = detail.message.split("\n");
  return (
    <div className="git-commit">
      <div className="git-commit-side">
        <header className="git-commit-head">
          <h3 className="git-commit-subject">{subject}</h3>
          {body.join("\n").trim() && <pre className="git-commit-body">{body.join("\n").trim()}</pre>}
          <dl className="git-commit-meta">
            <dt>{t("Commit")}</dt>
            <dd className="mono">{detail.id}</dd>
            <dt>{t("Author")}</dt>
            <dd>
              {detail.author} &lt;{detail.authorEmail}&gt; · {when(detail.authorDate)}
            </dd>
            {(detail.committer !== detail.author || detail.committerDate !== detail.authorDate) && (
              <>
                <dt>{t("Committer")}</dt>
                <dd>
                  {detail.committer} · {when(detail.committerDate)}
                </dd>
              </>
            )}
            <dt>{detail.parents.length > 1 ? t("Parents") : t("Parent")}</dt>
            <dd>
              {detail.parents.length === 0
                ? t("None (first commit)")
                : detail.parents.map((parent) => (
                    <button
                      key={parent}
                      type="button"
                      className="git-link mono"
                      onClick={() => openCommit(parent)}
                    >
                      {parent.slice(0, 10)}
                    </button>
                  ))}
            </dd>
          </dl>
        </header>
        <ul className="git-files" aria-label={t("Changed files")}>
          {detail.files.map((entry) => (
            <li key={entry.path} className="git-file" aria-current={entry.path === file?.path || undefined}>
              <button type="button" className="git-file-open" onClick={() => setFile(entry)}>
                <span className="git-status" data-code={entry.status}>
                  {entry.status}
                </span>
                <span className="git-file-path">
                  {entry.path}
                  {entry.oldPath && (
                    <small className="muted"> {t("from {path}", { path: entry.oldPath })}</small>
                  )}
                </span>
                {entry.additions !== undefined && (
                  <small className="git-counts">
                    <span className="git-add">+{entry.additions}</span>{" "}
                    <span className="git-del">−{entry.deletions}</span>
                  </small>
                )}
              </button>
            </li>
          ))}
          {detail.files.length === 0 && (
            <li className="muted">{t("No file changes against the first parent.")}</li>
          )}
        </ul>
      </div>
      <div className="git-commit-diff">
        {file && (
          <div className="git-diff-title">
            <span className="mono">{file.path}</span>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => fileHistory(file.path)}
            >
              {t("File history")}
            </button>
          </div>
        )}
        {file && <GitDiffView diff={diff} />}
      </div>
    </div>
  );
}
