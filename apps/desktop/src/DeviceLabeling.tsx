/**
 * Key labeling on a listener box (ESP 0.8.0, ADR 0040), all by buttons: pick the remote key you are about to
 * press, press it once on the remote, pick what the air conditioner's screen shows. The box keeps the bus
 * frames around the press and shows, per frame family, which bytes changed; this panel drives the same run as
 * the box's own page in the field (its network can be opened from here). Finished runs land in the device's
 * home, `labels/labels.jsonl`, where its bot reads them.
 */
import { LABEL_KEYS, LABEL_NONE } from "@vidar/devices/catalog";
import type { DeviceRequestMessage, DeviceSummary } from "@vidar/protocol";
import { useCallback, useEffect, useState } from "react";
import { msg, t } from "./i18n.tsx";
import { useStore } from "./store.tsx";

const KEY_TITLES: Record<string, string> = {
  power: msg("Power (on/off)"),
  temp_up: msg("Temperature +"),
  temp_down: msg("Temperature −"),
  mode: msg("Mode"),
  fan: msg("Fan speed"),
  swing: msg("Swing"),
  turbo: msg("Turbo"),
  sleep: msg("Sleep"),
  timer: msg("Timer"),
  other: msg("Another key"),
};
const VALUE_TITLES: Record<string, string> = {
  on: msg("On"),
  off: msg("Off"),
  cool: msg("Cool"),
  heat: msg("Heat"),
  fan: msg("Fan"),
  dry: msg("Dry"),
  auto: msg("Auto"),
  low: msg("Low"),
  mid: msg("Medium"),
  high: msg("High"),
  moving: msg("Moving"),
  fixed: msg("Fixed"),
  pressed: msg("Pressed"),
  [LABEL_NONE]: msg("No change on the screen"),
};
const STATUS_TITLES: Record<string, string> = {
  done: msg("done"),
  cancelled: msg("cancelled"),
  no_value: msg("no screen value"),
  replaced: msg("closed by the next key"),
};

interface LabelFamily {
  f: string;
  b?: string;
  a?: string;
  ms?: number;
  d?: [number, string, string][];
}
interface LabelRun {
  n: number;
  key: string;
  value?: string;
  status: string;
  age_ms?: number;
  frames?: boolean;
  seen?: number;
  fams?: LabelFamily[];
}
interface LabelState {
  ok?: boolean;
  error?: string;
  window_ms?: number;
  sent?: number;
  run?: LabelRun;
  last?: LabelRun;
}

const keyTitle = (key: string) => t(KEY_TITLES[key] ?? key);
const valueTitle = (value: string) => (VALUE_TITLES[value] ? t(VALUE_TITLES[value]) : value);
const valuesOf = (key: string) => [...(LABEL_KEYS.find((k) => k.key === key)?.values ?? []), LABEL_NONE];

/** What changed on the bus after the press, one line per frame family. */
function Changes({ run }: { run: LabelRun }) {
  if (run.frames === false)
    return <p className="muted">{t("This board keeps no bus frames: only the label is recorded.")}</p>;
  const changed = (run.fams ?? []).filter((family) => family.a);
  if (changed.length === 0)
    return <p className="muted">{t("No frame has changed yet ({count} read).", { count: run.seen ?? 0 })}</p>;
  return (
    <ul className="label-changes">
      {changed.map((family) => (
        <li key={family.f}>
          <code>{family.f}</code>{" "}
          {family.d?.length
            ? family.d.map(([index, before, after]) => (
                <span key={index} className="label-byte">
                  b{index} <b>{before}</b>→<b>{after}</b>
                </span>
              ))
            : family.b
              ? t("length changed")
              : t("new frame")}
          {family.ms !== undefined && <span className="muted"> · {(family.ms / 1000).toFixed(1)} s</span>}
        </li>
      ))}
    </ul>
  );
}

