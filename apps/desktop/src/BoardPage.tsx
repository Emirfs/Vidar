/**
 * The board: every task in its column (Backlog, Todo, In progress, Review, Done). Drag a card to another
 * column, or right-click it for the same moves; click it to open the task. Filters narrow the board to a
 * project, a label or an engine. Starting a task moves it to In progress; when its run's turn ends it moves
 * to Review by itself.
 */
import { type TaskPriority, TaskStatus, type TaskView, type WorkspaceState } from "@cockpit/protocol";
import { useState } from "react";
import { EditIcon, PlusIcon, RunsIcon, TrashIcon } from "./icons.tsx";
import { type MenuEntry, useMenu } from "./menu.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import {
  ENGINE_LABEL,
  folderLabel,
  formatCost,
  isTeam,
  machineName,
  PRIORITY_LABEL,
  ScopeFilter,
  STATUS_LABEL,
  StatusMark,
  TASK_STATUS_LABEL,
  userName,
  useScope,
} from "./ui.tsx";

/** What a dragged card carries: its task id. */
const TASK_TYPE = "application/x-cockpit-task";

const PRIORITY_RANK: Record<TaskPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/**
 * Where a task works: its project's name when its folder belongs to one, else the folder, prefixed with the
 * machine when it runs on a second PC.
 */
export function taskPlace(view: TaskView, workspace: WorkspaceState | undefined): string {
  const { machineId, cwd } = view.task;
  if (machineId !== undefined) {
    const home = workspace?.machines.list.find((m) => m.id === machineId)?.info?.homeDir;
    return `${machineName(machineId, workspace)}: ${cwd ? folderLabel(cwd, home) : "~"}`;
  }
  const project = workspace?.projects.find((p) => p.id === view.projectId);
  return project?.name ?? folderLabel(cwd ?? workspace?.homeDir ?? "~", workspace?.homeDir);
}

/** Right-click entries of a task: open, start, edit, move to another column, delete. */
export function useTaskMenu() {
  const { request } = useStore();
  const { open, editTask } = useNav();
  return (view: TaskView, onError: (error: string) => void): MenuEntry[] => {
    const { task } = view;
    const report = (ack: { ok: boolean; error?: string }) => {
      if (!ack.ok) onError(ack.error ?? "The request failed.");
    };
    return [
      { label: "Open task", run: () => open({ page: "task", taskId: task.id }) },
      {
        label: view.runs.length > 0 ? "Start again" : "Start",
        icon: <RunsIcon />,
        run: () =>
          void request({ type: "task_start", taskId: task.id }).then((ack) => {
            report(ack);
            if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
          }),
      },
      { label: "Edit…", icon: <EditIcon />, run: () => editTask(task) },
      null,
      ...TaskStatus.options
        .filter((status) => status !== task.status)
        .map((status) => ({
          label: `Move to ${TASK_STATUS_LABEL[status]}`,
          run: () => void request({ type: "task_move", taskId: task.id, status }).then(report),
        })),
      null,
      {
        label: "Delete task",
        icon: <TrashIcon />,
        danger: true,
        run: () => void request({ type: "task_remove", taskId: task.id }).then(report),
      },
    ];
  };
}

