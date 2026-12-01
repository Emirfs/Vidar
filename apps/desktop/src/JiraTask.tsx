/**
 * A Jira task's own parts of the task page: its one status control (Jira's transitions, plus the columns
 * cockpit keeps for itself), links to Jira and the AI comment draft in the header, and the issue as Jira has
 * it now (description and comments, read on open) with a comment composer. Jira owns these; the service
 * talks to Jira on each request.
 */
import type {
  JiraIssueDetail,
  JiraStatusCategory,
  StoredRunEvent,
  TaskJira,
  TaskRun,
  TaskStatus,
} from "@cockpit/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { locale, t } from "./i18n.tsx";
import { ChevronIcon } from "./icons.tsx";
import { pointBelow, useJiraMove, useTransitionEntries } from "./jira.tsx";
import { MarkdownText } from "./markdown.tsx";
import { type MenuEntry, useMenu } from "./menu.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { TASK_STATUS_LABEL, timeAgo, useAction } from "./ui.tsx";

/** The column each Jira status category puts a card in. */
const JIRA_COLUMN = { new: "todo", indeterminate: "in_progress", done: "done" } as const satisfies Record<
  JiraStatusCategory,
  TaskStatus
>;
/** Columns cockpit keeps for itself: a Jira task enters and leaves them without Jira knowing. */
const LOCAL_COLUMNS = ["backlog", "review"] as const satisfies readonly TaskStatus[];

/** The header buttons of a Jira task. Refusals go to `onError`, shown with the page's other errors. */
export function JiraTaskActions({
  taskId,
  jira,
  column,
  onError,
}: {
  taskId: string;
  jira: TaskJira;
  /** The card's column on the board, which may be one cockpit keeps (Backlog, Review). */
  column: TaskStatus;
  onError: (error: string | undefined) => void;
}) {
  const { request } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const entries = useTransitionEntries();
  const jiraMove = useJiraMove();
  const [busy, setBusy] = useState<"transitions" | "done" | "draft">();
  const jiraColumn = JIRA_COLUMN[jira.statusCategory];
  const local = column !== jiraColumn;

  /** Moves within cockpit only: into Backlog or Review, or back to the column Jira's status gives. */
  const localEntries = (at: { x: number; y: number }): MenuEntry[] => [
    ...LOCAL_COLUMNS.filter((c) => c !== column).map(
      (c): MenuEntry => ({
        label: t("{column} (cockpit only)", { column: t(TASK_STATUS_LABEL[c]) }),
        run: () =>
          void request({ type: "task_move", taskId, status: c }).then((ack) => {
            if (!ack.ok) onError(ack.error ?? t("The card could not move."));
          }),
      }),
    ),
    ...(local
      ? [
          {
            label: t("Back to {column} (as in Jira)", { column: t(TASK_STATUS_LABEL[jiraColumn]) }),
            run: () => void jiraMove(taskId, jiraColumn, at, onError),
          },
        ]
      : []),
  ];

  const status = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const at = pointBelow(event.currentTarget);
    onError(undefined);
    setBusy("transitions");
    const ack = await request({ type: "jira_transitions", taskId });
    setBusy(undefined);
    if (!ack.ok) onError(ack.error ?? t("Jira's transitions could not be read."));
    const jiraEntries = ack.ok ? entries(taskId, ack.transitions ?? [], onError) : [];
    // Jira's transitions first, then a separator and the columns cockpit keeps.
    menu.at(at, [
      ...(ack.ok && jiraEntries.length === 0
        ? [{ label: t("Jira allows no transition now"), run: () => {} }]
        : jiraEntries),
      null,
      ...localEntries(at),
    ]);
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
    if (!ack.ok) onError(ack.error ?? t("The comment draft could not start."));
    else if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
  };

  return (
    <>
      <button
        type="button"
        className="button button-secondary jira-status-button"
        aria-haspopup="menu"
        title={t("Move the card: Jira's transitions, or a column cockpit keeps for itself")}
        disabled={busy === "transitions"}
        onClick={(event) => void status(event)}
      >
        {local ? `${t(TASK_STATUS_LABEL[column])} · ${jira.status}` : jira.status}
        <ChevronIcon />
      </button>
      {jira.statusCategory !== "done" && (
        <button
          type="button"
          className="button button-secondary"
          disabled={busy === "done"}
          onClick={(event) => void markDone(event)}
        >
          {t("Mark done")}
        </button>
      )}
      <button
        type="button"
        className="button button-secondary"
        onClick={() => void request({ type: "open_external", url: jira.url })}
      >
        {t("Open in Jira")}
      </button>
      <button
        type="button"
        className="button button-secondary"
        disabled={busy === "draft"}
        title={t(
          "An agent reads the issue and the folder, then drafts a progress comment for you to approve",
        )}
        onClick={() => void draft()}
      >
        {busy === "draft" ? t("Starting…") : t("Draft a comment with AI")}
      </button>
    </>
  );
}

