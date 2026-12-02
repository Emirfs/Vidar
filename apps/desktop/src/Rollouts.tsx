/**
 * Staged firmware rollouts (ADR 0022 §6) on the Devices page, beside each device's own Firmware tab: one
 * release from the releases folder goes out device by device, the canary first, each backed up before and
 * watched after its update; a bad device stops the rollout. The field overview only shows that one runs.
 */
import type { Rollout } from "@vidar/protocol";
import { useState } from "react";
import { useField } from "./fieldData.ts";
import { locale, msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

const STEP_LABEL: Record<Rollout["steps"][number]["state"], string> = {
  pending: msg("waiting its turn"),
  backing_up: msg("backing up"),
  updating: msg("updating"),
  watching: msg("being watched"),
  healthy: msg("healthy"),
  skipped: msg("skipped"),
  failed: msg("failed"),
  rolling_back: msg("putting the old version back"),
  rolled_back: msg("back on its old version"),
};

export const ROLLOUT_STATUS_LABEL: Record<Rollout["status"], string> = {
  running: msg("running"),
  paused: msg("paused"),
  done: msg("done"),
  failed: msg("failed"),
  stopped: msg("stopped"),
};

function RolloutCard({ rollout }: { rollout: Rollout }) {
  const { request } = useStore();
  const now = useNow(15_000);
  const control = useAction((action: "pause" | "resume" | "stop") =>
    request({ type: "rollout_control", rolloutId: rollout.id, action }),
  );
  const live = rollout.status === "running" || rollout.status === "paused";
  return (
    <section className="panel rollout">
      <header className="incident-head">
        <span
          className="incident-severity"
          data-severity={rollout.status === "failed" ? "critical" : undefined}
        >
          {t(ROLLOUT_STATUS_LABEL[rollout.status])}
        </span>
        <div>
          <h2 className="panel-title">
            {rollout.kind.toUpperCase()} {rollout.version}
          </h2>
          <p className="muted">
            {t("started {ago} by {name} · {batch} at a time after the canary · each watched {minutes} min", {
              ago: timeAgo(rollout.startedAt, now),
              name: rollout.by,
              batch: rollout.batchSize,
              minutes: rollout.watchMinutes,
            })}
            {rollout.note ? ` · ${rollout.note}` : ""}
          </p>
        </div>
        {live && (
          <div className="row-actions">
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={control.busy}
              onClick={() => void control.trigger(rollout.status === "paused" ? "resume" : "pause")}
            >
              {rollout.status === "paused" ? t("Resume") : t("Pause")}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={control.busy}
              onClick={() => void control.trigger("stop")}
            >
              {t("Stop")}
            </button>
          </div>
        )}
      </header>
      {control.error && <p className="inline-error">{control.error}</p>}
      <ol className="incident-log">
        {rollout.steps.map((step, index) => (
          <li key={step.deviceId}>
            <span className="incident-log-who">
              {index === 0 ? `${t("canary")} · ` : ""}
              {step.label}
            </span>
            <span className="incident-log-text">
              {t(STEP_LABEL[step.state])}
              {step.state === "watching" && step.watchUntil
                ? ` ${t("until {time}", { time: new Date(step.watchUntil).toLocaleTimeString(locale()) })}`
                : ""}
              {step.from ? ` · ${t("was {version}", { version: step.from })}` : ""}
              {step.note ? ` · ${step.note}` : ""}
            </span>
            <span className="muted">{step.finishedAt ? timeAgo(step.finishedAt, now) : ""}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Devices › Rollouts: start a staged rollout of a release, and follow every rollout so far. */
export function RolloutsPanel() {
  const { request } = useStore();
  const { field, devices } = useField();
  const [starting, setStarting] = useState(false);
  const [form, setForm] = useState({
    kind: "esp" as "esp" | "stm",
    version: "",
    batchSize: "2",
    watchMinutes: "15",
  });
  const [chosen, setChosen] = useState<string[]>([]);
  const start = useAction(
    () =>
      request({
        type: "rollout_start",
        kind: form.kind,
        version: form.version.trim(),
        ...(chosen.length > 0 ? { deviceIds: chosen } : {}),
        batchSize: Number(form.batchSize) || 2,
        watchMinutes: Number(form.watchMinutes) || 15,
      }),
    () => setStarting(false),
  );
  const busy = field.rollouts.some((r) => r.status === "running" || r.status === "paused");
  return (
    <section className="rollouts" aria-labelledby="rollouts-title">
      <div className="panel-head">
        <h2 className="panel-title" id="rollouts-title">
          {t("Rollouts")}
        </h2>
        {!busy && (
          <button
            type="button"
            className="button button-secondary button-small"
            aria-expanded={starting}
            onClick={() => setStarting((now) => !now)}
          >
            {starting ? t("Cancel") : t("Roll out a release")}
          </button>
        )}
      </div>
      <p className="field-hint">
        {t(
          "A release from the releases folder, device by device: the canary first, then the rest a few at a time. One device's Firmware tab updates that device alone.",
        )}
      </p>
      {!busy && starting && (
        <form
          className="panel bots-form"
          onSubmit={(event) => {
            event.preventDefault();
            void start.trigger();
          }}
        >
          <label className="field">
            <span className="field-label">{t("Firmware")}</span>
            <select
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as "esp" | "stm" })}
            >
              <option value="esp">ESP</option>
              <option value="stm">{t("STM app")}</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">{t("Version (from the releases folder)")}</span>
            <input
              value={form.version}
              placeholder={t("e.g. 1.4.2")}
              onChange={(e) => setForm({ ...form, version: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">{t("Devices at a time after the canary")}</span>
            <input
              type="number"
              min={1}
              max={50}
              value={form.batchSize}
              onChange={(e) => setForm({ ...form, batchSize: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">{t("Watch each device (minutes)")}</span>
            <input
              type="number"
              min={1}
              max={1440}
              value={form.watchMinutes}
              onChange={(e) => setForm({ ...form, watchMinutes: e.target.value })}
            />
          </label>
          <fieldset className="bots-form-wide rollout-boxes">
            <legend className="field-label">
              {t("Devices, in order (none chosen: every device that takes it; the first is the canary)")}
            </legend>
            {devices.map((d) => (
              <label key={d.id} className="check">
                <input
                  type="checkbox"
                  checked={chosen.includes(d.id)}
                  onChange={(e) =>
                    setChosen(e.target.checked ? [...chosen, d.id] : chosen.filter((id) => id !== d.id))
                  }
                />
                {d.label}
                {chosen.indexOf(d.id) === 0 ? ` (${t("canary")})` : ""}
              </label>
            ))}
          </fieldset>
          <div className="row-actions bots-form-wide">
            <button
              type="submit"
              className="button button-primary"
              disabled={start.busy || !form.version.trim()}
            >
              {t("Start rollout")}
            </button>
            {start.error && <span className="inline-error">{start.error}</span>}
          </div>
          <p className="field-hint bots-form-wide">
            {t(
              "Each device is backed up first and watched after its update; an unhealthy device stops the rollout, gets its old image back when it is in the releases folder, and the field technician gets an incident.",
            )}
          </p>
        </form>
      )}
      {field.rollouts.length === 0 ? (
        <p className="muted agent-quiet">{t("No rollouts yet.")}</p>
      ) : (
        field.rollouts.map((rollout) => <RolloutCard key={rollout.id} rollout={rollout} />)
      )}
    </section>
  );
}
