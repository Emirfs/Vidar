/**
 * The right panel's Changes tab: the files the focused conversation changed (`changes.ts`), one row each
 * with its line counts; the open one shows its diff. Undo puts every file back as it was before the
 * conversation's first kept turn (`chat_undo`/`run_undo` on that checkpoint, which takes the later ones
 * along); Commit stages the files and commits them (`project_git`) when the folder is in a project.
 * Styled under `.changes` in `styles/panel.css`.
 */
import { type FormEvent, useEffect, useState } from "react";
import { type ChangedFile, relativeTo } from "./changes.ts";
import { locale, t } from "./i18n.tsx";
import { BranchIcon } from "./icons.tsx";
import { pickChangedFile, useConversationTabs } from "./panelTabs.ts";
import { atRest, type CardHost, type EventIndex, summaryOf } from "./RunView.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });

const isAbsolute = (path: string): boolean => /^([a-zA-Z]:[\\/]|[\\/]|~)/.test(path);

function FileDiff({ file }: { file: ChangedFile }) {
  if (file.hunks.length === 0)
    return (
      <p className="changes-note muted">{t("A command changed this file; there is no diff to show.")}</p>
    );
  return (
    <div className="changes-code">
      {file.hunks.map((hunk, position) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: hunks are in the order the edits were made.
        <div key={position} className="changes-hunk">
          <span className="changes-hunk-head">@@ {clock(hunk.at)}</span>
          {hunk.lines.map((line, n) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a hunk's lines never move.
            <span key={n} className="changes-line" data-sign={line.sign === " " ? undefined : line.sign}>
              {line.sign} {line.text}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

export function ChangesTab({
  conversation,
  host,
  files,
  index,
}: {
  conversation: string;
  host: CardHost;
  files: readonly ChangedFile[];
  index: EventIndex;
}) {
  const { request, workspace } = useStore();
  const summary = summaryOf(host);
  const picked = useConversationTabs(conversation).file;
  const open = files.find((file) => file.path === picked) ?? files[0];
  const idle = atRest(host);

  // Undo starts at the first turn still kept and undoable; the later ones go with it.
  const first = index.checkpointIds.find((id) => !index.undone.has(id) && summary.undoable.includes(id));
  const [confirming, setConfirming] = useState(false);
  const undo = useAction(
    (checkpointId: string) =>
      request(
        host.kind === "run"
          ? { type: "run_undo", runId: host.run.id, checkpointId }
          : { type: "chat_undo", chatId: host.chat.id, checkpointId },
      ),
    () => setConfirming(false),
  );

  // Commit is there when the conversation's folder is in one of the owner's projects.
  const cwd = summary.cwd;
  const project =
    workspace?.team.me.role === "owner"
      ? workspace.projects.find((entry) =>
          "projectId" in summary && summary.projectId
            ? entry.id === summary.projectId
            : !isAbsolute(relativeTo(entry.path, `${cwd}/`)),
        )
      : undefined;
  const [message, setMessage] = useState<string>();
  const [committed, setCommitted] = useState(false);
  // The project's branch at the foot, as the Git client reads it.
  const [branch, setBranch] = useState<string>();
  const projectId = project?.id;
  useEffect(() => {
    setBranch(undefined);
    if (!projectId) return;
    let live = true;
    void request({ type: "git_read", projectId, query: { kind: "overview" } }).then((ack) => {
      if (live && ack.ok && ack.git?.kind === "overview") setBranch(ack.git.head.branch);
    });
    return () => {
      live = false;
    };
  }, [projectId, request]);
  const commit = useAction(
    async (projectId: string, root: string, text: string) => {
      const paths = files
        .map((file) => relativeTo(root, isAbsolute(file.path) ? file.path : `${cwd}/${file.path}`))
        .filter((path) => !isAbsolute(path));
      for (const path of paths) {
        const staged = await request({ type: "project_git", projectId, change: { action: "stage", path } });
        if (!staged.ok) return staged;
      }
      return request({ type: "project_git", projectId, change: { action: "commit", message: text } });
    },
    () => {
      setMessage(undefined);
      setCommitted(true);
    },
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (project && message?.trim()) void commit.trigger(project.id, project.path, message.trim());
  };

  return (
    <div className="changes">
      <div className="changes-files">
        {files.map((file) => {
          const parts = file.path.split("/");
          const name = parts.pop() ?? file.path;
          const shown = file === open;
          return (
            <section key={file.path} className="changes-file">
              <button
                type="button"
                className="changes-row"
                aria-expanded={shown}
                title={file.path}
                onClick={() => pickChangedFile(conversation, file.path)}
              >
                {parts.length > 0 && <span className="changes-dir">{parts.join("/")}/</span>}
                <span className="changes-name">{name}</span>
                <span className="changes-counts">
                  {file.added > 0 && <span className="turn-add">+{file.added}</span>}
                  {file.removed > 0 && <span className="turn-del">−{file.removed}</span>}
                </span>
              </button>
              {shown && <FileDiff file={file} />}
            </section>
          );
        })}
      </div>
      {confirming && first && (
        <div className="changes-confirm approval-actions">
          <span>
            {t("Put every file this conversation changed back as it was? Edits made since are lost.")}
          </span>
          <button
            type="button"
            className="button button-primary button-small"
            disabled={undo.busy || !idle}
            onClick={() => void undo.trigger(first)}
          >
            {t("Undo")}
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={undo.busy}
            onClick={() => setConfirming(false)}
          >
            {t("Cancel")}
          </button>
        </div>
      )}
      {project && message !== undefined && (
        <form className="changes-commit" onSubmit={submit}>
          <input
            className="input"
            aria-label={t("Commit message")}
            value={message}
            // biome-ignore lint/a11y/noAutofocus: the form opens from its own button to take the message.
            autoFocus
            onChange={(event) => setMessage(event.target.value)}
          />
          <button
            type="submit"
            className="button button-primary button-small"
            disabled={commit.busy || !message.trim()}
          >
            {t("Commit")}
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={commit.busy}
            onClick={() => setMessage(undefined)}
          >
            {t("Cancel")}
          </button>
        </form>
      )}
      {(undo.error ?? commit.error) && (
        <p className="inline-error changes-error" role="alert">
          {undo.error ?? commit.error}
        </p>
      )}
      <footer className="changes-bar">
        <span className="changes-where" title={cwd}>
          {committed ? (
            t("Committed")
          ) : branch ? (
            <>
              <BranchIcon />
              {branch}
            </>
          ) : (
            (project?.name ?? cwd.split(/[\\/]/).pop())
          )}
        </span>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={!first || !idle || confirming}
          title={
            !first
              ? t("Nothing left to undo")
              : idle
                ? undefined
                : t("Possible once the agent finishes its turn")
          }
          onClick={() => setConfirming(true)}
        >
          {t("Undo")}
        </button>
        {project && (
          <button
            type="button"
            className="button button-primary button-small"
            disabled={!idle || message !== undefined}
            title={idle ? undefined : t("Possible once the agent finishes its turn")}
            onClick={() => {
              setCommitted(false);
              setMessage(summary.title);
            }}
          >
            {t("Commit")}
          </button>
        )}
      </footer>
    </div>
  );
}
