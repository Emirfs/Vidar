/**
 * What the board and the task page share about Jira tasks: the key chip, and moving an issue through a
 * transition, which may need the user to pick one when several lead into the same column.
 */
import { JiraColumn, type JiraTransition, type TaskJira, type TaskStatus } from "@cockpit/protocol";
import { type MenuEntry, useMenu } from "./menu.tsx";
import { type Ack, useStore } from "./store.tsx";

/** A column Jira owns (Todo, In progress, Done); Backlog and Review stay cockpit's. */
export const isJiraColumn = (status: TaskStatus): status is JiraColumn =>
  (JiraColumn.options as readonly string[]).includes(status);

export type Point = { x: number; y: number };

/** Below an element, where a menu opened from it belongs. */
export function pointBelow(element: Element): Point {
  const box = element.getBoundingClientRect();
  return { x: box.left, y: box.bottom + 4 };
}

/** The issue key as a small chip, with Jira's status name when asked. */
export function JiraKey({ jira, status = false }: { jira: TaskJira; status?: boolean }) {
  return (
    <span className="jira-key" title={`${jira.key} in Jira: ${jira.status}`}>
      <span className="mono">{jira.key}</span>
      {status && <span className="jira-key-status">{jira.status}</span>}
    </span>
  );
}

/**
 * Transitions as menu entries, `name → status`; choosing one applies it. `onError` hears Jira's refusal.
 */
export function useTransitionEntries() {
  const { request } = useStore();
  return (taskId: string, transitions: readonly JiraTransition[], onError: (error: string) => void) =>
    transitions.map(
      (t): MenuEntry => ({
        label: t.name === t.to ? t.to : `${t.name} → ${t.to}`,
        run: () =>
          void request({ type: "jira_transition", taskId, transitionId: t.id }).then((ack) => {
            if (!ack.ok) onError(ack.error ?? "Jira refused the transition.");
          }),
      }),
    );
}

/**
 * Moves a Jira task into a column Jira owns. With several transitions into it nothing moves yet: a menu at
 * `at` lists them. Resolves with the ack; a refusal goes to `onError` and the card stays where it was.
 */
export function useJiraMove() {
  const { request } = useStore();
  const menu = useMenu();
  const entries = useTransitionEntries();
  return async (
    taskId: string,
    status: JiraColumn,
    at: Point,
    onError: (error: string) => void,
  ): Promise<Ack> => {
    const ack = await request({ type: "jira_move", taskId, status });
    if (!ack.ok) onError(ack.error ?? "Jira refused the move.");
    else if (ack.transitions) {
      if (ack.transitions.length > 0) menu.at(at, entries(taskId, ack.transitions, onError));
      else onError("Jira allows no transition into that column now.");
    }
    return ack;
  };
}
