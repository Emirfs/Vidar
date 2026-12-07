/**
 * Plan reminders (owner only): Vidar's agent may not end a turn with open steps of its plan
 * without being sent back to them, and a new conversation can start with a plan that covers the whole
 * request. The service keeps the setting; every conversation reads it at its next turn.
 */
import type { PlanRemindersView } from "@vidar/protocol";
import { plural, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

const MAX_CHOICES = [1, 2, 3, 4, 5] as const;

export function PlanRemindersSettings() {
  const { workspace, request } = useStore();
  const current = workspace?.planReminders;
  const set = useAction((next: PlanRemindersView) => request({ type: "plan_reminders_set", ...next }));
  if (current === undefined) return null;
  const change = (patch: Partial<PlanRemindersView>) => {
    if (!set.busy) void set.trigger({ ...current, ...patch });
  };

  return (
    <section className="panel" aria-labelledby="plan-reminders-title">
      <div className="panel-head">
        <h2 className="panel-title" id="plan-reminders-title">
          {t("Plan reminders")}
        </h2>
        <span className="pill">{current.enabled ? t("On") : t("Off")}</span>
      </div>
      <fieldset className="field notify-list">
        <label className="check">
          <input
            type="checkbox"
            checked={current.enabled}
            disabled={set.busy}
            onChange={(event) => change({ enabled: event.target.checked })}
          />
          {t("Send the agent back when it stops with steps of its plan still open")}
        </label>
        <label className="field">
          <span className="field-label">{t("At most, per message")}</span>
          <select
            value={current.max}
            disabled={set.busy || !current.enabled}
            onChange={(event) => change({ max: Number(event.target.value) })}
          >
            {MAX_CHOICES.map((count) => (
              <option key={count} value={count}>
                {plural(count, "{count} reminder", "{count} reminders")}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={current.firstPlan}
            disabled={set.busy || !current.enabled}
            onChange={(event) => change({ firstPlan: event.target.checked })}
          />
          {t("Start every new conversation with a plan that covers the whole request")}
        </label>
        <span className="field-hint">
          {t(
            "A question to you ends the turn without a reminder. A step the agent will not do now is marked dropped, with the reason in its answer. Bots and device agents get at most one reminder and no forced plan, so their wakes stay cheap. Applies from the next message.",
          )}
        </span>
      </fieldset>
      {set.error && (
        <p className="inline-error" role="alert">
          {set.error}
        </p>
      )}
    </section>
  );
}
