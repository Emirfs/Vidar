/**
 * A bot's goal as the owner gives and reviews it (ADR 0038), shared by the device pane, the device's Agent
 * tab and the Bots page. `GoalForm` gives a goal with what it must reach (its criteria), as a test run or not,
 * from a saved template or saved as one. `GoalReview` shows a goal that waits for the owner: the bot's
 * summary, each criterion with its proof and the report, and Approve and Send back (in review) or Go on
 * (stuck).
 */
import type { BotView } from "@vidar/protocol";
import { useState } from "react";
import { msg, t } from "./i18n.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

/** The goal fields a bot and a device's agent share. */
export type GoalFields = Pick<
  BotView,
  "goal" | "goalState" | "goalCriteria" | "goalTest" | "goalSummary" | "goalProof" | "goalReport" | "goalNote"
>;

/** What starting a goal sends: its words, what it must reach, and whether it is a test run. */
export interface GoalStart {
  goal: string;
  criteria?: string[];
  test?: boolean;
}

const STATE_LABEL = {
  active: msg("Goal"),
  review: msg("Waiting for your review"),
  stuck: msg("Stuck"),
  done: msg("Goal done"),
} as const;

/** The label of a goal's state, for the goal bars. */
export function goalLabel(goal: GoalFields): string {
  return t(STATE_LABEL[goal.goalState ?? "active"]);
}

/** One criterion per line; empty lines dropped. */
const linesOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export function GoalForm({
  initial,
  busy,
  submitLabel,
  placeholder,
  onStart,
  onCancel,
}: {
  initial?: GoalFields;
  busy: boolean;
  submitLabel: string;
  placeholder: string;
  onStart: (start: GoalStart) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const { request, workspace } = useStore();
  const templates = workspace?.goalTemplates ?? [];
  const [goal, setGoal] = useState(initial?.goal ?? "");
  const [criteria, setCriteria] = useState((initial?.goalCriteria ?? []).join("\n"));
  const [test, setTest] = useState(initial?.goalTest ?? false);
  const [saved, setSaved] = useState(false);
  const save = useAction(
    () =>
      request({
        type: "goal_template_save",
        template: { name: goal.trim().slice(0, 120), goal: goal.trim(), criteria: linesOf(criteria) },
      }),
    () => setSaved(true),
  );
  const submit = () => {
    const text = goal.trim();
    if (!text) return;
    const list = linesOf(criteria);
    void onStart({
      goal: text,
      ...(list.length > 0 ? { criteria: list } : {}),
      ...(test ? { test } : {}),
    }).then(() => {
      setGoal("");
      setCriteria("");
      setTest(false);
    });
  };
  return (
    <form
      className="goal-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {templates.length > 0 && (
        <select
          aria-label={t("Start from a template")}
          value=""
          onChange={(event) => {
            const template = templates.find((tpl) => tpl.id === event.target.value);
            if (!template) return;
            setGoal(template.goal);
            setCriteria(template.criteria.join("\n"));
            setTest(true);
          }}
        >
          <option value="">{t("Start from a template…")}</option>
          {templates.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name}
            </option>
          ))}
        </select>
      )}
      <textarea
        rows={2}
        value={goal}
        aria-label={t("Goal")}
        placeholder={placeholder}
        onChange={(event) => {
          setGoal(event.target.value);
          setSaved(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
          if (event.key === "Escape") onCancel?.();
        }}
      />
      <textarea
        rows={3}
        value={criteria}
        aria-label={t("Done when")}
        placeholder={t(
          "Done when… one per line, e.g. power on and off work from the board, each seen on the bus",
        )}
        onChange={(event) => {
          setCriteria(event.target.value);
          setSaved(false);
        }}
      />
      <span className="goal-form-row">
        <label
          className="switch-row"
          title={t("A test run closes by itself once every criterion is proven.")}
        >
          <input type="checkbox" checked={test} onChange={(event) => setTest(event.target.checked)} />
          <span>{t("Test run")}</span>
        </label>
        <span className="goal-form-buttons">
          <button
            type="button"
            className="link-button"
            disabled={save.busy || saved || !goal.trim()}
            onClick={() => void save.trigger()}
          >
            {saved ? t("Saved as a template") : t("Save as a template")}
          </button>
          {onCancel && (
            <button type="button" className="button button-secondary button-small" onClick={onCancel}>
              {t("Cancel")}
            </button>
          )}
          <button type="submit" className="button button-small" disabled={busy || !goal.trim()}>
            {submitLabel}
          </button>
        </span>
      </span>
      {save.error && (
        <span className="inline-error" role="alert">
          {save.error}
        </span>
      )}
    </form>
  );
}

/** A goal's outcome and, while it waits for the owner, their word on it. */
export function GoalReview({ botId, goal }: { botId: string | undefined; goal: GoalFields }) {
  const { request } = useStore();
  const [note, setNote] = useState("");
  const review = useAction((decision: "approve" | "back") =>
    request({
      type: "goal_review",
      botId: botId as string,
      decision,
      ...(note.trim() ? { note: note.trim() } : {}),
    }),
  );
  const waits = goal.goalState === "review" || goal.goalState === "stuck";
  const criteria = goal.goalCriteria?.length ? goal.goalCriteria : [];
  return (
    <div className="goal-review" data-state={goal.goalState}>
      {goal.goalState === "stuck" && goal.goalNote && <p className="goal-review-note">{goal.goalNote}</p>}
      {goal.goalState === "active" && goal.goalNote && (
        <p className="goal-review-note muted">{t("Your note: {note}", { note: goal.goalNote })}</p>
      )}
      {goal.goalProof && goal.goalProof.length > 0 ? (
        <ol className="goal-proof">
          {goal.goalProof.map((proof) => (
            <li key={proof.criterion}>
              <span>{proof.criterion}</span>
              <span className="goal-proof-evidence">{proof.evidence}</span>
            </li>
          ))}
        </ol>
      ) : (
        criteria.length > 0 && (
          <ol className="goal-proof">
            {criteria.map((criterion) => (
              <li key={criterion}>
                <span>{criterion}</span>
              </li>
            ))}
          </ol>
        )
      )}
      {goal.goalSummary && <MarkdownText className="goal-review-summary" text={goal.goalSummary} />}
      {goal.goalReport && (
        <p className="muted goal-review-report">
          {t("Report:")} <code>{goal.goalReport}</code>
        </p>
      )}
      {waits && botId && (
        <div className="goal-review-actions">
          <textarea
            rows={2}
            value={note}
            aria-label={t("Your note to the bot")}
            placeholder={
              goal.goalState === "review"
                ? t("What is missing? (sent with Send back)")
                : t("What should it try? (optional)")
            }
            onChange={(event) => setNote(event.target.value)}
          />
          <span className="goal-form-buttons">
            {goal.goalState === "review" ? (
              <>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={review.busy}
                  onClick={() => void review.trigger("back").then(() => setNote(""))}
                >
                  {t("Send back")}
                </button>
                <button
                  type="button"
                  className="button button-small"
                  disabled={review.busy}
                  onClick={() => void review.trigger("approve")}
                >
                  {t("Approve")}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="button button-small"
                disabled={review.busy}
                onClick={() => void review.trigger("back").then(() => setNote(""))}
              >
                {t("Go on")}
              </button>
            )}
          </span>
        </div>
      )}
      {review.error && (
        <span className="inline-error" role="alert">
          {review.error}
        </span>
      )}
    </div>
  );
}
