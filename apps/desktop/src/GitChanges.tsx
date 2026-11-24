import type { GitDiff, GitOverview } from "@cockpit/protocol";
import { useEffect, useState } from "react";
import type { GitApi } from "./GitClient.tsx";
import { GitDiffView, type HunkButton } from "./GitDiff.tsx";

type Change = GitOverview["changes"][number];

/** Status pairs Git uses for an unresolved conflict. */
const isConflict = (change: Change) =>
  change.index === "U" ||
  change.worktree === "U" ||
  (change.index === "A" && change.worktree === "A") ||
  (change.index === "D" && change.worktree === "D");

const LETTER: Record<string, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  C: "Copied",
  T: "Type changed",
  "?": "Untracked",
  U: "Conflict",
};

function FileRow({
  change,
  code,
  selected,
  open,
  children,
}: {
  change: Change;
  code: string;
  selected: boolean;
  open: () => void;
  children: React.ReactNode;
}) {
  return (
    <li className="git-file" aria-current={selected || undefined}>
      <button type="button" className="git-file-open" onClick={open} title={LETTER[code] ?? code}>
        <span className="git-status" data-code={code}>
          {code === "?" ? "U" : code}
        </span>
        <span className="git-file-path">
          {change.path}
          {change.oldPath && <small className="muted"> from {change.oldPath}</small>}
        </span>
      </button>
      <span className="git-file-actions">{children}</span>
    </li>
  );
}

/**
 * Local changes, like Fork's: what is not staged and what is, a file or a hunk at a time; discard
 * (confirmed); conflicts resolved by taking a side; commit, or amend the last commit (confirmed).
 */
