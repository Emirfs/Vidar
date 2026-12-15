/**
 * Above every page: a critical incident nobody took up rings (a short tone every few seconds) until someone
 * says they are on it (ADR 0022 §10). Reach decides when an escalation rings; this banner only shows it.
 */
import { useEffect, useRef } from "react";
import { locale, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

/** A short ring, every few seconds, while an escalation rings (Web Audio: nothing to download). */
function useRing(on: boolean) {
  const context = useRef<AudioContext | undefined>(undefined);
  useEffect(() => {
    if (!on) return;
    const ring = () => {
      try {
        context.current ??= new AudioContext();
        const audio = context.current;
        for (const [offset, frequency] of [
          [0, 880],
          [0.25, 660],
        ] as const) {
          const oscillator = audio.createOscillator();
          const gain = audio.createGain();
          oscillator.frequency.value = frequency;
          gain.gain.setValueAtTime(0.0001, audio.currentTime + offset);
          gain.gain.exponentialRampToValueAtTime(0.2, audio.currentTime + offset + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + offset + 0.22);
          oscillator.connect(gain).connect(audio.destination);
          oscillator.start(audio.currentTime + offset);
          oscillator.stop(audio.currentTime + offset + 0.25);
        }
      } catch {
        // No sound: the banner still shows.
      }
    };
    ring();
    const timer = window.setInterval(ring, 4_000);
    return () => window.clearInterval(timer);
  }, [on]);
}

/** Above every page: a critical incident nobody took up, ringing until someone does. */
export function EscalationAlert() {
  const { workspace, request } = useStore();
  const nav = useNav();
  const ringing = (workspace?.reach.escalations ?? []).filter(
    (e) => e.step === "ringing" || e.step === "backup",
  );
  useRing(ringing.length > 0);
  const ack = useAction((incidentId: string) => request({ type: "incident_ack", incidentId }));
  if (ringing.length === 0) return null;
  return (
    <div className="ops-alert" role="alert">
      {ringing.map((e) => (
        <div key={e.incidentId} className="ops-alert-row">
          <strong>{t("Critical, nobody took it up:")}</strong> <span>{e.title}</span>
          <span className="muted">
            {" "}
            {t("since {time}", { time: new Date(e.startedAt).toLocaleTimeString(locale()) })}
          </span>
          <span className="row-actions">
            <button
              type="button"
              className="button button-primary"
              disabled={ack.busy}
              onClick={() => void ack.trigger(e.incidentId)}
            >
              {t("I'm on it")}
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={(event) => nav.open({ page: "field", incidentId: e.incidentId }, event)}
            >
              {t("Open")}
            </button>
          </span>
        </div>
      ))}
      {ack.error && <span className="inline-error">{ack.error}</span>}
    </div>
  );
}
