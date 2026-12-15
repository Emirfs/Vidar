/**
 * A Jira task's own parts of the task page and the Jira board's side panel: its one status control (Jira's
 * transitions, plus the columns Vidar keeps for itself), links to Jira and the AI comment, the issue as Jira
 * has it now (description and comments, read on open) with a comment composer, what was written to it
 * through Vidar with a way back, the approvals waiting on it (with "Ask before writing to Jira" on), and its
 * assignment (folder, repository, and the agent working on it). Jira owns the issue; the assignment is
 * Vidar's and never reaches Jira.
 */
import type {
  JiraAction,
  JiraHandoff,
  JiraIssueDetail,
  JiraStatusCategory,
  StoredRunEvent,
  TaskJira,
  TaskRun,
  TaskStatus,
  TaskView,
} from "@vidar/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApprovalButtons } from "./ApprovalButtons.tsx";
import { STATE_LABEL } from "./BotsPage.tsx";
import { FolderInput } from "./FolderInput.tsx";
import { locale, msg, t } from "./i18n.tsx";
import { BotIcon, ChatIcon, ChevronIcon } from "./icons.tsx";
import { JIRA_WRITE_TOOLS, pointBelow, useJiraMove, useTransitionEntries } from "./jira.tsx";
import { issueApprovals } from "./jiraBoard.ts";
import { MarkdownText } from "./markdown.tsx";
import { type MenuEntry, useMenu } from "./menu.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { ENGINE_LABEL, folderLabel, STATUS_LABEL, TASK_STATUS_LABEL, timeAgo, useAction } from "./ui.tsx";

/** The column each Jira status category puts a card in. */
const JIRA_COLUMN = { new: "todo", indeterminate: "in_progress", done: "done" } as const satisfies Record<
  JiraStatusCategory,
  TaskStatus
