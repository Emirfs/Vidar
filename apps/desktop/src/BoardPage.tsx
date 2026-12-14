/**
 * The board: every task in its column (Backlog, Todo, In progress, Review, Done). Drag a card to another
 * column, or right-click it for the same moves; click it to open the task. Filters narrow the board to a
 * project, a label, an engine or where a task comes from (Jira or Vidar). Starting a task moves it to
 * In progress; when its run's turn ends it moves to Review by itself. A Jira task moved into Todo, In
 * progress or Done moves its issue in Jira through a transition.
 */
import {
  type PaneView,
  type TaskPriority,
  TaskStatus,
  type TaskView,
  type WorkspaceState,
} from "@vidar/protocol";
import { useEffect, useState } from "react";
import { msg, t } from "./i18n.tsx";
import { EditIcon, PlusIcon, RunsIcon, SyncIcon, TrashIcon } from "./icons.tsx";
import { isJiraColumn, JiraKey, type Point, useJiraMove } from "./jira.tsx";
import { IconButton } from "./keys.tsx";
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

/**
 * Right-click entries of a task: open, start, edit, move to another column, delete. `at` is where the menu
 * opened: a Jira move that needs a transition picked opens its choice there.
 */
export function useTaskMenu() {
  const { request } = useStore();
  const { open, editTask } = useNav();
  const jiraMove = useJiraMove();
  return (view: TaskView, onError: (error: string) => void, at: Point): MenuEntry[] => {
    const { task, jira } = view;
    const report = (ack: { ok: boolean; error?: string }) => {
      if (!ack.ok) onError(ack.error ?? t("The request failed."));
    };
    return [
      { label: t("Open task"), run: () => open({ page: "task", taskId: task.id }) },
      ...(jira
        ? [
            {
              label: t("Open {key} in Jira", { key: jira.key }),
              run: () => void request({ type: "open_external", url: jira.url }),
            },
          ]
        : []),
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
          run: () =>
            view.jira && isJiraColumn(status)
              ? void jiraMove(task.id, status, at, onError)
              : void request({ type: "task_move", taskId: task.id, status }).then(report),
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

function TaskCard({ view, onError }: { view: TaskView; onError: (error: string) => void }) {
  const { workspace } = useStore();
  const { open } = useNav();
  const menu = useMenu();
  const entries = useTaskMenu();
  const { task, jira } = view;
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
        onContextMenu={(event) =>
          menu.onContextMenu(entries(view, onError, { x: event.clientX, y: event.clientY }))(event)
        }
      >
        {jira && (
          <span className="task-card-jira">
            <JiraKey jira={jira} />
            <span className="task-card-jira-meta">
              {jira.issueType}
              {jira.priority ? ` · ${jira.priority}` : ""}
            </span>
          </span>
        )}
        <span className="task-card-title">{task.title}</span>
        <span className="task-card-meta">
          {t(ENGINE_LABEL[task.engine])}
          {task.model ? ` · ${task.model}` : ""} · {taskPlace(view, workspace)}
        </span>
        <span className="task-card-foot">
          {jira && !jira.inScope && <span className="pill pill-warning">{t("No longer assigned")}</span>}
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
          {task.botId && (
            <span className="task-label task-bot" title={t("Handed to a bot")}>
              🤖 @{workspace?.bots.find((b) => b.id === task.botId)?.handle ?? "bot"}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

/** Where a task comes from: Jira, or made in Vidar. */
type Source = "all" | "jira" | "local";

const SOURCES: readonly [Source, string][] = [
  ["all", msg("All")],
  ["jira", msg("Jira only")],
  ["local", msg("Local only")],
];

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
  const jiraMove = useJiraMove();
  const [project, setProject] = useState("");
  const [label, setLabel] = useState(() => nextLabel);
  // Taken once: the Board opened from the sidebar or Ctrl+K later starts unfiltered.
  useEffect(() => {
    nextLabel = "";
  }, []);
  const [engine, setEngine] = useState("");
  const [source, setSource] = useState<Source>("all");
  const [scope, setScope] = useScope("board");
  /** The column a card is dragged over. */
  const [over, setOver] = useState<TaskStatus>();
  /** Moves sent but not yet in the state, so a dropped card does not jump back meanwhile. */
  const [moved, setMoved] = useState<Record<string, TaskStatus>>({});
  const [error, setError] = useState<string>();

  const tasks = workspace?.tasks ?? [];
  const me = workspace?.team.me.userId;
  const jiraState = workspace?.jira.state ?? "off";
  const hasJira = jiraState !== "off" || tasks.some((t) => t.jira);
  const labels = [...new Set(tasks.flatMap((t) => t.task.labels))].sort((a, b) => a.localeCompare(b));
  const shown = tasks
    .filter(
      (t) =>
        (!project || t.projectId === project) &&
        (!label || t.task.labels.includes(label)) &&
        (!engine || t.task.engine === engine) &&
        (source === "all" || (source === "jira") === Boolean(t.jira)) &&
        (scope === "all" || !isTeam(workspace) || t.ownerUserId === me || t.task.assigneeId === me),
    )
    .sort(
      (a, b) =>
        PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[b.task.priority] ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  const statusOf = (view: TaskView) => moved[view.task.id] ?? view.task.status;

  const drop = (taskId: string, status: TaskStatus, at: Point) => {
    const view = tasks.find((t) => t.task.id === taskId);
    if (!view || statusOf(view) === status) return;
    setError(undefined);
    setMoved((current) => ({ ...current, [taskId]: status }));
    const settle = () => setMoved(({ [taskId]: _done, ...rest }) => rest);
    if (view.jira && isJiraColumn(status)) {
      // With several transitions nothing moved yet: the card goes back until one is picked.
      void jiraMove(taskId, status, at, setError).then(settle);
      return;
    }
    void request({ type: "task_move", taskId, status }).then((ack) => {
      settle();
      if (!ack.ok) setError(ack.error ?? t("The task could not be moved."));
    });
  };

  return (
    <div className="board-page">
      <div className="title-row">
        <div>
          <h1>{t("Board")}</h1>
          <p className="title-line" data-about={tasks.length === 0 ? "" : undefined}>
            {tasks.length === 0
              ? t("Tasks for your agents: pick an engine and a folder, start it, review the result.")
              : t("{review} to review · {progress} in progress", {
                  review: tasks.filter((v) => v.task.status === "review").length,
                  progress: tasks.filter((v) => v.task.status === "in_progress").length,
                })}
          </p>
        </div>
        <div className="title-actions">
          <ScopeFilter workspace={workspace} scope={scope} onChange={setScope} />
          {hasJira && (
            <div className="segmented" role="radiogroup" aria-label={t("Source")}>
              {SOURCES.map(([value, text]) => (
                <label key={value} className="segment">
                  <input type="radio" checked={source === value} onChange={() => setSource(value)} />
                  {t(text)}
                </label>
              ))}
            </div>
          )}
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
          {jiraState !== "off" && (
            <IconButton
              label={
                jiraState === "syncing"
                  ? t("Syncing Jira…")
                  : jiraState === "error"
                    ? t("Sync Jira (the last sync failed: {error})", {
                        error: workspace?.jira.error ?? t("unknown error"),
                      })
                    : t("Sync Jira")
              }
              className="jira-sync"
              disabled={jiraState === "syncing"}
              onClick={() =>
                void request({ type: "jira_sync" }).then((ack) => {
                  if (!ack.ok) setError(ack.error ?? t("Jira could not sync."));
                })
              }
            >
              <SyncIcon />
            </IconButton>
          )}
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

      <div className="board">
        {TaskStatus.options.map((status) => {
          const column = shown.filter((t) => statusOf(t) === status);
          return (
            <section
              key={status}
              className="board-column"
              aria-label={t(TASK_STATUS_LABEL[status])}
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
                drop(taskId, status, { x: event.clientX, y: event.clientY });
              }}
            >
              <header className="board-column-head">
                <span>{t(TASK_STATUS_LABEL[status])}</span>
                <span className="num muted">{column.length}</span>
                <button
                  type="button"
                  className="icon-button board-add"
                  aria-label={t("New task in {status}", { status: t(TASK_STATUS_LABEL[status]) })}
                  title={t("New task in {status}", { status: t(TASK_STATUS_LABEL[status]) })}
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