export function GitChanges({ api }: { api: GitApi }) {
  const changes = api.overview?.changes ?? [];
  const conflicts = changes.filter(isConflict);
  const unstaged = changes.filter((change) => !isConflict(change) && change.worktree !== " ");
  const staged = changes.filter(
    (change) => !isConflict(change) && change.index !== " " && change.index !== "?",
  );
  const [selected, setSelected] = useState<{ path: string; side: "worktree" | "index" }>();
  const [diff, setDiff] = useState<GitDiff>();
  const [diffError, setDiffError] = useState<string>();
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const { read, overview } = api;

  useEffect(() => {
    // `overview` is a dependency on purpose: every refresh reads the selected file's diff again.
    if (!selected || !overview) return;
    let active = true;
    setDiff(undefined);
    setDiffError(undefined);
    read({ kind: "diff", path: selected.path, side: selected.side }).then(
      (reply) => active && reply.kind === "diff" && setDiff(reply),
      (error: Error) => active && setDiffError(error.message),
    );
    return () => {
      active = false;
    };
  }, [selected, read, overview]);

  const toggleAmend = async (on: boolean) => {
    setAmend(on);
    const head = overview?.head.commit;
    if (!on || message.trim() || !head) return;
    // Amending starts from the last commit's message.
    const reply = await read({ kind: "commit", commit: head }).catch(() => undefined);
    if (reply?.kind === "commit") setMessage(reply.message);
  };
  const commit = () => {
    const text = message.trim();
    if (!text) return;
    const done = (ok: boolean) => {
      if (!ok) return;
      setMessage("");
      setAmend(false);
    };
    if (!amend) {
      void api.change("Commit", [{ action: "commit", message: text }]).then(done);
      return;
    }
    api.ask({
      title: "Amend the last commit?",
      text: "The last commit is replaced by one with this message and everything staged. If it was already pushed, pushing again needs a force push.",
      confirm: "Amend",
      danger: true,
      run: () => void api.act("Amend", { action: "amend", message: text }).then(done),
    });
  };
  const discard = (paths: string[]) =>
    api.ask({
      title:
        paths.length === 1 ? `Discard changes to ${paths[0]}?` : `Discard changes to ${paths.length} files?`,
      text: "Changes that are not staged are thrown away and untracked files are deleted. This cannot be undone.",
      confirm: "Discard",
      danger: true,
      run: () => void api.act("Discard", { action: "discard", paths }),
    });

  const buttons: HunkButton[] =
    selected?.side === "index"
      ? [
          {
            label: "Unstage hunk",
            run: ({ index, header }) =>
              void api.change("Unstage hunk", [
                { action: "unstage_hunk", path: selected.path, index, header },
              ]),
          },
        ]
      : selected
        ? [
            {
              label: "Stage hunk",
              run: ({ index, header }) =>
                void api.change("Stage hunk", [{ action: "stage_hunk", path: selected.path, index, header }]),
            },
            {
              label: "Discard hunk",
              danger: true,
              run: ({ index, header }) =>
                api.ask({
                  title: "Discard this hunk?",
                  text: `${header}\n\nThe hunk's change is removed from the working tree. This cannot be undone.`,
                  confirm: "Discard hunk",
                  danger: true,
                  run: () =>
                    void api.act("Discard hunk", {
                      action: "discard_hunk",
                      path: selected.path,
                      index,
                      header,
                    }),
                }),
            },
          ]
        : [];
  // A conflicted or untracked file has no hunks to move.
  const selectedChange = changes.find((change) => change.path === selected?.path);
  const hunkButtons =
    selectedChange && !isConflict(selectedChange) && selectedChange.worktree !== "?" ? buttons : [];
  const isOpen = (path: string, side: "worktree" | "index") =>
    selected?.path === path && selected.side === side;

  return (
    <div className="git-changes">
      <div className="git-changes-lists">
        {conflicts.length > 0 && (
          <section aria-label="Conflicts">
            <h3 className="git-list-title">Conflicts ({conflicts.length})</h3>
            <ul className="git-files">
              {conflicts.map((change) => (
                <FileRow
                  key={change.path}
                  change={change}
                  code="U"
                  selected={isOpen(change.path, "worktree")}
                  open={() => setSelected({ path: change.path, side: "worktree" })}
                >
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    disabled={api.busy}
                    onClick={() =>
                      void api.change("Take ours", [{ action: "resolve", path: change.path, side: "ours" }])
                    }
                  >
                    Ours
                  </button>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    disabled={api.busy}
                    onClick={() =>
                      void api.change("Take theirs", [
                        { action: "resolve", path: change.path, side: "theirs" },
                      ])
                    }
                  >
                    Theirs
                  </button>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    disabled={api.busy}
                    title="Stage the file as it is now (after editing out the conflict markers)"
                    onClick={() => void api.change("Mark resolved", [{ action: "stage", path: change.path }])}
                  >
                    Resolved
                  </button>
                </FileRow>
              ))}
            </ul>
          </section>
        )}
        <section aria-label="Unstaged changes">
          <h3 className="git-list-title">
            Unstaged ({unstaged.length})
            {unstaged.length > 0 && (
              <span className="git-list-actions">
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={api.busy}
                  onClick={() =>
                    void api.change(
                      "Stage all",
                      unstaged.map((change) => ({ action: "stage" as const, path: change.path })),
                    )
                  }
                >
                  Stage all
                </button>
                <button
                  type="button"
                  className="button button-secondary button-small git-danger"
                  disabled={api.busy}
                  onClick={() => discard(unstaged.map((change) => change.path))}
                >
                  Discard all
                </button>
              </span>
            )}
          </h3>
          <ul className="git-files">
            {unstaged.map((change) => (
              <FileRow
                key={change.path}
                change={change}
                code={change.worktree}
                selected={isOpen(change.path, "worktree")}
                open={() => setSelected({ path: change.path, side: "worktree" })}
              >
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={api.busy}
                  onClick={() => void api.change("Stage", [{ action: "stage", path: change.path }])}
                >
                  Stage
                </button>
                <button
                  type="button"
                  className="button button-secondary button-small git-danger"
                  disabled={api.busy}
                  onClick={() => discard([change.path])}
                >
                  Discard
                </button>
              </FileRow>
            ))}
          </ul>
        </section>
        <section aria-label="Staged changes">
          <h3 className="git-list-title">
            Staged ({staged.length})
            {staged.length > 0 && (
              <span className="git-list-actions">
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={api.busy}
                  onClick={() =>
                    void api.change(
                      "Unstage all",
                      staged.map((change) => ({ action: "unstage" as const, path: change.path })),
                    )
                  }
                >
                  Unstage all
                </button>
              </span>
            )}
          </h3>
          <ul className="git-files">
            {staged.map((change) => (
              <FileRow
                key={change.path}
                change={change}
                code={change.index}
                selected={isOpen(change.path, "index")}
                open={() => setSelected({ path: change.path, side: "index" })}
              >
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={api.busy}
                  onClick={() => void api.change("Unstage", [{ action: "unstage", path: change.path }])}
                >
                  Unstage
                </button>
              </FileRow>
            ))}
          </ul>
        </section>
        <form
          className="git-commit-form"
          onSubmit={(event) => {
            event.preventDefault();
            commit();
          }}
        >
          <label className="field">
            <span className="field-label">Commit message</span>
            <textarea
              rows={4}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  commit();
                }
              }}
            />
          </label>
          <div className="git-commit-row">
            <label className="git-check">
              <input
                type="checkbox"
                checked={amend}
                disabled={!overview?.head.commit}
                onChange={(event) => void toggleAmend(event.target.checked)}
              />
              Amend last commit
            </label>
            <button
              type="submit"
              className="button button-primary button-small"
              disabled={api.busy || !message.trim() || (!amend && staged.length === 0)}
            >
              {amend ? "Amend" : `Commit ${staged.length} ${staged.length === 1 ? "file" : "files"}`}
            </button>
          </div>
        </form>
      </div>
      <div className="git-changes-diff">
        {!selected ? (
          <p className="muted git-diff-note">
            {changes.length === 0 ? "The working tree is clean." : "Select a file to see its changes."}
          </p>
        ) : diffError ? (
          <p className="inline-error" role="alert">
            {diffError}
          </p>
        ) : (
          <>
            <p className="git-diff-title mono">
              {selected.path} · {selected.side === "index" ? "staged" : "not staged"}
            </p>
            <GitDiffView diff={diff} buttons={hunkButtons} disabled={api.busy} />
          </>
        )}
      </div>
    </div>
  );
}