/**
 * How many `jira_comment` calls of these runs went through, from the runs' events: rises when an agent's
 * approved comment was posted. Live runs are loaded so their events arrive here.
 */
function usePostedAgentComments(runs: readonly TaskRun[]): number {
  const { events, openRun } = useStore();
  useEffect(() => {
    for (const run of runs) if (["starting", "working", "waiting"].includes(run.status)) openRun(run.runId);
  }, [runs, openRun]);
  let posted = 0;
  for (const run of runs) {
    const stored: readonly StoredRunEvent[] = events.get(run.runId) ?? [];
    const calls = new Set(
      stored.flatMap(({ event }) =>
        event.kind === "tool_call" && event.name === "jira_comment" ? [event.callId] : [],
      ),
    );
    for (const { event } of stored)
      if (event.kind === "tool_result" && event.ok && calls.has(event.callId)) posted++;
  }
  return posted;
}

/**
 * The issue as Jira has it now: read on open, again when a sync sees it change, after posting, and when an
 * agent's approved comment was posted by one of the task's runs.
 */
export function JiraIssuePanel({
  taskId,
  jira,
  runs,
  fallback,
}: {
  taskId: string;
  jira: TaskJira;
  /** The task's runs: a comment drafted by one of them is read back once it is posted. */
  runs: readonly TaskRun[];
  /** The description from the last sync, shown until Jira answers. */
  fallback: string;
}) {
  const { request } = useStore();
  const [issue, setIssue] = useState<JiraIssueDetail>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [text, setText] = useState("");
  const agentComments = usePostedAgentComments(runs);
  const seenAgentComments = useRef(agentComments);

  const load = useCallback(async () => {
    setLoading(true);
    const ack = await request({ type: "jira_issue", taskId });
    setLoading(false);
    if (ack.ok && ack.jiraIssue) {
      setIssue(ack.jiraIssue);
      setError(undefined);
    } else setError(ack.error ?? t("The issue could not be read from Jira."));
  }, [request, taskId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `jira.updated` re-reads the issue when a sync saw it change.
  useEffect(() => {
    void load();
  }, [load, jira.updated]);

  // Only a rise: events of a run loaded later count comments that were already read.
  useEffect(() => {
    if (agentComments > seenAgentComments.current) void load();
    seenAgentComments.current = agentComments;
  }, [agentComments, load]);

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
            {t("Description")}
          </h2>
          {loading && <span className="muted">{t("Reading Jira…")}</span>}
        </div>
        {error && (
          <p className="inline-error" role="alert">
            {error}{" "}
            <button type="button" className="link-button" onClick={() => void load()}>
              {t("Try again")}
            </button>
          </p>
        )}
        {description ? (
          <MarkdownText text={description} />
        ) : (
          <p className="muted empty-line">{t("No description.")}</p>
        )}
      </section>

      <section className="panel" aria-labelledby="jira-comments-title">
        <div className="panel-head">
          <h2 className="panel-title" id="jira-comments-title">
            {t("Comments")}
          </h2>
          {issue && <span className="num muted">{issue.comments.length}</span>}
        </div>
        {!issue ? (
          <p className="muted empty-line">
            {loading ? t("Reading the comments…") : t("The comments could not be read.")}
          </p>
        ) : issue.comments.length === 0 ? (
          <p className="muted empty-line">{t("No comments yet.")}</p>
        ) : (
          <ul className="jira-comments">
            {issue.comments.map((comment) => (
              <li key={comment.id} className="jira-comment">
                <p className="jira-comment-head">
                  <strong>{comment.author}</strong>
                  {comment.mine && <span className="task-label">{t("you")}</span>}
                  <span className="muted" title={new Date(comment.created).toLocaleString(locale())}>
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
            aria-label={t("Comment on {key}", { key: jira.key })}
            placeholder={t("Comment on {key} (Markdown)", { key: jira.key })}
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
              {post.busy ? t("Posting…") : t("Post")}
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
