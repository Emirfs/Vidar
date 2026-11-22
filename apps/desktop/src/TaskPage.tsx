/**
 * One task: what it asks, where and with which engine, its column, the runs started for it and the results
 * they left in the inbox. Start runs it (again); the run opens beside the task.
 */
import { TaskStatus } from "@cockpit/protocol";
import { taskPlace } from "./BoardPage.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import {
  ENGINE_LABEL,
  formatCost,
  PRIORITY_LABEL,
  StatusPill,
  TASK_STATUS_LABEL,
  timeAgo,
  useAction,
} from "./ui.tsx";

export function TaskPage({ taskId }: { taskId: string }) {
  const { workspace, request } = useStore();
  const { open, go, editTask } = useNav();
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
          <strong>This task no longer exists.</strong>
          <span className="muted">It was deleted. Its runs are still in the run list.</span>
          <div>
            <button type="button" className="button button-secondary" onClick={() => go({ page: "board" })}>
              Open the board
            </button>
          </div>
        </div>
      </div>
    );

  const { task } = view;
  const schedule = workspace.schedules.find((s) => s.schedule.id === view.scheduleId)?.schedule;
  const account = workspace.accounts.find((a) => a.id === task.accountId);
  const results = workspace.inbox.filter((item) => item.taskId === taskId && item.kind === "task");
  const working = view.runs.some((r) => ["starting", "working", "waiting"].includes(r.status));
  const error = start.error ?? move.error ?? remove.error;

  return (
    <div className="canvas-inner">
      <div className="title-row">
        <div>
          <h1>{task.title}</h1>
          <p className="title-line">
            {ENGINE_LABEL[task.engine]}
            {task.model ? ` · ${task.model}` : ""}
            {account ? ` · ${account.label}` : ""} · {taskPlace(view, workspace)}
            {view.costUsd > 0 ? ` · ${formatCost(view)}` : ""}
          </p>
        </div>
        <div className="title-actions">
          <select
            aria-label="Column"
            value={task.status}
            disabled={move.busy}
            onChange={(event) => void move.trigger(event.target.value as TaskStatus)}
          >
            {TaskStatus.options.map((s) => (
              <option key={s} value={s}>
                {TASK_STATUS_LABEL[s]}
              </option>
            ))}
          </select>
          <button type="button" className="button button-secondary" onClick={() => editTask(task)}>
            Edit
          </button>
          <button
            type="button"
            className="button button-secondary"
            disabled={remove.busy}
            onClick={() => void remove.trigger()}
          >
            Delete
          </button>
          <button
            type="button"
            className="button button-primary"
            disabled={start.busy || working}
            title={working ? "Its run is still working" : undefined}
            onClick={() => void start.trigger()}
          >
            {view.runs.length > 0 ? "Start again" : "Start"}
          </button>
        </div>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}

      <section className="panel">
        <dl className="details">
          <dt>Priority</dt>
          <dd>{PRIORITY_LABEL[task.priority]}</dd>
          <dt>Labels</dt>
          <dd>{task.labels.length > 0 ? task.labels.join(", ") : "None"}</dd>
          <dt>Created</dt>
          <dd title={new Date(view.createdAt).toLocaleString()}>
            {timeAgo(view.createdAt)}
            {schedule ? ` by the schedule "${schedule.name}"` : ""}
          </dd>
        </dl>
        <p className="task-description">
          {task.description || <span className="muted">No description.</span>}
        </p>
      </section>

      <section className="panel" aria-label="Results">
        <div className="panel-head">
          <h2 className="panel-title">Results</h2>
        </div>
        {results.length === 0 ? (
          <p className="muted empty-line">
            {view.runs.length === 0
              ? "Start the task: when its run's turn ends, the result lands here and in the inbox."
              : "No result yet."}
          </p>
        ) : (
          <ul className="inbox-list">
            {results.map((item) => (
              <li key={item.id} className="task-result" data-tone={item.tone}>
                <strong>{item.title}</strong>
                <span className="muted"> · {timeAgo(item.at)}</span>
                {item.detail && <p className="inbox-detail">{item.detail}</p>}
                {item.files && <p className="inbox-files mono">{item.files.join(", ")}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-label="Runs">
        <div className="panel-head">
          <h2 className="panel-title">Runs</h2>
        </div>
        {view.runs.length === 0 ? (
          <p className="muted empty-line">Not started yet.</p>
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
                    <span className="run-meta">Started {timeAgo(run.startedAt)}</span>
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
