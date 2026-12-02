/**
 * Where an agent could test a mobile or desktop app on this computer (`test_hosts`). It sits under Settings ›
 * Projects, beside the folders those apps live in; it has nothing to do with ESP devices.
 */
import type { TestHost } from "@vidar/protocol";
import { useState } from "react";
import { msg, t } from "./i18n.tsx";
import { servedRemotely } from "./pwa.ts";
import { useStore } from "./store.tsx";
import { useAction } from "./ui.tsx";

const HOST_LABEL: Record<TestHost["kind"], string> = {
  "android-device": msg("Android phone"),
  "android-emulator": msg("Android emulator"),
  "ios-simulator": msg("iOS simulator"),
  "desktop-isolated": msg("Isolated Windows desktop"),
};

/** What this computer has for agent-run app tests; a missing host says exactly what is missing. */
export function TestHostsPanel() {
  const { request, workspace } = useStore();
  const [hosts, setHosts] = useState<TestHost[]>();
  const check = useAction(
    () => request({ type: "test_hosts" }),
    (ack) => setHosts(ack.testHosts ?? []),
  );
  if (servedRemotely || workspace?.team.me.role !== "owner") return null;
  return (
    <section className="panel" aria-labelledby="test-hosts-title">
      <div className="panel-head">
        <h2 className="panel-title" id="test-hosts-title">
          {t("App test hosts")}
        </h2>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={check.busy}
          onClick={() => void check.trigger()}
        >
          {hosts ? t("Check again") : t("Check this computer")}
        </button>
      </div>
      <p className="field-hint">
        {t(
          "Where an agent could test a mobile or desktop app on this computer. A missing host is reported as missing; no test runs on your own desktop or is counted as passed without one.",
        )}
      </p>
      {hosts && (
        <ul className="device-list">
          {hosts.map((host) => (
            <li key={host.kind} className="device-row">
              <div className="device-text">
                <strong>{t(HOST_LABEL[host.kind])}</strong>
                <span className="muted">{host.detail}</span>
              </div>
              <span className="account-status" data-tone={host.state === "ready" ? undefined : "negative"}>
                {host.state === "ready" ? t("Ready") : t("Missing")}
              </span>
            </li>
          ))}
        </ul>
      )}
      {check.error && (
        <span className="inline-error" role="alert">
          {check.error}
        </span>
      )}
    </section>
  );
}
