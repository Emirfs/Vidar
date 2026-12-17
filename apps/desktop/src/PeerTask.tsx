/**
 * Tasks one computer's agent handed to another (docs/learn/how-does-an-agent-hand-a-task-to-another-computer.md):
 * who asked from where, where it runs, with which engine and model, and how far it is. The board's cards
 * show the route (`TaskRoute`); the worker's Team page lists the tasks it handed over (`PeerTaskRow`).
 */
import type { PeerTaskView, Task } from "@vidar/protocol";
import { t } from "./i18n.tsx";
import { ENGINE_LABEL, STATUS_LABEL, StatusMark, TASK_STATUS_LABEL } from "./ui.tsx";

/** An agent's name as people read it: a chat's id is shortened. */
export const agentName = (agent: string) =>
  agent.startsWith("chat:") ? t("chat {id}", { id: agent.slice(5, 13) }) : agent;

/** "From A (agent) → B": who handed the task over and where it runs. */
export function TaskRoute({ origin, target }: { origin: NonNullable<Task["origin"]>; target: string }) {
  return (
    <span className="task-route" title={t("Handed over by an agent")}>
      {t("From {source} ({agent}) → {target}", {
        source: origin.machine,
        agent: agentName(origin.agent),
        target,
      })}
    </span>
  );
}

export function PeerTaskRow({ task }: { task: PeerTaskView }) {
  return (
    <li className="peer-task">
      <div className="peer-task-head">
        {task.status && <StatusMark status={task.status} />}
        <strong className="peer-task-title">{task.title}</strong>
        <span className="peer-task-status">
          {task.status ? t(STATUS_LABEL[task.status]) : t(TASK_STATUS_LABEL[task.column])}
        </span>
      </div>
      <div className="muted peer-task-meta">
        {t("From {source} ({agent}) → {target}", {
          source: task.source,
          agent: agentName(task.agent),
          target: task.target,
        })}
      </div>
      <div className="muted peer-task-meta">
        {[
          ENGINE_LABEL[task.engine],
          task.model,
          task.controls ? t("approvals: {mode}", { mode: task.controls.approvals }) : undefined,
          task.controls?.thinking ? t("thinking: {level}", { level: task.controls.thinking }) : undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
        <span className="num"> · {task.cwd}</span>
      </div>
      {task.waiting && (
        <div className="peer-task-waiting">
          {t("Waits for you on {target}: {what}", { target: task.target, what: task.waiting })}
        </div>
      )}
      {task.error && <div className="inline-error">{task.error}</div>}
      <div className="muted peer-task-id num">{t("Task {id}", { id: task.taskId })}</div>
    </li>
  );
}
