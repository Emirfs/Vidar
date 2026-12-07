/**
 * Phone notifications (Web Push, ADR 0039): turned on from the phone app itself, where the browser
 * subscribes; every window lists the user's phones with what each hears, a test and a remove.
 */
import { PUSH_TOPICS, type PushSubscriptionView, type PushTopic } from "@vidar/protocol";
import { useState } from "react";
import { msg, t } from "./i18n.tsx";
import { pushSupport, rememberedEndpoint, subscribeHere, unsubscribeHere } from "./push.ts";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

const TOPIC_LABEL: Record<PushTopic, string> = {
  waiting: msg("Approvals, questions and goals that wait for me"),
  devices: msg("Devices: online, offline, faults, firmware, incidents"),
  results: msg("Results: tasks, schedules, reports, budgets"),
};

const SUPPORT_HINT: Record<Exclude<ReturnType<typeof pushSupport>, "ok">, string> = {
  local: msg(
    "Turn them on from the phone: open Vidar there through remote access (Settings › Appearance on the phone).",
  ),
  insecure: msg("Phone notifications need the HTTPS address (Tailscale or the Cloudflare tunnel)."),
  unsupported: msg("This browser cannot receive push notifications."),
};

function ErrorLine({ error }: { error: string | undefined }) {
  return error ? (
    <span className="inline-error" role="alert">
      {error}
    </span>
  ) : null;
}

export function PushSettings() {
  const { workspace, request } = useStore();
  const now = useNow(30_000);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const view = workspace?.push;
  const support = pushSupport();
  const here = rememberedEndpoint();
  const subscriptions = view?.subscriptions ?? [];
  const mine = subscriptions.find((sub) => sub.endpoint === here);

  const turnOn = async () => {
    if (!view?.publicKey) return;
    setBusy(true);
    setError(undefined);
    try {
      const sub = await subscribeHere(view.publicKey);
      const ack = await request({ type: "push_subscribe", ...sub, topics: [...PUSH_TOPICS] });
      if (!ack.ok) setError(ack.error ?? t("The request failed."));
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message : "";
      setError(
        reason === "denied"
          ? t("Notifications are blocked for Vidar; allow them in the browser's or the system's settings.")
          : reason === "no-worker"
            ? t("The app's service worker did not start. Close Vidar, open it again and try once more.")
            : t("Could not turn them on: {error}", { error: String(failure) }),
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = useAction(async (sub: PushSubscriptionView) => {
    if (sub.endpoint === here) await unsubscribeHere().catch(() => {});
    return request({ type: "push_unsubscribe", endpoint: sub.endpoint });
  });
  const test = useAction((endpoint: string) => request({ type: "push_test", endpoint }));
  const topics = useAction((endpoint: string, next: PushTopic[]) =>
    request({ type: "push_topics", endpoint, topics: next }),
  );

  return (
    <section className="panel" aria-labelledby="push-title">
      <div className="panel-head">
        <h2 className="panel-title" id="push-title">
          {t("Phone notifications")}
        </h2>
        <span className="panel-note">{t("Even while the app is closed")}</span>
      </div>
      {support === "ok" ? (
        !mine && (
          <div className="notify-settings-actions">
            <button
              type="button"
              className="button button-primary"
              disabled={busy || !view?.publicKey}
              onClick={() => void turnOn()}
            >
              {t("Turn on for this phone")}
            </button>
            <ErrorLine error={error} />
          </div>
        )
      ) : (
        <p className="field-hint">{t(SUPPORT_HINT[support])}</p>
      )}
      {subscriptions.length === 0 ? (
        <p className="muted">{t("No phone gets notifications yet.")}</p>
      ) : (
        <ul className="device-list">
          {subscriptions.map((sub) => (
            <li key={sub.endpoint} className="device-row push-row">
              <div className="device-text">
                <strong>
                  {sub.deviceName}
                  {sub.endpoint === here && ` · ${t("this phone")}`}
                </strong>
                <span className="muted">
                  {sub.lastError
                    ? sub.lastError
                    : sub.lastOkAt
                      ? t("last delivered {time}", { time: timeAgo(sub.lastOkAt, now) })
                      : t("nothing sent yet")}
                </span>
                <fieldset className="field notify-list">
                  {PUSH_TOPICS.map((topic) => (
                    <label key={topic} className="check">
                      <input
                        type="checkbox"
                        checked={sub.topics.includes(topic)}
                        disabled={topics.busy}
                        onChange={(input) =>
                          void topics.trigger(
                            sub.endpoint,
                            input.target.checked
                              ? [...sub.topics, topic]
                              : sub.topics.filter((other) => other !== topic),
                          )
                        }
                      />
                      {t(TOPIC_LABEL[topic])}
                    </label>
                  ))}
                </fieldset>
              </div>
              <div className="row-actions">
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={test.busy}
                  onClick={() => void test.trigger(sub.endpoint)}
                >
                  {t("Send test")}
                </button>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={remove.busy}
                  onClick={() => void remove.trigger(sub)}
                >
                  {t("Remove")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ErrorLine error={test.error ?? topics.error ?? remove.error} />
      <p className="field-hint">
        {t(
          "Sent through the phone browser's push service (Google's on Android), encrypted so only the phone can read them. Quiet hours hold back the inbox's news, except critical incidents. A tap opens the conversation, the device or the inbox.",
        )}
      </p>
    </section>
  );
}
