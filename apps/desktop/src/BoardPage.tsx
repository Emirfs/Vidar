/**
 * The board: Vidar's own tasks, made by you or by the bots, in their columns (Backlog, Todo, In progress,
 * Review, Done). Jira's issues never appear here: they live on the Jira page, and nothing on this board
 * changes or deletes anything in Jira. Drag a card to another column, or right-click it for the same moves;
 * click it to open the task. Filters narrow the board to a project, a label or an engine. Starting a task
 * moves it to In progress; when its run's turn ends it moves to Review by itself. The owner picks cards with
 * their checkboxes (shift-click picks a range in a column) or clears a whole column from its menu, and
 * deletes them at once after one confirmation.
 */
import {
  type PaneView,
  type TaskPriority,
  TaskStatus,
  type TaskView,
  type WorkspaceState,
} from "@vidar/protocol";
import { useEffect, useState } from "react";
import { botHue, Face } from "./Face.tsx";
import { plural, t } from "./i18n.tsx";
import { EditIcon, MoreIcon, PlusIcon, RunsIcon, TrashIcon } from "./icons.tsx";
import { IconButton } from "./keys.tsx";
import { type MenuEntry, useMenu } from "./menu.tsx";
import { useNav } from "./nav.tsx";
import { TaskRoute } from "./PeerTask.tsx";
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
const TASK_TYPE = "application/x-vidar-task";

export const PRIORITY_RANK: Record<TaskPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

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

/** Right-click entries of a card: open, start, edit, move to another column, delete. */
function useTaskMenu() {
  const { request } = useStore();
  const { open, editTask } = useNav();
  return (view: TaskView, onError: (error: string) => void): MenuEntry[] => {
    const { task } = view;
    const report = (ack: { ok: boolean; error?: string }) => {
      if (!ack.ok) onError(ack.error ?? t("The request failed."));
    };
    return [
      { label: t("Open task"), run: () => open({ page: "task", taskId: task.id }) },
      {
        label: view.runs.length > 0 ? t("Start again") : t("Start"),
        icon: <RunsIcon />,
        run: () =>
          void request({ type: "task_start", taskId: task.id }).then((ack) => {
            report(ack);
            if (ack.createdId) open({ page: "run", runId: ack.createdId }, "right");
          }),
      },
      { label: t("Edit…"), icon: <EditIcon />, run: () => editTask(task) },
      null,
      ...TaskStatus.options
        .filter((status) => status !== task.status)
        .map((status) => ({
          label: t("Move to {status}", { status: t(TASK_STATUS_LABEL[status]) }),
          run: () => void request({ type: "task_move", taskId: task.id, status }).then(report),
        })),
      null,
      {
        label: t("Delete task"),
        icon: <TrashIcon />,
        danger: true,
        run: () => void request({ type: "task_remove", taskId: task.id }).then(report),
      },
    ];
  };
}

