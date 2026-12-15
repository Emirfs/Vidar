/**
 * Keep-warm for new chats (ADR 0028): how long a chat started on this device keeps its prompt cache warm
 * after each turn. Kept in localStorage, like the remembered thinking and approval choices; a new chat gets
 * it with `chat_keep_warm` right after `chat_create`. A chat that keeps its cache warm shows the choice in
 * the panel of its message box's context ring, where it can be changed for that chat alone.
 */
import { useState } from "react";
import { msg, t } from "./i18n.tsx";

const KEEP_WARM_KEY = "vidar.keepWarmMinutes";

/** Keep-warm choices of a chat, in minutes. */
export const KEEP_WARM: readonly [number, string][] = [
  [0, msg("Off")],
  [30, msg("30 minutes")],
  [60, msg("1 hour")],
  [120, msg("2 hours")],
  [240, msg("4 hours")],
];

/** What keep-warm does, for the setting's hint and the context ring's row tooltip. */
export const KEEP_WARM_HINT = msg(
  "Refreshes the prompt cache shortly before it expires, so a reply after a pause reads the conversation cheaply instead of writing it again. Each refresh costs a cache read.",
);

/** The keep-warm minutes new chats on this device start with; 0 (off) until the user picks another. */
export function defaultKeepWarm(): number {
  const stored = Number(localStorage.getItem(KEEP_WARM_KEY));
  return KEEP_WARM.some(([minutes]) => minutes === stored) ? stored : 0;
}

export function KeepWarmSettings() {
  const [minutes, setMinutes] = useState(defaultKeepWarm);
  const change = (next: number) => {
    if (next) localStorage.setItem(KEEP_WARM_KEY, String(next));
    else localStorage.removeItem(KEEP_WARM_KEY);
    setMinutes(next);
  };
  return (
    <section className="panel" aria-labelledby="keep-warm-title">
      <div className="panel-head">
        <h2 className="panel-title" id="keep-warm-title">
          {t("Keep the cache warm")}
        </h2>
        <span className="panel-note">{t("This device")}</span>
      </div>
      <label className="field">
        <span className="field-label">{t("New chats keep their cache warm for")}</span>
        <select value={minutes} onChange={(event) => change(Number(event.target.value))}>
          {KEEP_WARM.map(([value, label]) => (
            <option key={value} value={value}>
              {t(label)}
            </option>
          ))}
        </select>
        <span className="field-hint">{t(KEEP_WARM_HINT)}</span>
      </label>
    </section>
  );
}
