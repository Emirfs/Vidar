/**
 * A Jira task's own parts of the task page: its status and transitions, links to Jira and the AI comment
 * draft in the header, and the issue as Jira has it now (description and comments, read on open) with a
 * comment composer. Jira owns these; the service talks to Jira on each request.
 */
import type { JiraIssueDetail, TaskJira } from "@cockpit/protocol";
import { useCallback, useEffect, useState } from "react";
import { ChevronIcon } from "./icons.tsx";
import { pointBelow, useJiraMove, useTransitionEntries } from "./jira.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useMenu } from "./menu.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction } from "./ui.tsx";

/** The header buttons of a Jira task. Refusals go to `onError`, shown with the page's other errors. */
export function JiraTaskActions({
  taskId,
  jira,
  onError,
}: {
  taskId: string;
  jira: TaskJira;
  onError: (error: string | undefined) => void;
}) {
  const { request } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const entries = useTransitionEntries();
  const jiraMove = useJiraMove();
  const [busy, setBusy] = useState<"transitions" | "done" | "draft">();

  const transitions = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const at = pointBelow(event.currentTarget);
    onError(undefined);
    setBusy("transitions");
    const ack = await request({ type: "jira_transitions", taskId });
    setBusy(undefined);
    if (!ack.ok) onError(ack.error ?? "Jira's transitions could not be read.");
    else if (!ack.transitions?.length) onError("Jira allows no transition from this status now.");
    else menu.at(at, entries(taskId, ack.transitions, onError));
  };
  const markDone = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const at = pointBelow(event.currentTarget);
    onError(undefined);
    setBusy("done");
    await jiraMove(taskId, "done", at, onError);
    setBusy(undefined);
  };
  const draft = async () => {
    onError(undefined);
    setBusy("draft");
    const ack = await request({ type: "jira_draft_comment", taskId });
    setBusy(undefined);
    if (!ack.ok) onError(ack.error ?? "The comment draft could not start.");
    else if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
  };

  return (
    <>
      <button
        type="button"
        className="button button-secondary jira-status-button"
        aria-haspopup="menu"
        title="Move the issue in Jira"
        disabled={busy === "transitions"}
        onClick={(event) => void transitions(event)}
      >
        {jira.status}
        <ChevronIcon />
      </button>
      {jira.statusCategory !== "done" && (
        <button
          type="button"
          className="button button-secondary"
          disabled={busy === "done"}
          onClick={(event) => void markDone(event)}
        >
          Mark done
        </button>
      )}
      <button
        type="button"
        className="button button-secondary"
        onClick={() => void request({ type: "open_external", url: jira.url })}
      >
        Open in Jira
      </button>
      <button
        type="button"
        className="button button-secondary"
        disabled={busy === "draft"}
        title="An agent reads the issue and the folder, then drafts a progress comment for you to approve"
        onClick={() => void draft()}
      >
        {busy === "draft" ? "Starting…" : "Draft a comment with AI"}
      </button>
    </>
  );
}

/** The issue as Jira has it now: read on open, again when a sync sees it change and after posting. */
export function JiraIssuePanel({
  taskId,
  jira,
  fallback,
}: {
  taskId: string;
  jira: TaskJira;
  /** The description from the last sync, shown until Jira answers. */
  fallback: string;
}) {
  const { request } = useStore();
  const [issue, setIssue] = useState<JiraIssueDetail>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [text, setText] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    const ack = await request({ type: "jira_issue", taskId });
    setLoading(false);
    if (ack.ok && ack.jiraIssue) {
      setIssue(ack.jiraIssue);
      setError(undefined);
    } else setError(ack.error ?? "The issue could not be read from Jira.");
  }, [request, taskId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `jira.updated` re-reads the issue when a sync saw it change.
  useEffect(() => {
    void load();
  }, [load, jira.updated]);

  const post = useAction(
    () => request({ type: "jira_comment", taskId, text: text.trim() }),
    () => {
      setText("");
      void load();
    },
  );
  const submit = () => {
    if (text.trim() && !post.busy) void post.trigger();
  };
  const description = issue?.description ?? fallback;

  return (
    <>
      <section className="panel" aria-labelledby="jira-description-title">
        <div className="panel-head">
          <h2 className="panel-title" id="jira-description-title">
            Description
          </h2>
          {loading && <span className="muted">Reading Jira…</span>}
        </div>
        {error && (
          <p className="inline-error" role="alert">
            {error}{" "}
            <button type="button" className="link-button" onClick={() => void load()}>
              Try again
            </button>
          </p>
        )}
        {description ? (
          <MarkdownText text={description} />
        ) : (
          <p className="muted empty-line">No description.</p>
        )}
      </section>

      <section className="panel" aria-labelledby="jira-comments-title">
        <div className="panel-head">
          <h2 className="panel-title" id="jira-comments-title">
            Comments
          </h2>
          {issue && <span className="num muted">{issue.comments.length}</span>}
        </div>
        {!issue ? (
          <p className="muted empty-line">
            {loading ? "Reading the comments…" : "The comments could not be read."}
          </p>
        ) : issue.comments.length === 0 ? (
          <p className="muted empty-line">No comments yet.</p>
        ) : (
          <ul className="jira-comments">
            {issue.comments.map((comment) => (
              <li key={comment.id} className="jira-comment">
                <p className="jira-comment-head">
                  <strong>{comment.author}</strong>
                  {comment.mine && <span className="task-label">you</span>}
                  <span className="muted" title={new Date(comment.created).toLocaleString()}>
                    {timeAgo(comment.created)}
                  </span>
                </p>
                <MarkdownText text={comment.body} />
              </li>
            ))}
          </ul>
        )}
        <form
          className="jira-composer"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <textarea
            value={text}
            rows={3}
            aria-label={`Comment on ${jira.key}`}
            placeholder={`Comment on ${jira.key} (Markdown)`}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <div className="row-actions">
            <button type="submit" className="button button-primary" disabled={!text.trim() || post.busy}>
              {post.busy ? "Posting…" : "Post"}
            </button>
            {post.error && (
              <span className="inline-error" role="alert">
                {post.error}
              </span>
            )}
          </div>
        </form>
      </section>
    </>
  );
}