function TaskCard({
  view,
  onError,
  picked,
  onPick,
}: {
  view: TaskView;
  onError: (error: string) => void;
  /** Whether the card is in the selection; absent when this user may not delete in bulk. */
  picked?: boolean;
  onPick: (shift: boolean) => void;
}) {
  const { workspace } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const entries = useTaskMenu();
  const { task } = view;
  const latest = view.runs[0];
  return (
    <li className="task-card-item" data-picked={picked || undefined}>
      {picked !== undefined && (
        <input
          type="checkbox"
          className="task-card-pick"
          aria-label={t("Select {title}", { title: task.title })}
          checked={picked}
          onChange={() => undefined}
          onClick={(event) => onPick(event.shiftKey)}
        />
      )}
      <button
        type="button"
        className="task-card"
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(TASK_TYPE, task.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        onClick={(event) => open({ page: "task", taskId: task.id }, event)}
        onContextMenu={(event) => menu.onContextMenu(entries(view, onError))(event)}
      >
        <span className="task-card-title">{task.title}</span>
        <span className="task-card-meta">
          {t(ENGINE_LABEL[task.engine])}
          {task.model ? ` · ${task.model}` : ""} · {taskPlace(view, workspace)}
        </span>
        {task.origin && (
          <TaskRoute
            origin={task.origin}
            target={task.machineId ? machineName(task.machineId, workspace) : t("this computer")}
          />
        )}
        <span className="task-card-foot">
          {latest ? (
            <span className="task-card-run" data-status={latest.status}>
              <StatusMark status={latest.status} />
              {t(STATUS_LABEL[latest.status])}
            </span>
          ) : (
            // In progress, Review or Done without a run (moved there by hand): the column says the state.
            (task.status === "backlog" || task.status === "todo") && (
              <span className="muted">{t("Not started")}</span>
            )
          )}
          {view.costUsd > 0 && <span className="num muted">{formatCost(view)}</span>}
          {(task.priority === "urgent" || task.priority === "high") && (
            <span className={`pill ${task.priority === "urgent" ? "pill-negative" : "pill-warning"}`}>
              {t(PRIORITY_LABEL[task.priority])}
            </span>
          )}
          {task.labels.map((label) => (
            <span key={label} className="task-label">
              {label}
            </span>
          ))}
          {isTeam(workspace) && task.assigneeId && (
            <span className="task-label" title={t("Assignee")}>
              → {userName(task.assigneeId, workspace)}
            </span>
          )}
          {task.botId && <TaskBot botId={task.botId} />}
        </span>
      </button>
    </li>
  );
}

/** The bot a task was handed to: its face and handle. */
function TaskBot({ botId }: { botId: string }) {
  const { workspace } = useStore();
  const bot = workspace?.bots.find((b) => b.id === botId);
  return (
    <span className="task-label task-bot" title={t("Handed to a bot")}>
      {bot && <Face hue={botHue(bot, workspace?.devices.list ?? [])} mood="awake" seed={bot.id} size="xs" />}@
      {bot?.handle ?? "bot"}
    </span>
  );
}

/** The label the next Board to open starts filtered to; the board's view itself carries no filters. */
let nextLabel = "";

/** The Board, opening filtered to one label: the inbox's findings row shows the tester's cards this way. */
export function boardWithLabel(label: string): PaneView {
  nextLabel = label;
  return { page: "board" };
}

export function BoardPage() {
  const { workspace, request } = useStore();
  const { editTask } = useNav();
  const menu = useMenu();
  const [project, setProject] = useState("");
  const [label, setLabel] = useState(() => nextLabel);
  // Taken once: the Board opened from the sidebar or Ctrl+K later starts unfiltered.
  useEffect(() => {
    nextLabel = "";
  }, []);
  const [engine, setEngine] = useState("");
  const [scope, setScope] = useScope("board");
  /** The column a card is dragged over. */
  const [over, setOver] = useState<TaskStatus>();
  /** Moves sent but not yet in the state, so a dropped card does not jump back meanwhile. */
  const [moved, setMoved] = useState<Record<string, TaskStatus>>({});
  const [error, setError] = useState<string>();
  /** The cards picked for deleting, and the last one picked (where a shift-click's range starts). */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<string>();
  /** The tasks waiting for the delete to be confirmed: the selection, or a column being cleared. */
  const [confirming, setConfirming] = useState<readonly string[]>();
  const [deleting, setDeleting] = useState(false);

  // Jira's issues stay on the Jira page: the board holds only Vidar's own tasks.
  const tasks = (workspace?.tasks ?? []).filter((view) => !view.jira);
  const me = workspace?.team.me.userId;
  const owner = workspace?.team.me.role === "owner";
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
  // Picked cards a filter hides or another window deleted are not deleted with the rest.
  const selection = shown.filter((view) => picked.has(view.task.id)).map((view) => view.task.id);

  const drop = (taskId: string, status: TaskStatus) => {
    const view = tasks.find((t) => t.task.id === taskId);
    if (!view || statusOf(view) === status) return;
    setError(undefined);
    setMoved((current) => ({ ...current, [taskId]: status }));
    void request({ type: "task_move", taskId, status }).then((ack) => {
      setMoved(({ [taskId]: _done, ...rest }) => rest);
      if (!ack.ok) setError(ack.error ?? t("The task could not be moved."));
    });
  };

  /** Toggles a card; with shift, picks every card between the last one picked and this one in its column. */
  const pick = (column: readonly TaskView[], taskId: string, shift: boolean) => {
    const ids = column.map((view) => view.task.id);
    const from = anchor === undefined ? -1 : ids.indexOf(anchor);
    const to = ids.indexOf(taskId);
    setPicked((current) => {
      const next = new Set(current);
      if (shift && from >= 0) {
        for (const id of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(id);
      } else if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
    setAnchor(taskId);
  };

  const clearSelection = () => {
    setPicked(new Set());
    setAnchor(undefined);
    setConfirming(undefined);
  };

  const remove = (taskIds: readonly string[]) => {
    setDeleting(true);
    setError(undefined);
    void request({ type: "task_remove_many", taskIds: [...taskIds] }).then((ack) => {
      setDeleting(false);
      if (!ack.ok) {
        setConfirming(undefined);
        setError(ack.error ?? t("The tasks could not be deleted."));
        return;
      }
      clearSelection();
    });
  };

  return (
    <div className="board-page">
      <div className="title-row">
        <div>
          <h1>{t("Board")}</h1>
          {tasks.length > 0 && (
            <p className="title-line">
              {t("{review} to review · {progress} in progress", {
                review: tasks.filter((v) => v.task.status === "review").length,
                progress: tasks.filter((v) => v.task.status === "in_progress").length,
              })}
            </p>
          )}
        </div>
        <div className="title-actions">
          <ScopeFilter workspace={workspace} scope={scope} onChange={setScope} />
          <select
            aria-label={t("Project")}
            value={project}
            onChange={(event) => setProject(event.target.value)}
          >
            <option value="">{t("All projects")}</option>
            {(workspace?.projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select aria-label={t("Label")} value={label} onChange={(event) => setLabel(event.target.value)}>
            <option value="">{t("All labels")}</option>
            {labels.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
          <select aria-label={t("Engine")} value={engine} onChange={(event) => setEngine(event.target.value)}>
            <option value="">{t("All engines")}</option>
            {(workspace?.engines ?? []).map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
          {workspace?.team.me.role !== "viewer" && (
            <button type="button" className="button button-primary" onClick={() => editTask()}>
              {t("New task")}
            </button>
          )}
        </div>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {(confirming || selection.length > 0) && (
        <div className="board-selection" role="toolbar" aria-label={t("Selected tasks")}>
          {confirming ? (
            <>
              <span>{plural(confirming.length, "Delete {count} task?", "Delete {count} tasks?")}</span>
              <button
                type="button"
                className="button button-danger button-small"
                disabled={deleting}
                onClick={() => remove(confirming)}
              >
                {t("Delete")}
              </button>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={deleting}
                onClick={() => setConfirming(undefined)}
              >
                {t("Don't delete")}
              </button>
            </>
          ) : (
            <>
              <span>{t("{count} selected", { count: selection.length })}</span>
              <button
                type="button"
                className="button button-danger button-small"
                onClick={() => setConfirming(selection)}
              >
                {t("Delete")}
              </button>
              <button type="button" className="button button-secondary button-small" onClick={clearSelection}>
                {t("Clear selection")}
              </button>
            </>
          )}
        </div>
      )}

      <div className="board" data-picking={selection.length > 0 || undefined}>
        {TaskStatus.options.map((status) => {
          const column = shown.filter((t) => statusOf(t) === status);
          const name = t(TASK_STATUS_LABEL[status]);
          return (
            <section
              key={status}
              className="board-column"
              aria-label={name}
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
                <span>{name}</span>
                <span className="num muted">{column.length}</span>
                <button
                  type="button"
                  className="icon-button board-add"
                  aria-label={t("New task in {status}", { status: name })}
                  title={t("New task in {status}", { status: name })}
                  onClick={() => editTask(undefined, status)}
                >
                  <PlusIcon />
                </button>
                {owner && column.length > 0 && (
                  <IconButton
                    label={t("{status} options", { status: name })}
                    onClick={(event) =>
                      menu.below(event, [
                        {
                          label: t("Clear column"),
                          icon: <TrashIcon />,
                          danger: true,
                          run: () => setConfirming(column.map((view) => view.task.id)),
                        },
                      ])
                    }
                  >
                    <MoreIcon />
                  </IconButton>
                )}
              </header>
              <ul className="board-cards">
                {column.map((view) => (
                  <TaskCard
                    key={view.task.id}
                    view={view}
                    onError={setError}
                    picked={owner ? picked.has(view.task.id) : undefined}
                    onPick={(shift) => pick(column, view.task.id, shift)}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
