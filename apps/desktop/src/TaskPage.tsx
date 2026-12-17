/**
 * One task: what it asks, where and with which engine, its column, the runs started for it and the results
 * they left in the inbox. Start runs it (again); the run opens beside the task. A Jira task also shows its
 * issue as Jira has it now, with its comments, status transitions and links to Jira.
 */
import { TaskStatus } from "@vidar/protocol";
import { useState } from "react";
import { taskPlace } from "./BoardPage.tsx";
import { locale, t } from "./i18n.tsx";
import { JiraIssuePanel, JiraTaskActions } from "./JiraTask.tsx";
import { JiraKey } from "./jira.tsx";
import { useNav } from "./nav.tsx";
import { TaskRoute } from "./PeerTask.tsx";
import { matchesQuery, Picker } from "./Picker.tsx";
import { RetroFindingPanel } from "./RetroPanels.tsx";
import { useStore } from "./store.tsx";
import { FindingPanel } from "./TesterPanels.tsx";
import {
  ENGINE_LABEL,
  folderLabel,
  formatCost,
  machineName,
  PRIORITY_LABEL,
  StatusPill,
  TASK_STATUS_LABEL,
  timeAgo,
  useAction,
} from "./ui.tsx";

export function TaskPage({ taskId }: { taskId: string }) {
  const { workspace, request } = useStore();
  const { open, go, editTask } = useNav();
  const [jiraError, setJiraError] = useState<string>();
  const view = workspace?.tasks.find((t) => t.task.id === taskId);
  const start = useAction(
    () => request({ type: "task_start", taskId }),
    (ack) => {
      if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
    },
  );
  const move = useAction((status: TaskStatus) => request({ type: "task_move", taskId, status }));
  const remove = useAction(
    () => request({ type: "task_remove", taskId }),
    () => go({ page: "board" }),
  );

  if (!workspace) return null;
  if (!view)
    return (
      <div className="canvas-inner">
        <div className="empty">
          <strong>{t("This task no longer exists.")}</strong>
          <span className="muted">{t("It was deleted. Its runs are still in the run list.")}</span>
          <div>
            <button type="button" className="button button-secondary" onClick={() => go({ page: "board" })}>
              {t("Open the board")}
            </button>
          </div>
        </div>
      </div>
    );

  const { task, jira } = view;
  const schedule = workspace.schedules.find((s) => s.schedule.id === view.scheduleId)?.schedule;
  const account = workspace.accounts.find((a) => a.id === task.accountId);
  const results = workspace.inbox.filter((item) => item.taskId === taskId && item.kind === "task");
  const working = view.runs.some((r) => ["starting", "working", "waiting"].includes(r.status));
  const error = start.error ?? move.error ?? remove.error ?? jiraError;

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          {jira && <JiraKey jira={jira} status />}
          {/* Its own words, not a page's name: it keeps the plain face (`.task-title`). */}
          <h1 className="task-title">{task.title}</h1>
          <p className="title-line">
            {t(ENGINE_LABEL[task.engine])}
            {task.model ? ` · ${task.model}` : ""}
            {account ? ` · ${account.label}` : ""} · {taskPlace(view, workspace)}
            {view.costUsd > 0 ? ` · ${formatCost(view)}` : ""}
          </p>
        </div>
        <div className="title-actions">
          {jira ? (
            <JiraTaskActions taskId={taskId} jira={jira} column={task.status} onError={setJiraError} />
          ) : (
            <Picker
              label={t("Column")}
              chip={t(TASK_STATUS_LABEL[task.status])}
              chipTitle={t("Move the card to another column")}
              placeholder={t("Search columns")}
              current={task.status}
              options={(query) =>
                TaskStatus.options
                  .filter((s) => matchesQuery(t(TASK_STATUS_LABEL[s]), query))
                  .map((s) => ({
                    id: s,
                    label: t(TASK_STATUS_LABEL[s]),
                    group: t("Column"),
                    disabled: move.busy,
                  }))
              }
              onPick={(option) => void move.trigger(TaskStatus.parse(option.id))}
            />
          )}
          <button type="button" className="button button-secondary" onClick={() => editTask(task)}>
            {t("Edit")}
          </button>
          <button
            type="button"
            className="button button-secondary"
            disabled={remove.busy}
            onClick={() => void remove.trigger()}
          >
            {t("Delete")}
          </button>
          {/* A finding's card is started by approving its fix, on a branch of its own (ADR 0042, ADR 0050). */}
          {!task.findingId && !task.retroFindingId && (
            <button
              type="button"
              className="button button-primary"
              disabled={start.busy || working}
              title={working ? t("Its run is still working") : undefined}
              onClick={() => void start.trigger()}
            >
              {view.runs.length > 0 ? t("Start again") : t("Start")}
            </button>
          )}
        </div>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {jira && !jira.inScope && (
        <p className="warning-note" role="note">
          {t(
            "{key} is no longer in the sync scope: it is assigned to someone else now, or was done more than 14 days ago. The task stays until you delete it.",
            { key: jira.key },
          )}
        </p>
      )}

      <section className="panel">
        <dl className="details">
          {jira && (
            <>
              <dt>{t("Folder")}</dt>
              <dd>
                <span className="num">{folderLabel(task.cwd ?? "~", workspace.homeDir)}</span>{" "}
                <button type="button" className="link-button" onClick={() => editTask(task)}>
                  {t("Change")}
                </button>
                <span className="field-hint jira-folder-hint">
                  {t("The repository the agent works in when you start the task or draft a comment.")}
                </span>
              </dd>
              <dt>Jira</dt>
              <dd>
                {jira.issueType}
                {jira.priority ? ` · ${t("{priority} priority", { priority: jira.priority })}` : ""}
                {jira.assignee ? ` · ${t("assigned to {name}", { name: jira.assignee })}` : ""}
                <span className="muted" title={new Date(jira.updated).toLocaleString(locale())}>
                  {" "}
                  · {t("updated {time}", { time: timeAgo(jira.updated) })}
                </span>
              </dd>
            </>
          )}
          {task.origin && (
            <>
              <dt>{t("Handed over")}</dt>
              <dd>
                <TaskRoute
                  origin={task.origin}
                  target={task.machineId ? machineName(task.machineId, workspace) : t("this computer")}
                />
                <span className="muted num"> · {t("Task {id}", { id: task.id })}</span>
              </dd>
            </>
          )}
          <dt>{t("Priority")}</dt>
          <dd>{t(PRIORITY_LABEL[task.priority])}</dd>
          <dt>{t("Labels")}</dt>
          <dd>{task.labels.length > 0 ? task.labels.join(", ") : t("None")}</dd>
          <dt>{t("Created")}</dt>
          <dd title={new Date(view.createdAt).toLocaleString(locale())}>
            {timeAgo(view.createdAt)}
            {schedule ? ` ${t("by the schedule {name}", { name: schedule.name })}` : ""}
          </dd>
        </dl>
        {/* A finding's card shows its finding below; its description is for the fix run. */}
        {!jira && !task.findingId && !task.retroFindingId && (
          <p className="task-description">
            {task.description || <span className="muted">{t("No description.")}</span>}
          </p>
        )}
      </section>

      {task.findingId && <FindingPanel findingId={task.findingId} />}
      {task.retroFindingId && <RetroFindingPanel findingId={task.retroFindingId} />}

      {jira && <JiraIssuePanel taskId={taskId} jira={jira} runs={view.runs} fallback={task.description} />}

      <section className="panel" aria-label={t("Results")}>
        <div className="panel-head">
          <h2 className="panel-title">{t("Results")}</h2>
        </div>
        {results.length === 0 ? (
          <p className="muted empty-line">
            {view.runs.length > 0
              ? t("No result yet.")
              : task.findingId
                ? workspace.findings?.find((f) => f.id === task.findingId)?.state !== "open"
                  ? t("No result yet.")
                  : t("Approve the fix: when its run's turn ends, the result lands here and in the inbox.")
                : task.retroFindingId
                  ? workspace.retroFindings?.find((f) => f.id === task.retroFindingId)?.state !== "open"
                    ? t("No result yet.")
                    : t(
                        "Decide the finding above: an approved code fix's result lands here and in the inbox.",
                      )
                  : t("Start the task: when its run's turn ends, the result lands here and in the inbox.")}
          </p>
        ) : (
          <ul className="inbox-list">
            {results.map((item) => (
              <li key={item.id} className="task-result" data-tone={item.tone}>
                <strong>{item.title}</strong>
                <span className="muted"> · {timeAgo(item.at)}</span>
                {item.detail && <p className="inbox-detail">{item.detail}</p>}
                {item.files && <p className="inbox-files num">{item.files.join(", ")}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-label={t("Runs")}>
        <div className="panel-head">
          <h2 className="panel-title">{t("Runs")}</h2>
        </div>
        {view.runs.length === 0 ? (
          <p className="muted empty-line">{t("Not started yet.")}</p>
        ) : (
          <ul className="run-list">
            {view.runs.map((run) => (
              <li key={run.runId} className="run-row">
                <button
                  type="button"
                  className="run-row-main"
                  onClick={(event) => open({ page: "run", runId: run.runId }, event)}
                >
                  <StatusPill status={run.status} />
                  <span className="run-row-text">
                    <span className="run-meta">{t("Started {time}", { time: timeAgo(run.startedAt) })}</span>
                  </span>
                  <span className="run-row-side num">{formatCost(run)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
