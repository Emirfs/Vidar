/**
 * This device's desktop notifications (`notify.ts`): on or off, the sound, and which events raise one.
 * Kept in localStorage, so a phone and the desktop app each keep their own.
 */
import { useEffect, useState } from "react";
import { msg, t } from "./i18n.tsx";
import { NOTICE_EVENTS, type NoticeEvent } from "./notices.ts";
import {
  loadNotifySettings,
  type NotifyPermission,
  notifyPermission,
  requestNotifyPermission,
  type NotifySettings as Settings,
  saveNotifySettings,
  sendTestNotification,
} from "./notify.ts";

const EVENT_LABEL: Record<NoticeEvent, string> = {
  waiting: msg("A conversation waits for an approval or an answer"),
  finished: msg("A conversation finishes its turn"),
  failed: msg("A conversation fails"),
};

const PERMISSION_HINT: Record<Exclude<NotifyPermission, "granted">, string> = {
  default: msg("The system asks for permission when you turn notifications on or send a test."),
  denied: msg("Notifications are blocked for cockpit; allow them in the browser's or the system's settings."),
  unavailable: msg("This browser cannot show notifications."),
};

export function NotifySettings() {
  const [settings, setSettings] = useState<Settings>(loadNotifySettings);
  const [permission, setPermission] = useState<NotifyPermission>();
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string>();

  useEffect(() => {
    void notifyPermission().then(setPermission);
  }, []);

  const change = (next: Settings) => {
    saveNotifySettings(next);
    setSettings(next);
    // Turning them on is a click, the moment browsers let a page ask.
    if (next.enabled && !settings.enabled) void requestNotifyPermission().then(setPermission);
  };

  const unavailable = permission === "unavailable";

  return (
    <section className="panel" aria-labelledby="notify-title">
      <div className="panel-head">
        <h2 className="panel-title" id="notify-title">
          {t("Notifications")}
        </h2>
        <span className="panel-note">{t("This device")}</span>
      </div>
      <fieldset className="field notify-list">
        <label className="check">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={unavailable}
            onChange={(event) => change({ ...settings, enabled: event.target.checked })}
          />
          {t("Notify me while cockpit is in the background")}
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.sound}
            disabled={unavailable || !settings.enabled}
            onChange={(event) => change({ ...settings, sound: event.target.checked })}
          />
          {t("Play a sound")}
        </label>
      </fieldset>
      <fieldset className="field notify-list">
        <legend className="field-label">{t("Tell me when")}</legend>
        {NOTICE_EVENTS.map((event) => (
          <label key={event} className="check">
            <input
              type="checkbox"
              checked={settings.events[event]}
              disabled={unavailable || !settings.enabled}
              onChange={(input) =>
                change({ ...settings, events: { ...settings.events, [event]: input.target.checked } })
              }
            />
            {t(EVENT_LABEL[event])}
          </label>
        ))}
        <span className="field-hint">
          {t(
            "Only your own conversations, and only while this window is hidden or not focused. Clicking a notification opens its conversation where the system reports the click.",
          )}
        </span>
      </fieldset>
      <div className="notify-settings-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={unavailable || testing}
          onClick={() => {
            setTesting(true);
            setTestError(undefined);
            void sendTestNotification(settings.sound)
              .then(setPermission, (error: unknown) =>
                setTestError(t("Could not show it: {error}", { error: String(error) })),
              )
              .finally(() => setTesting(false));
          }}
        >
          {t("Send test notification")}
        </button>
        {permission !== undefined && permission !== "granted" && (
          <span className="field-hint" role="status">
            {t(PERMISSION_HINT[permission])}
          </span>
        )}
        {testError && (
          <span className="inline-error" role="alert">
            {testError}
          </span>
        )}
      </div>
    </section>
  );
}
