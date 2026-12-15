/**
 * What the boards and the task page share about Jira tasks: the key chip, and moving an issue through a
 * transition, which may need the user to pick one when several lead into the same column or status.
 */
import {
  JiraColumn,
  type JiraIssueRef,
  type JiraTransition,
  type TaskJira,
  type TaskStatus,
} from "@vidar/protocol";
import { t } from "./i18n.tsx";
import { type MenuEntry, useMenu } from "./menu.tsx";
import { type Ack, useStore } from "./store.tsx";

/** The agent's tools that write to Jira: each call that went through is a write the chat offers to undo. */
export const JIRA_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "jira_comment",
  "jira_transition",
  "jira_assign",
  "jira_edit",
]);

/** A column Jira owns (Todo, In progress, Done); Backlog and Review stay Vidar's. */
export const isJiraColumn = (status: TaskStatus): status is JiraColumn =>
  (JiraColumn.options as readonly string[]).includes(status);

export type Point = { x: number; y: number };

/** Below an element, where a menu opened from it belongs. */
export function pointBelow(element: Element): Point {
  const box = element.getBoundingClientRect();
  return { x: box.left, y: box.bottom + 4 };
}

/** The issue key as a small chip, with Jira's status name when asked. */
export function JiraKey({
  jira,
  status = false,
}: {
  jira: Pick<TaskJira, "key" | "status">;
  status?: boolean;
}) {
  return (
    <span className="jira-key" title={t("{key} in Jira: {status}", { key: jira.key, status: jira.status })}>
      <span className="num">{jira.key}</span>
      {status && <span className="jira-key-status">{jira.status}</span>}
    </span>
  );
}

/**
 * Transitions as menu entries, `name → status`; choosing one applies it. `onError` hears Jira's refusal,
 * `onDone` that it went through.
 */
export function useTransitionEntries() {
  const { request } = useStore();
  return (
    ref: JiraIssueRef,
    transitions: readonly JiraTransition[],
    onError: (error: string) => void,
    onDone?: () => void,
  ) =>
    transitions.map(
      (tr): MenuEntry => ({
        label: tr.name === tr.to ? tr.to : `${tr.name} → ${tr.to}`,
        run: () =>
          void request({ type: "jira_transition", ...ref, transitionId: tr.id }).then((ack) => {
            if (!ack.ok) onError(ack.error ?? t("Jira refused the transition."));
            else onDone?.();
          }),
      }),
    );
}

/**
 * Moves an issue to a column of the Jira board: a status by name (the board by status), or any of a Jira
 * Software column's statuses by id. The one transition that leads there is applied, several are offered in
 * a menu at `at`, none is refused through `onError`; `onDone` hears that a transition went through.
 */
export function useJiraMoveTo() {
  const { request } = useStore();
  const menu = useMenu();
  const entries = useTransitionEntries();
  return async (
    ref: JiraIssueRef,
    from: string,
    to: { name: string; statusIds?: readonly string[] },
    at: Point,
    onError: (error: string) => void,
    onDone?: () => void,
  ): Promise<void> => {
    const ack = await request({ type: "jira_transitions", ...ref });
    if (!ack.ok) {
      onError(ack.error ?? t("Jira's transitions could not be read."));
      return;
    }
    const into = (ack.transitions ?? []).filter((transition) =>
      to.statusIds ? to.statusIds.includes(transition.toId) : transition.to === to.name,
    );
    const [only] = into;
    if (!only) onError(t("Jira allows no transition from {from} to {to} now.", { from, to: to.name }));
    else if (into.length > 1) menu.at(at, entries(ref, into, onError, onDone));
    else {
      const done = await request({ type: "jira_transition", ...ref, transitionId: only.id });
      if (!done.ok) onError(done.error ?? t("Jira refused the transition."));
      else onDone?.();
    }
  };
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
    if (!ack.ok) onError(ack.error ?? t("Jira refused the move."));
    else if (ack.transitions) {
      if (ack.transitions.length > 0) menu.at(at, entries({ taskId }, ack.transitions, onError));
      else onError(t("Jira allows no transition into that column now."));
    }
    return ack;
  };
}
