/**
 * Gates (owner only, ADR 0041): the checks every turn of Vidar's agent has to pass. The service keeps the
 * setting; every conversation reads it at its next check. An agent cannot loosen it.
 */
import type { GatesView } from "@vidar/protocol";
import { msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

const GATES: readonly { key: keyof GatesView; label: string; hint: string }[] = [
  {
    key: "checks",
    label: msg("Every step of a plan says how it will be checked"),
    hint: msg(
      "A plan step without a check is refused, and the agent names one: a test, a picture at a width, a file.",
    ),
  },
  {
    key: "readFirst",
    label: msg("Read before changing a file"),
    hint: msg(
      "A change waits until the agent has read the file or searched its folder in this conversation.",
    ),
  },
  {
    key: "proof",
    label: msg("Done only with proof"),
    hint: msg(
      "A step is done only with what shows it works. A desktop or phone step needs a picture of the page at that width first; a step that could not be checked is marked not tried.",
    ),
  },
  {
    key: "review",
    label: msg("Review the plan against your messages before the turn ends"),
    hint: msg(
      "One more model call compares your words with the finished plan. What is missing becomes an open step, at most twice per message.",
    ),
  },
];

export function GatesSettings() {
  const { workspace, request } = useStore();
  const current = workspace?.gates;
  const set = useAction((next: GatesView) => request({ type: "gates_set", ...next }));
  if (current === undefined) return null;
  const on = GATES.filter((gate) => current[gate.key]).length;

  return (
    <section className="panel" aria-labelledby="gates-title">
      <div className="panel-head">
        <h2 className="panel-title" id="gates-title">
          {t("Gates")}
        </h2>
        <span className="pill">{t("{on} of {total} on", { on, total: GATES.length })}</span>
      </div>
      <p className="field-hint">
        {t(
          "Checks Vidar's agent has to pass in chats, runs and bots, instead of rules it may forget. Applies at once.",
        )}
      </p>
      <fieldset className="field notify-list">
        {GATES.map((gate) => (
          <div key={gate.key} className="gate-row">
            <label className="check">
              <input
                type="checkbox"
                checked={current[gate.key]}
                disabled={set.busy}
                onChange={(event) => {
                  if (!set.busy) void set.trigger({ ...current, [gate.key]: event.target.checked });
                }}
              />
              {t(gate.label)}
            </label>
            <span className="field-hint">{t(gate.hint)}</span>
          </div>
        ))}
      </fieldset>
      {set.error && (
        <p className="inline-error" role="alert">
          {set.error}
        </p>
      )}
    </section>
  );
}