function TaskCard({ view, onError }: { view: TaskView; onError: (error: string) => void }) {
  const { workspace } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const entries = useTaskMenu();
  const { task } = view;
  const latest = view.runs[0];
  return (
    <li>
      <button
        type="button"
        className="task-card"
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(TASK_TYPE, task.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        onClick={(event) => open({ page: "task", taskId: task.id }, event)}
        onContextMenu={menu.onContextMenu(entries(view, onError))}
      >
        <span className="task-card-title">{task.title}</span>
        <span className="task-card-meta">
          {ENGINE_LABEL[task.engine]}
          {task.model ? ` · ${task.model}` : ""} · {taskPlace(view, workspace)}
        </span>
        <span className="task-card-foot">
          {latest ? (
            <span className="task-card-run" data-status={latest.status}>
              <StatusMark status={latest.status} />
              {STATUS_LABEL[latest.status]}
            </span>
          ) : (
            <span className="muted">Not started</span>
          )}
          {view.costUsd > 0 && <span className="num muted">{formatCost(view)}</span>}
          {(task.priority === "urgent" || task.priority === "high") && (
            <span className={`pill ${task.priority === "urgent" ? "pill-negative" : "pill-warning"}`}>
              {PRIORITY_LABEL[task.priority]}
            </span>
          )}
          {task.labels.map((label) => (
            <span key={label} className="task-label">
              {label}
            </span>
          ))}
          {isTeam(workspace) && task.assigneeId && (
            <span className="task-label" title="Assignee">
              → {userName(task.assigneeId, workspace)}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

export function BoardPage() {
  const { workspace, request } = useStore();
  const { editTask } = useNav();
  const [project, setProject] = useState("");
  const [label, setLabel] = useState("");
  const [engine, setEngine] = useState("");
  const [scope, setScope] = useScope("board");
  /** The column a card is dragged over. */
  const [over, setOver] = useState<TaskStatus>();
  /** Moves sent but not yet in the state, so a dropped card does not jump back meanwhile. */
  const [moved, setMoved] = useState<Record<string, TaskStatus>>({});
  const [error, setError] = useState<string>();

  const tasks = workspace?.tasks ?? [];
  const me = workspace?.team.me.userId;
  const labels = [...new Set(tasks.flatMap((t) => t.task.labels))].sort((a, b) => a.localeCompare(b));
  const shown = tasks
    .filter(
      (t) =>
        (!project || t.projectId === project) &&
        (!label || t.task.labels.includes(label)) &&
        (!engine || t.task.engine === engine) &&
        (scope === "all" || !isTeam(workspace) || t.ownerUserId === me || t.task.assigneeId === me),
    )
    .sort(
      (a, b) =>
        PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[b.task.priority] ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  const statusOf = (view: TaskView) => moved[view.task.id] ?? view.task.status;

  const drop = (taskId: string, status: TaskStatus) => {
    const view = tasks.find((t) => t.task.id === taskId);
    if (!view || statusOf(view) === status) return;
    setError(undefined);
    setMoved((current) => ({ ...current, [taskId]: status }));
    void request({ type: "task_move", taskId, status }).then((ack) => {
      setMoved(({ [taskId]: _done, ...rest }) => rest);
      if (!ack.ok) setError(ack.error ?? "The task could not be moved.");
    });
  };

  return (
    <div className="board-page">
      <div className="title-row">
        <div>
          <h1>Board</h1>
          <p className="title-line">
            {tasks.length === 0
              ? "Tasks for your agents: pick an engine and a folder, start it, review the result."
              : `${tasks.filter((t) => t.task.status === "review").length} to review · ${tasks.filter((t) => t.task.status === "in_progress").length} in progress`}
          </p>
        </div>
        <div className="title-actions">
          <ScopeFilter workspace={workspace} scope={scope} onChange={setScope} />
          <select aria-label="Project" value={project} onChange={(event) => setProject(event.target.value)}>
            <option value="">All projects</option>
            {(workspace?.projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select aria-label="Label" value={label} onChange={(event) => setLabel(event.target.value)}>
            <option value="">All labels</option>
            {labels.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
          <select aria-label="Engine" value={engine} onChange={(event) => setEngine(event.target.value)}>
            <option value="">All engines</option>
            {(workspace?.engines ?? []).map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
          {workspace?.team.me.role !== "viewer" && (
            <button type="button" className="button button-primary" onClick={() => editTask()}>
              New task
            </button>
          )}
        </div>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}

      <div className="board">
        {TaskStatus.options.map((status) => {
          const column = shown.filter((t) => statusOf(t) === status);
          return (
            <section
              key={status}
              className="board-column"
              aria-label={TASK_STATUS_LABEL[status]}
              data-over={over === status || undefined}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(TASK_TYPE)) return;
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = "move";
                setOver(status);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined);
              }}
              onDrop={(event) => {
                setOver(undefined);
                const taskId = event.dataTransfer.getData(TASK_TYPE);
                if (!taskId) return;
                event.preventDefault();
                event.stopPropagation();
                drop(taskId, status);
              }}
            >
              <header className="board-column-head">
                <span>{TASK_STATUS_LABEL[status]}</span>
                <span className="num muted">{column.length}</span>
                <button
                  type="button"
                  className="icon-button board-add"
                  aria-label={`New task in ${TASK_STATUS_LABEL[status]}`}
                  title={`New task in ${TASK_STATUS_LABEL[status]}`}
                  onClick={() => editTask(undefined, status)}
                >
                  <PlusIcon />
                </button>
              </header>
              <ul className="board-cards">
                {column.map((view) => (
                  <TaskCard key={view.task.id} view={view} onError={setError} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
