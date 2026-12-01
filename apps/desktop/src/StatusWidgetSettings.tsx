/**
 * The status bar command (owner only): the service runs it every interval on this computer and the status
 * bar shows the first line it prints. Set only from the computer's own app, like everything that runs
 * commands here.
 */
import { useEffect, useState } from "react";
import { t } from "./i18n.tsx";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

const DEFAULT_INTERVAL = 60;
const SHELL = navigator.userAgent.includes("Windows") ? "Windows PowerShell" : "sh";

export function StatusWidgetSettings() {
  const { workspace, request } = useStore();
  const widget = workspace?.statusWidget;
  const [command, setCommand] = useState(widget?.command ?? "");
  const [interval, setIntervalText] = useState(String(widget?.intervalSeconds ?? DEFAULT_INTERVAL));
  useNow(15_000);
  // Follows a change made in another window.
  useEffect(() => {
    setCommand(widget?.command ?? "");
    setIntervalText(String(widget?.intervalSeconds ?? DEFAULT_INTERVAL));
  }, [widget?.command, widget?.intervalSeconds]);

  const seconds = Number(interval);
  const validInterval = Number.isInteger(seconds) && seconds >= 5 && seconds <= 3600;
  const set = useAction((next: string) =>
    request({
      type: "status_widget_set",
      command: next,
      intervalSeconds: validInterval ? seconds : DEFAULT_INTERVAL,
    }),
  );
  const changed = command.trim() !== (widget?.command ?? "") || seconds !== widget?.intervalSeconds;

  return (
    <section className="panel" aria-labelledby="status-widget-title">
      <div className="panel-head">
        <h2 className="panel-title" id="status-widget-title">
          {t("Status bar command")}
        </h2>
        <span className="pill">{widget ? t("On") : t("Off")}</span>
      </div>
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (command.trim() && validInterval && !set.busy) void set.trigger(command.trim());
        }}
      >
        <div className="field-row">
          <label className="field">
            <span className="field-label">{t("Command")}</span>
            <input
              className="mono"
              value={command}
              maxLength={500}
              spellCheck={false}
              autoComplete="off"
              placeholder="git -C C:\path\to\repo branch --show-current"
              disabled={servedRemotely}
              onChange={(event) => setCommand(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">{t("Every (seconds)")}</span>
            <input
              type="number"
              min={5}
              max={3600}
              value={interval}
              disabled={servedRemotely}
              onChange={(event) => setIntervalText(event.target.value)}
            />
          </label>
        </div>
        <p className="field-hint">
          {t(
            "Runs in {shell} in your home folder on the service's computer, stops after 10 seconds, and shows the first line it prints.",
            { shell: SHELL },
          )}
          {servedRemotely && t(" It can be set only from the computer cockpit runs on.")}
        </p>
        <div className="row-actions">
          <button
            type="submit"
            className="button button-primary"
            disabled={servedRemotely || !command.trim() || !validInterval || !changed || set.busy}
          >
            {widget ? t("Save") : t("Turn on")}
          </button>
          {widget && (
            <button
              type="button"
              className="button button-secondary"
              disabled={servedRemotely || set.busy}
              onClick={() => void set.trigger("")}
            >
              {t("Turn off")}
            </button>
          )}
        </div>
        {set.error && (
          <p className="inline-error" role="alert">
            {set.error}
          </p>
        )}
        {widget?.at && (
          <p className="field-hint" role="status">
            {t("Last run {time}: {result}", {
              time: timeAgo(widget.at),
              result: widget.error ?? (widget.text || t("no output")),
            })}
          </p>
        )}
      </form>
    </section>
  );
}