export function DeviceLabeling({ device }: { device: DeviceSummary }) {
  const { request } = useStore();
  const [state, setState] = useState<LabelState>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [network, setNetwork] = useState<Record<string, unknown>>();
  const [asked, setAsked] = useState(false);

  const send = useCallback(
    async (message: DeviceRequestMessage) => {
      const ack = await request({ type: "device_request", deviceId: device.id, message });
      return (ack.reply ?? {}) as Record<string, unknown>;
    },
    [request, device.id],
  );
  const label = useCallback(
    async (message: Omit<Extract<DeviceRequestMessage, { type: "label" }>, "type">, quiet = false) => {
      if (!quiet) setBusy(true);
      try {
        const reply = (await send({ type: "label", ...message })) as LabelState;
        if (reply.error === "unknown_type") {
          setError(t("This box's firmware has no labeling yet: it needs ESP 0.8.0."));
          return;
        }
        setState(reply);
        setError(reply.ok === false && reply.error ? reply.error : undefined);
      } catch (failure) {
        if (!quiet) setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (!quiet) setBusy(false);
      }
    },
    [send],
  );

  useEffect(() => {
    if (device.online) void label({ op: "state" }, true);
  }, [device.online, label]);
  const active = state?.run !== undefined;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void label({ op: "state" }, true), 1000);
    return () => clearInterval(timer);
  }, [active, label]);

  const run = state?.run;
  const last = state?.last;
  const left =
    run && state?.window_ms ? Math.max(0, Math.ceil((state.window_ms - (run.age_ms ?? 0)) / 1000)) : 0;

  return (
    <div className="esp-detail-section label-panel">
      {!device.online && (
        <p className="muted">{t("The box is offline. Its own page works without Vidar.")}</p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {(!run || run.value) && (
        <section aria-label={t("Which key will you press?")}>
          <h3 className="label-step">{t("1 · Which key will you press?")}</h3>
          <div className="label-keys">
            {LABEL_KEYS.map(({ key }) => (
              <button
                key={key}
                type="button"
                className="label-button"
                disabled={busy || !device.online}
                onClick={() => void label({ op: "press", key })}
              >
                {keyTitle(key)}
              </button>
            ))}
          </div>
          {run?.value && left > 0 && (
            <p className="field-hint">
              {t("Wait {count} s before the next key so late frames still count for this one.", {
                count: left,
              })}
            </p>
          )}
        </section>
      )}
      {run && (
        <section aria-label={t("The run in progress")}>
          <p className="muted">{t("Now press it once on the remote:")}</p>
          <p className="label-key-now">{keyTitle(run.key)}</p>
          <h3 className="label-step">{t("Bytes that changed on the bus")}</h3>
          <Changes run={run} />
          <h3 className="label-step">{t("2 · What does the AC's screen show?")}</h3>
          <div className="label-keys">
            {valuesOf(run.key).map((value) => (
              <button
                key={value}
                type="button"
                className="label-button"
                aria-pressed={run.value === value}
                disabled={busy}
                onClick={() => void label({ op: "value", value })}
              >
                {valueTitle(value)}
              </button>
            ))}
          </div>
          {run.value && (
            <p className="field-hint">
              {left > 0
                ? t("Saved: {value}. The bus is watched {count} s more.", {
                    value: valueTitle(run.value),
                    count: left,
                  })
                : t("Saved: {value}.", { value: valueTitle(run.value) })}
            </p>
          )}
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={busy}
            onClick={() => void label({ op: "cancel" })}
          >
            {t("Cancel this key")}
          </button>
        </section>
      )}
      {last && (
        <section className="label-last" aria-label={t("Last run")}>
          <h3 className="label-step">{t("Last run")}</h3>
          <p>
            <b>
              {keyTitle(last.key)} → {last.value ? valueTitle(last.value) : "—"}
            </b>{" "}
            <span className="muted">
              #{last.n} · {t(STATUS_TITLES[last.status] ?? last.status)} ·{" "}
              {(state?.sent ?? 0) >= last.n ? t("in Vidar") : t("goes to Vidar when the box is online")}
            </span>
          </p>
          <Changes run={last} />
        </section>
      )}
      <section aria-label={t("In the field")}>
        <h3 className="label-step">{t("In the field")}</h3>
        <p className="field-hint">
          {t(
            "Without Vidar, join the box's own network with a phone: its page has the same buttons and a Wi-Fi setup. The network is open 10 minutes after power-on, or after holding BOOT for 3 s.",
          )}
        </p>
        <div className="row-actions">
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={!device.online}
            onClick={() =>
              void send({ type: "wifi", op: "ap_open" })
                .then(setNetwork)
                .catch((failure: unknown) => setError(String(failure)))
            }
          >
            {t("Open the box's network")}
          </button>
          {device.chatId && (
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={asked}
              onClick={() =>
                void request({
                  type: "chat_send",
                  chatId: device.chatId as string,
                  text: t(
                    "Decode the key labeling runs in labels/labels.jsonl: which frame family and bytes carry power, mode, set temperature, fan and swing. Write what you find to a protocol card, guesses marked as guesses.",
                  ),
                }).then(() => setAsked(true))
              }
            >
              {asked ? t("Sent to its agent") : t("Have its agent decode the runs")}
            </button>
          )}
        </div>
        {typeof network?.ap_ssid === "string" && (
          <p className="mono">
            {network.ap_ssid} · {String(network.ap_pass ?? "")} · http://192.168.4.1
          </p>
        )}
      </section>
    </div>
  );
}