>;
/** Columns Vidar keeps for itself: a Jira task enters and leaves them without Jira knowing. */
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
  /** The card's column on the board, which may be one Vidar keeps (Backlog, Review). */
  column: TaskStatus;
  onError: (error: string | undefined) => void;
}) {
  const { request, workspace } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const entries = useTransitionEntries();
  const jiraMove = useJiraMove();
  const [busy, setBusy] = useState<"transitions" | "done" | "draft">();
  const jiraColumn = JIRA_COLUMN[jira.statusCategory];
  const local = column !== jiraColumn;

  /** Moves within Vidar only: into Backlog or Review, or back to the column Jira's status gives. */
  const localEntries = (at: { x: number; y: number }): MenuEntry[] => [
    ...LOCAL_COLUMNS.filter((c) => c !== column).map(
      (c): MenuEntry => ({
        label: t("{column} (Vidar only)", { column: t(TASK_STATUS_LABEL[c]) }),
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
    const jiraEntries = ack.ok ? entries({ taskId }, ack.transitions ?? [], onError) : [];
    // Jira's transitions first, then a separator and the columns Vidar keeps.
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
    if (!ack.ok) onError(ack.error ?? t("The AI comment could not start."));
    else if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
  };
  const asks = workspace?.jira.ask === true;

  return (
    <>
      <button
        type="button"
        className="button button-secondary jira-status-button"
        aria-haspopup="menu"
        title={t("Move the card: Jira's transitions, or a column Vidar keeps for itself")}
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
        title={
          asks
            ? t("An agent reads the issue and the folder, then drafts a progress comment for you to approve")
            : t(
                "An agent reads the issue and the folder, then posts a short progress comment; you can take it back on the issue",
              )
        }
        onClick={() => void draft()}
      >
        {busy === "draft" ? t("Starting…") : t("Comment with AI")}
      </button>
    </>
  );
}

/** The agent an issue was handed to, as a small badge: who, and what it does now (or that it is gone). */
export function HandoffBadge({ agent }: { agent: JiraHandoff }) {
  const name = agent.kind === "bot" ? agent.name : agent.title || t("Chat");
  const state = agent.gone
    ? t("gone")
    : agent.kind === "bot"
      ? agent.state && t(STATE_LABEL[agent.state])
      : agent.status && t(STATUS_LABEL[agent.status]);
  return (
    <span
      className="jira-handoff"
      data-gone={agent.gone || undefined}
      title={agent.kind === "bot" ? t("Handed to a bot") : t("Handed to a chat")}
    >
      {agent.kind === "bot" ? <BotIcon /> : <ChatIcon />}
      <span className="jira-handoff-name">{name}</span>
      {state && <span className="muted jira-handoff-state">· {state}</span>}
    </span>
  );
}

/**
 * What waits for the owner on this issue: the approvals of the task's runs, and those of the bot or chat it
 * was handed to that name it (a `jira_comment` draft shows its exact text). Answered here.
 */
export function JiraApprovals({ view }: { view: TaskView }) {
  const { workspace } = useStore();
  const { open } = useNav();
  const approvals = issueApprovals(view, workspace?.runs ?? []);
  return (
    <section className="panel" aria-labelledby="jira-approvals-title">
      <div className="panel-head">
        <h2 className="panel-title" id="jira-approvals-title">
          {t("Waiting for your approval")}
        </h2>
        {approvals.length > 0 && <span className="num muted">{approvals.length}</span>}
      </div>
      {approvals.length === 0 ? (
        <p className="muted empty-line">{t("Nothing waits for you on this issue.")}</p>
      ) : (
        <ul className="jira-approvals">
          {approvals.map((approval) => (
            <li key={`${approval.source}:${approval.approvalId}`} className="jira-approval">
              <p className="jira-approval-head">
                <strong>{approval.tool}</strong>
                <button
                  type="button"
                  className="link-button"
                  onClick={() =>
                    open(
                      approval.source === "run"
                        ? { page: "run", runId: approval.runId }
                        : { page: "chat", chatId: approval.chatId },
                      "right",
                    )
                  }
                >
                  {approval.source === "run" ? t("Open the run") : t("Open the chat")}
                </button>
              </p>
              <p className="jira-approval-text">{approval.summary}</p>
              <ApprovalButtons
                answer={(allow) =>
                  approval.source === "run"
                    ? { type: "run_answer", runId: approval.runId, approvalId: approval.approvalId, allow }
                    : { type: "chat_answer", chatId: approval.chatId, approvalId: approval.approvalId, allow }
                }
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Who works on the issue and where: its folder and GitHub repository, then the agent: a new session on the
 * task's engine and model, or a hand-off to a bot or to one of your open chats. Each gets the issue's brief.
 */
export function JiraAssignmentPanel({ view }: { view: TaskView }) {
  const { workspace, request } = useStore();
  const { open, editTask } = useNav();
  const { task } = view;
  const storedFolder = task.cwd ? folderLabel(task.cwd, workspace?.homeDir) : "";
  const storedRepo = view.jiraAssignment?.repo ?? "";
  const [folder, setFolder] = useState(storedFolder);
  const [repo, setRepo] = useState(storedRepo);
  useEffect(() => setFolder(storedFolder), [storedFolder]);
  useEffect(() => setRepo(storedRepo), [storedRepo]);
  const [warning, setWarning] = useState<string>();
  const [botId, setBotId] = useState("");
  const [chatId, setChatId] = useState("");
  const typedFolder = folder.trim();
  const typedRepo = repo.trim();
  const changed = typedFolder !== storedFolder || typedRepo !== storedRepo;

  const save = useAction(
    () =>
      request({
        type: "jira_assign",
        taskId: task.id,
        ...(typedFolder === storedFolder ? {} : { folder: typedFolder || null }),
        ...(typedRepo === storedRepo ? {} : { repo: typedRepo || null }),
      }),
    (ack) => setWarning(ack.text),
  );
  const start = useAction(
    () => request({ type: "task_start", taskId: task.id }),
    (ack) => {
      if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
    },
  );
  const hand = useAction(
    (to: { botId: string } | { chatId: string }) => request({ type: "jira_hand", taskId: task.id, ...to }),
    () => {
      setBotId("");
      setChatId("");
    },
  );
  const unhand = useAction(() => request({ type: "jira_unhand", taskId: task.id }));

  const agent = view.jiraAssignment?.agent;
  const bots = workspace?.bots ?? [];
  const botChats = new Set(bots.flatMap((bot) => (bot.chatId ? [bot.chatId] : [])));
  const me = workspace?.team.me.userId;
  const chats = (workspace?.chats ?? []).filter((chat) => chat.ownerUserId === me && !botChats.has(chat.id));
  const latest = view.runs[0];

  return (
    <section className="panel" aria-labelledby="jira-assignment-title">
      <div className="panel-head">
        <h2 className="panel-title" id="jira-assignment-title">
          {t("Assignment")}
        </h2>
      </div>
      <p className="field-hint">
        {t("Kept in Vidar: Jira never sees it. Whoever gets the issue is sent its brief.")}
      </p>
      <form
        className="jira-assign-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && !save.busy) void save.trigger();
        }}
      >
        <div className="field">
          <span className="field-label" aria-hidden="true">
            {t("Folder")}
          </span>
          <FolderInput
            value={folder}
            onChange={setFolder}
            aria-label={t("Folder")}
            placeholder={t("Where the agent works")}
          />
        </div>
        <label className="field">
          <span className="field-label">{t("GitHub repository")}</span>
          <input
            value={repo}
            spellCheck={false}
            autoComplete="off"
            placeholder="owner/name"
            onChange={(event) => setRepo(event.target.value)}
          />
        </label>
        <div className="row-actions">
          <button type="submit" className="button button-secondary" disabled={!changed || save.busy}>
            {t("Save")}
          </button>
        </div>
        {warning && (
          <p className="field-hint jira-warning" role="status">
            {warning}
          </p>
        )}
        {save.error && (
          <p className="inline-error" role="alert">
            {save.error}
          </p>
        )}
      </form>

      <h3 className="jira-assign-subtitle">{t("Agent")}</h3>
      {agent ? (
        <p className="jira-agent-line">
          <HandoffBadge agent={agent} />
          {agent.handedAt && (
            <span className="muted" title={new Date(agent.handedAt).toLocaleString(locale())}>
              {timeAgo(agent.handedAt)}
            </span>
          )}
          {!agent.gone && (
            <button
              type="button"
              className="link-button"
              onClick={() =>
                open(
                  agent.kind === "bot"
                    ? { page: "bots", botId: agent.id }
                    : { page: "chat", chatId: agent.id },
                  "right",
                )
              }
            >
              {t("Open")}
            </button>
          )}
          <button
            type="button"
            className="link-button"
            disabled={unhand.busy}
            onClick={() => void unhand.trigger()}
          >
            {t("Take back")}
          </button>
        </p>
      ) : (
        <p className="muted">{latest ? t("A session of this task works on it.") : t("No agent yet")}</p>
      )}
      <div className="jira-assign-rows">
        <div className="jira-assign-row">
          <span className="jira-assign-label">{t("New session")}</span>
          <span className="jira-assign-value muted">
            {ENGINE_LABEL[task.engine]}
            {task.model ? ` · ${task.model}` : ""}
          </span>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => editTask(task)}
          >
            {t("Change…")}
          </button>
          <button
            type="button"
            className="button button-primary button-small"
            disabled={start.busy || task.botId !== undefined}
            title={task.botId !== undefined ? t("A bot has it: take it back first.") : undefined}
            onClick={() => void start.trigger()}
          >
            {start.busy ? t("Starting…") : t("Start")}
          </button>
        </div>
        <form
          className="jira-assign-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (botId) void hand.trigger({ botId });
          }}
        >
          <span className="jira-assign-label">{t("A bot")}</span>
          <select aria-label={t("Bot")} value={botId} onChange={(event) => setBotId(event.target.value)}>
            <option value="">{bots.length === 0 ? t("No bots yet") : t("Choose a bot…")}</option>
            {bots.map((bot) => (
              <option key={bot.id} value={bot.id}>
                @{bot.handle} · {bot.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="button button-secondary button-small"
            disabled={!botId || hand.busy}
          >
            {t("Hand over")}
          </button>
        </form>
        <form
          className="jira-assign-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (chatId) void hand.trigger({ chatId });
          }}
        >
          <span className="jira-assign-label">{t("An open chat")}</span>
          <select aria-label={t("Chat")} value={chatId} onChange={(event) => setChatId(event.target.value)}>
            <option value="">{chats.length === 0 ? t("No chats yet") : t("Choose a chat…")}</option>
            {chats.map((chat) => (
              <option key={chat.id} value={chat.id}>
                {chat.title}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="button button-secondary button-small"
            disabled={!chatId || hand.busy}
          >
            {t("Hand over")}
          </button>
        </form>
      </div>
      {(start.error ?? hand.error ?? unhand.error) && (
        <p className="inline-error" role="alert">
          {start.error ?? hand.error ?? unhand.error}
        </p>
      )}
    </section>
  );
}

/**
 * How many Jira writes of these runs went through, from the runs' events: rises when an agent commented,
 * moved, assigned or edited the issue. Live runs are loaded so their events arrive here.
 */
function useAgentJiraWrites(runs: readonly TaskRun[]): number {
  const { events, openRun } = useStore();
  useEffect(() => {
    for (const run of runs) if (["starting", "working", "waiting"].includes(run.status)) openRun(run.runId);
  }, [runs, openRun]);
  let posted = 0;
  for (const run of runs) {
    const stored: readonly StoredRunEvent[] = events.get(run.runId) ?? [];
    const calls = new Set(
      stored.flatMap(({ event }) =>
        event.kind === "tool_call" && JIRA_WRITE_TOOLS.has(event.name) ? [event.callId] : [],
      ),
    );
    for (const { event } of stored)
      if (event.kind === "tool_result" && event.ok && calls.has(event.callId)) posted++;
  }
  return posted;
}

/** An issue without a task has no runs. */
const NO_RUNS: readonly TaskRun[] = [];

/** What each kind of write says in the issue's log. */
const ACTION_LABEL: Record<JiraAction["kind"], string> = {
  comment: msg("Commented"),
  move: msg("Moved to {text}"),
  assign: msg("Assigned to {text}"),
  edit: msg("Changed {text}"),
};

/** The fields an edit names, in the user's words. */
const FIELD_LABEL: Record<string, string> = {
  summary: msg("summary"),
  description: msg("description"),
  priority: msg("priority"),
  labels: msg("labels"),
};

/** What taking each kind of write back does, as its button says. */
const UNDO_LABEL: Record<JiraAction["kind"], string> = {
  comment: msg("Delete comment"),
  move: msg("Move back"),
  assign: msg("Assign back"),
  edit: msg("Put back"),
};

/**
 * What was written to the issue through Vidar, by you or an agent, newest first: each with its way back
 * where Jira allows one (a comment deleted, a transition reversed, the assignee or old values put back).
 */
function JiraActions({ actions, onUndone }: { actions: readonly JiraAction[]; onUndone: () => void }) {
  const { request } = useStore();
  const { open } = useNav();
  const undo = useAction((actionId: number) => request({ type: "jira_undo", actionId }), onUndone);
  return (
    <section className="panel" aria-labelledby="jira-actions-title">
      <div className="panel-head">
        <h2 className="panel-title" id="jira-actions-title">
          {t("Written through Vidar")}
        </h2>
        {actions.length > 0 && <span className="num muted">{actions.length}</span>}
      </div>
      {actions.length === 0 ? (
        <p className="muted empty-line">{t("Nothing written to this issue through Vidar yet.")}</p>
      ) : (
        <ul className="jira-actions">
          {actions.map(({ runId, chatId, ...action }) => (
            <li key={action.id} className="jira-action" data-undone={action.undoneAt ? "true" : undefined}>
              <p className="jira-action-head">
                <strong>{action.by === "agent" ? t("An agent") : t("You")}</strong>
                <span>
                  {t(ACTION_LABEL[action.kind], {
                    text:
                      action.kind === "edit"
                        ? action.text
                            .split(", ")
                            .map((field) => (FIELD_LABEL[field] ? t(FIELD_LABEL[field]) : field))
                            .join(", ")
                        : action.text,
                  })}
                </span>
                <span className="muted" title={new Date(action.at).toLocaleString(locale())}>
                  {timeAgo(action.at)}
                </span>
                {runId !== undefined && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => open({ page: "run", runId }, "right")}
                  >
                    {t("Open the run")}
                  </button>
                )}
                {chatId !== undefined && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => open({ page: "chat", chatId }, "right")}
                  >
                    {t("Open the chat")}
                  </button>
                )}
                {action.undoneAt ? (
                  <span className="task-label">{t("taken back")}</span>
                ) : (
                  action.undoable && (
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={undo.busy}
                      onClick={() => void undo.trigger(action.id)}
                    >
                      {t(UNDO_LABEL[action.kind])}
                    </button>
                  )
                )}
              </p>
              {action.kind === "comment" && <MarkdownText text={action.text} />}
            </li>
          ))}
        </ul>
      )}
      {undo.error && (
        <p className="inline-error" role="alert">
          {undo.error}
        </p>
      )}
    </section>
  );
}

/**
 * The issue as Jira has it now: read on open, again when a sync sees it change, after posting, and when an
 * agent of one of the task's runs wrote to it. Without `taskId` (a board issue that has no task) it is named
 * by its key.
 */
export function JiraIssuePanel({
  taskId,
  jira,
  runs = NO_RUNS,
  fallback = "",
}: {
  taskId?: string;
  jira: Pick<TaskJira, "key" | "updated" | "issueType" | "priority" | "assignee">;
  /** The task's runs: what one of them writes to the issue is read back once it is written. */
  runs?: readonly TaskRun[];
  /** The description from the last sync, shown until Jira answers. */
  fallback?: string;
}) {
  const { request } = useStore();
  const [issue, setIssue] = useState<JiraIssueDetail>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [text, setText] = useState("");
  const agentWrites = useAgentJiraWrites(runs);
  const seenAgentWrites = useRef(agentWrites);

  const key = jira.key;
  const load = useCallback(async () => {
    setLoading(true);
    const ack = await request({ type: "jira_issue", ...(taskId ? { taskId } : { key }) });
    setLoading(false);
    if (ack.ok && ack.jiraIssue) {
      setIssue(ack.jiraIssue);
      setError(undefined);
    } else setError(ack.error ?? t("The issue could not be read from Jira."));
  }, [request, taskId, key]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `jira.updated` re-reads the issue when a sync saw it change.
  useEffect(() => {
    void load();
  }, [load, jira.updated]);

  // Only a rise: events of a run loaded later count writes that were already read.
  useEffect(() => {
    if (agentWrites > seenAgentWrites.current) void load();
    seenAgentWrites.current = agentWrites;
  }, [agentWrites, load]);

  const post = useAction(
    () => request({ type: "jira_comment", ...(taskId ? { taskId } : { key }), text: text.trim() }),
    () => {
      setText("");
      void load();
    },
  );
  const submit = () => {
    if (text.trim() && !post.busy) void post.trigger();
  };
  const description = issue?.description ?? fallback;
  const assignee = issue ? issue.assignee : jira.assignee;

  return (
    <>
      <section className="panel" aria-labelledby="jira-description-title">
        <div className="panel-head">
          <h2 className="panel-title" id="jira-description-title">
            {t("Description")}
          </h2>
          {loading && <span className="muted">{t("Reading Jira…")}</span>}
        </div>
        <p className="jira-issue-meta muted">
          {[
            issue?.issueType ?? jira.issueType,
            issue ? issue.priority : jira.priority,
            assignee ? t("assigned to {name}", { name: assignee }) : t("unassigned"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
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

      {issue && <JiraActions actions={issue.actions} onUndone={() => void load()} />}
    </>
  );
}
