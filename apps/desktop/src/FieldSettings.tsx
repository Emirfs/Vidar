/**
 * Every switch the field runs on, in one place (Field records › Settings): what is on at a glance with a
 * button to turn it on, then the health checks, the infrastructure checks, and the reports, quiet hours and
 * escalation. The checks' thresholds sit folded under "Advanced", each with its default. Everything here
 * starts off (ADR 0022), so the checklist is how a fresh setup gets going: while the field has no records yet,
 * the Field overview and Field records show it in place of their empty tiles and tabs, with the first step
 * left as the one primary button. The engineer's repository is the engineer bot's own (Bots › its Repository
 * tab), and the bots themselves are on the Bots page.
 */

import {
  BotRole,
  DEFAULT_FIELD_SETTINGS,
  DEFAULT_INFRA_SETTINGS,
  type FieldSettings,
  type GatewayNotify,
  type InfraSettings,
  type ReachSettings,
} from "@vidar/protocol";
import { useState } from "react";
import { useField } from "./fieldData.ts";
import { locale, msg, t } from "./i18n.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

/** The roles `bot_team_create` sets up: every one but a custom bot and a device's own bot. */
const TEAM_ROLES: readonly BotRole[] = BotRole.options.filter(
  (role) => role !== "custom" && role !== "device",
);

interface SetupStep {
  id: string;
  label: string;
  /** What is set now, in a few words. */
  state: string;
  done: boolean;
  /** Turns it on here, or opens where it is set. */
  action?: { label: string; run: () => void };
}

/** The setup steps, what each is set to now, and the action that turns each on. */
export function useFieldSetup() {
  const { request, workspace } = useStore();
  const { go } = useNav();
  const { field } = useField();
  const turnOn = useAction(
    (change: {
      field?: Partial<FieldSettings>;
      infra?: Partial<InfraSettings>;
      reach?: Partial<ReachSettings>;
    }) =>
      change.field
        ? request({ type: "field_settings_set", settings: change.field })
        : change.infra
          ? request({ type: "infra_settings_set", settings: change.infra })
          : request({ type: "reach_settings_set", settings: change.reach ?? {} }),
  );
  if (!workspace) return { steps: [] as SetupStep[], left: 0, turnOn };
  const bots = workspace.bots;
  const team = bots.filter((b) => TEAM_ROLES.includes(b.role));
  const on = team.filter((b) => b.enabled).length;
  const engineer = bots.find((b) => b.role === "engineer");
  const reach = workspace.reach.settings;
  const phones = [workspace.telegram, workspace.whatsapp].filter((g) => g.owner);
  const tells = (key: keyof GatewayNotify) => phones.some((g) => g.notify[key]);
  const steps: SetupStep[] = [
    {
      id: "team",
      label: t("The field operations team"),
      state: team.length === 0 ? t("not set up") : t("{on} of {total} bots on", { on, total: team.length }),
      done: team.length > 0 && on === team.length,
      action: { label: t("Open the crew"), run: () => go({ page: "crew" }) },
    },
    {
      id: "health",
      label: t("Health checks"),
      state: field.settings.enabled ? t("On") : t("Off"),
      done: field.settings.enabled,
      action: { label: t("Turn on"), run: () => void turnOn.trigger({ field: { enabled: true } }) },
    },
    {
      id: "assign",
      label: t("New incidents go to the technician bot"),
      state: field.settings.autoAssign ? t("On") : t("Off"),
      done: field.settings.autoAssign,
      action: { label: t("Turn on"), run: () => void turnOn.trigger({ field: { autoAssign: true } }) },
    },
    {
      id: "infra",
      label: t("Infrastructure checks"),
      state: field.infra.settings.enabled ? t("On") : t("Off"),
      done: field.infra.settings.enabled,
      action: { label: t("Turn on"), run: () => void turnOn.trigger({ infra: { enabled: true } }) },
    },
    {
      id: "repository",
      label: t("The engineer's repository watcher"),
      state: workspace.engineering.settings.enabled ? t("On") : t("Off"),
      done: workspace.engineering.settings.enabled,
      ...(engineer
        ? {
            action: {
              label: t("Open {name}", { name: `@${engineer.handle}` }),
              run: () => go({ page: "crew", botId: engineer.id }),
            },
          }
        : {}),
    },
    {
      id: "reports",
      label: t("Morning and weekly reports"),
      state:
        reach.morningReport && reach.weeklyReport
          ? t("both on")
          : reach.morningReport || reach.weeklyReport
            ? t("one on")
            : t("Off"),
      done: reach.morningReport && reach.weeklyReport,
      action: {
        label: t("Turn on"),
        run: () => void turnOn.trigger({ reach: { morningReport: true, weeklyReport: true } }),
      },
    },
    {
      id: "phone",
      label: t("Incidents and reports on your phone"),
      state:
        phones.length === 0
          ? t("no phone paired")
          : tells("incidents") && tells("reports")
            ? t("On")
            : t("Off"),
      done: tells("incidents") && tells("reports"),
      action: { label: t("Open Telegram & WhatsApp"), run: () => go({ page: "gateways" }) },
    },
  ];
  return { steps, left: steps.filter((s) => !s.done).length, turnOn };
}

/** What is on, what is off, and one button for each step that is not done yet; the first of them is primary. */
export function FieldSetup() {
  const { steps, left, turnOn } = useFieldSetup();
  if (steps.length === 0) return null;
  const next = steps.find((step) => !step.done && step.action);
  return (
    <section className="panel field-setup">
      <h2 className="panel-title">{t("Setup")}</h2>
      <p className="field-hint">
        {left === 0
          ? t("Everything the field runs on is on.")
          : t("Everything starts off. {count} of {total} steps are still off.", {
              count: left,
              total: steps.length,
            })}
      </p>
      <ul className="ops-list">
        {steps.map((step) => (
          <li key={step.id} data-done={step.done || undefined}>
            <span>
              {step.done ? "✓ " : "○ "}
              {step.label}
            </span>
            <span className="muted">{step.state}</span>
            {!step.done && step.action && (
              <button
                type="button"
                className={`button button-small ${step === next ? "button-primary" : "button-secondary"}`}
                disabled={turnOn.busy}
                onClick={step.action.run}
              >
                {step.action.label}
              </button>
            )}
          </li>
        ))}
      </ul>
      {turnOn.error && <span className="inline-error">{turnOn.error}</span>}
    </section>
  );
}

/** Field records › Settings. */
export function FieldSettingsTab() {
  const { workspace } = useStore();
  return (
    <>
      <FieldSetup />
      <HealthSettings />
      <InfraSettingsPanel />
      {workspace && <ReachSettingsForm settings={workspace.reach.settings} />}
    </>
  );
}

// Health checks.

const NUMBER_SETTINGS: [keyof FieldSettings, string, number, number][] = [
  ["scanMinutes", msg("Check every (minutes)"), 1, 120],
  ["offlineMinutes", msg("Offline after (minutes)"), 3, 1_440],
  ["criticalOfflineMinutes", msg("Critical after (minutes)"), 5, 10_080],
  ["flapCount", msg("Drops in an hour that count as flapping"), 2, 50],
  ["weakSignalDbm", msg("Weak signal below (dBm)"), -100, -40],
];
const SWITCH_SETTINGS: [keyof FieldSettings, string][] = [
  ["enabled", msg("Run the health checks")],
  ["forecast", msg("Warn before a device fails (signal getting weaker, restarts getting frequent)")],
  ["autoAssign", msg("Hand new incidents to the field technician bot (firmware suspicions to the engineer)")],
  ["dailyBackup", msg("Back up every online device once a day")],
];

function HealthSettings() {
  const { request } = useStore();
  const { field } = useField();
  const now = useNow(30_000);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const save = useAction(
    (change: Partial<FieldSettings>) => request({ type: "field_settings_set", settings: change }),
    () => setDraft({}),
  );
  const scan = useAction(() => request({ type: "field_scan" }));
  const settings = field.settings;
  return (
    <section className="panel bots-form">
      <h2 className="panel-title bots-form-wide">{t("Health checks")}</h2>
      {!settings.enabled && (
        <p className="field-hint bots-form-wide health-off">
          {t(
            "The health checks are off. Once on, every problem they find opens an incident at once, reaches your Inbox and, with Field incidents switched on, your phone; devices that are down now count too.",
          )}
        </p>
      )}
      <p className="field-hint bots-form-wide">
        {field.lastScanAt
          ? t("Last check {ago}.", { ago: timeAgo(field.lastScanAt, now) })
          : t("Not checked yet since the service started.")}{" "}
        {t(
          "Each problem opens an incident; it is resolved by itself when the problem is gone. Devices and sites in maintenance are left out.",
        )}
      </p>
      {SWITCH_SETTINGS.map(([key, label]) => (
        <label key={key} className="check bots-form-wide">
          <input
            type="checkbox"
            checked={Boolean(settings[key])}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ [key]: event.target.checked })}
          />
          {t(label)}
        </label>
      ))}
      <details className="field-advanced bots-form-wide">
        <summary>{t("Advanced")}</summary>
        <div className="bots-form">
          {NUMBER_SETTINGS.map(([key, label, min, max]) => (
            <label key={key} className="field">
              <span className="field-label">{t(label)}</span>
              <input
                type="number"
                min={min}
                max={max}
                value={draft[key] ?? String(settings[key])}
                onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                onBlur={() => {
                  const value = Number.parseInt(draft[key] ?? "", 10);
                  if (Number.isFinite(value) && value !== settings[key]) void save.trigger({ [key]: value });
                }}
              />
              <span className="field-hint">
                {t("Default: {value}", { value: String(DEFAULT_FIELD_SETTINGS[key]) })}
              </span>
            </label>
          ))}
        </div>
      </details>
      <div className="row-actions bots-form-wide">
        <button
          type="button"
          className="button button-secondary"
          disabled={scan.busy}
          onClick={() => void scan.trigger()}
        >
          {t("Check now")}
        </button>
        {(save.error ?? scan.error) && <span className="inline-error">{save.error ?? scan.error}</span>}
      </div>
    </section>
  );
}

// Infrastructure.

const INFRA_NUMBERS: [keyof InfraSettings, string, number, number][] = [
  ["scanMinutes", msg("Check every (minutes)"), 1, 120],
  ["diskFreePercent", msg("Disk low below (% free)"), 1, 50],
  ["memoryFreePercent", msg("Memory low below (% free)"), 1, 50],
  ["cpuPercent", msg("CPU busy above (%, two checks)"), 50, 100],
  ["brokerLatencyMs", msg("Broker slow above (ms)"), 50, 30_000],
  ["certDays", msg("Certificate warning (days before)"), 1, 365],
];
const INFRA_TEXTS: [keyof InfraSettings, string, string][] = [
  ["internetTarget", msg("Way out to the internet (host:port, empty: not checked)"), "1.1.1.1:443"],
  ["dnsName", msg("Name looked up for DNS (empty: not checked)"), "example.com"],
];

const bytes = (value: number) =>
  value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GB` : `${Math.round(value / 1024 ** 2)} MB`;

function InfraSettingsPanel() {
  const { request } = useStore();
  const { field } = useField();
  const now = useNow(30_000);
  const { settings, reading } = field.infra;
  const [draft, setDraft] = useState<Record<string, string>>({});
  const save = useAction(
    (change: Partial<InfraSettings>) => request({ type: "infra_settings_set", settings: change }),
    () => setDraft({}),
  );
  const scan = useAction(() => request({ type: "infra_scan" }));
  const commit = (key: keyof InfraSettings, value: InfraSettings[keyof InfraSettings]) => {
    if (JSON.stringify(value) !== JSON.stringify(settings[key])) void save.trigger({ [key]: value });
  };
  return (
    <>
      <section className="panel bots-form">
        <h2 className="panel-title bots-form-wide">{t("Infrastructure")}</h2>
        {!settings.enabled && (
          <p className="field-hint bots-form-wide health-off">
            {t(
              "The infrastructure checks are off. Once on, what they find opens incidents for the infrastructure bot (@infra, else the lead) and reaches your Inbox and phone like the field's.",
            )}
          </p>
        )}
        <label className="check bots-form-wide">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ enabled: event.target.checked })}
          />
          {t("Run the infrastructure checks")}
        </label>
        <details className="field-advanced bots-form-wide">
          <summary>{t("Advanced")}</summary>
          <div className="bots-form">
            {INFRA_NUMBERS.map(([key, label, min, max]) => (
              <label key={key} className="field">
                <span className="field-label">{t(label)}</span>
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={draft[key] ?? String(settings[key])}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                  onBlur={() => {
                    const value = Number(draft[key] ?? "");
                    if (draft[key] !== undefined && Number.isFinite(value)) commit(key, value);
                  }}
                />
                <span className="field-hint">
                  {t("Default: {value}", { value: String(DEFAULT_INFRA_SETTINGS[key]) })}
                </span>
              </label>
            ))}
            {INFRA_TEXTS.map(([key, label, placeholder]) => (
              <label key={key} className="field">
                <span className="field-label">{t(label)}</span>
                <input
                  value={draft[key] ?? String(settings[key])}
                  placeholder={placeholder}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                  onBlur={() => {
                    if (draft[key] !== undefined) commit(key, draft[key].trim());
                  }}
                />
                <span className="field-hint">
                  {t("Default: {value}", { value: String(DEFAULT_INFRA_SETTINGS[key]) })}
                </span>
              </label>
            ))}
            <label className="field bots-form-wide">
              <span className="field-label">
                {t("More TLS certificates to watch (host:port, one per line)")}
              </span>
              <textarea
                rows={2}
                value={draft.certHosts ?? settings.certHosts.join("\n")}
                onChange={(event) => setDraft({ ...draft, certHosts: event.target.value })}
                onBlur={() => {
                  if (draft.certHosts !== undefined)
                    commit(
                      "certHosts",
                      draft.certHosts
                        .split("\n")
                        .map((line) => line.trim())
                        .filter(Boolean),
                    );
                }}
              />
            </label>
          </div>
        </details>
        <div className="row-actions bots-form-wide">
          <button
            type="button"
            className="button button-secondary"
            disabled={scan.busy}
            onClick={() => void scan.trigger()}
          >
            {scan.busy ? t("Checking…") : t("Check now")}
          </button>
          {(save.error ?? scan.error) && <span className="inline-error">{save.error ?? scan.error}</span>}
        </div>
      </section>
      {reading ? (
        <section className="panel">
          <h2 className="panel-title">
            {t("Latest reading")} · {timeAgo(reading.at, now)}
          </h2>
          <table className="field-boxes infra-reading">
            <tbody>
              {reading.brokers.map((broker) => (
                <tr key={`${broker.host}:${broker.port}`}>
                  <th scope="row">{t("Broker {host}:{port}", { host: broker.host, port: broker.port })}</th>
                  <td data-ok={broker.state === "connected" || undefined}>
                    {broker.state}
                    {broker.connectMs === undefined ? "" : ` · TCP ${Math.round(broker.connectMs)} ms`}
                    {broker.error ? ` · ${broker.error}` : ""}
                  </td>
                </tr>
              ))}
              {reading.disk && (
                <tr>
                  <th scope="row">{t("Disk ({path})", { path: reading.disk.path })}</th>
                  <td>
                    {t("{free} free of {total} ({percent}%)", {
                      free: bytes(reading.disk.freeBytes),
                      total: bytes(reading.disk.totalBytes),
                      percent: reading.disk.freePercent.toFixed(1),
                    })}
                  </td>
                </tr>
              )}
              <tr>
                <th scope="row">{t("RAM")}</th>
                <td>
                  {t("{free} free of {total} ({percent}%)", {
                    free: bytes(reading.memory.freeBytes),
                    total: bytes(reading.memory.totalBytes),
                    percent: reading.memory.freePercent.toFixed(1),
                  })}
                </td>
              </tr>
              <tr>
                <th scope="row">CPU</th>
                <td>
                  {reading.cpuPercent === undefined
                    ? t("known from the second check")
                    : t("{percent}% busy", { percent: Math.round(reading.cpuPercent) })}
                </td>
              </tr>
              {reading.internet && (
                <tr>
                  <th scope="row">{t("Internet")}</th>
                  <td data-ok={reading.internet.ok || undefined}>
                    {reading.internet.ok
                      ? t("reachable · {ms} ms", { ms: Math.round(reading.internet.ms ?? 0) })
                      : reading.internet.error}
                  </td>
                </tr>
              )}
              {reading.dns && (
                <tr>
                  <th scope="row">DNS</th>
                  <td data-ok={reading.dns.ok || undefined}>
                    {reading.dns.ok
                      ? t("answers · {ms} ms", { ms: Math.round(reading.dns.ms ?? 0) })
                      : reading.dns.error}
                  </td>
                </tr>
              )}
              {reading.certs.map((cert) => (
                <tr key={`cert:${cert.host}:${cert.port}`}>
                  <th scope="row">{t("Certificate {host}:{port}", { host: cert.host, port: cert.port })}</th>
                  <td>
                    {cert.error ??
                      t("until {date} ({days} days)", {
                        date: new Date(cert.validTo ?? "").toLocaleDateString(locale()),
                        days: Math.floor(cert.daysLeft ?? 0),
                      })}
                  </td>
                </tr>
              ))}
              <tr>
                <th scope="row">{t("This service")}</th>
                <td>
                  {t("up {hours} h · {memory} · event loop {ms} ms late", {
                    hours: Math.round(reading.service.uptimeSeconds / 3600),
                    memory: bytes(reading.service.rssBytes),
                    ms: Math.round(reading.service.eventLoopLagMs),
                  })}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      ) : (
        <p className="muted agent-quiet">
          {t("Not read yet: Check now reads it, even while the checks are off.")}
        </p>
      )}
    </>
  );
}

// Reports, quiet hours and escalation.

const DAYS = [
  msg("Sunday"),
  msg("Monday"),
  msg("Tuesday"),
  msg("Wednesday"),
  msg("Thursday"),
  msg("Friday"),
  msg("Saturday"),
];

function ReachSettingsForm({ settings }: { settings: ReachSettings }) {
  const { request, workspace } = useStore();
  const save = useAction((change: Partial<ReachSettings>) =>
    request({ type: "reach_settings_set", settings: change }),
  );
  const members = (workspace?.team.users ?? []).filter((u) => u.id !== workspace?.team.me.userId);
  const check = (key: "morningReport" | "weeklyReport" | "quietHours" | "escalate", label: string) => (
    <label className="check bots-form-wide">
      <input
        type="checkbox"
        checked={settings[key]}
        disabled={save.busy}
        onChange={(e) => void save.trigger({ [key]: e.target.checked })}
      />
      {label}
    </label>
  );
  const time = (key: "morningAt" | "quietFrom" | "quietTo", label: string) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        type="time"
        value={settings[key]}
        disabled={save.busy}
        onChange={(e) => e.target.value && void save.trigger({ [key]: e.target.value })}
      />
    </label>
  );
  return (
    <section className="panel bots-form">
      <h2 className="panel-title bots-form-wide">{t("Reports and alerts")}</h2>
      <p className="field-hint bots-form-wide">
        {t(
          "All of these start off. Reports go to your Inbox and, with Reports switched on for a gateway, your phone.",
        )}
      </p>
      {check("morningReport", t("Morning report: the last day, what is open and who it waits on"))}
      {time("morningAt", t("Report time"))}
      {check(
        "weeklyReport",
        t("Weekly reliability report: uptime per device and site, repairs, forecasts, the team's work"),
      )}
      <label className="field">
        <span className="field-label">{t("Weekly on")}</span>
        <select
          value={settings.weeklyDay}
          disabled={save.busy}
          onChange={(e) => void save.trigger({ weeklyDay: Number(e.target.value) })}
        >
          {DAYS.map((day, index) => (
            <option key={day} value={index}>
              {t(day)}
            </option>
          ))}
        </select>
      </label>
      {check(
        "quietHours",
        t("Quiet hours: only critical incidents reach the phone; the rest come as one message after"),
      )}
      {time("quietFrom", t("Quiet from"))}
      {time("quietTo", t("Quiet until"))}
      {check("escalate", t("Escalate critical incidents nobody takes up"))}
      <label className="field">
        <span className="field-label">{t("Each step after (minutes)")}</span>
        <input
          type="number"
          min={5}
          max={240}
          defaultValue={settings.escalateMinutes}
          key={settings.escalateMinutes}
          onBlur={(e) => {
            const value = Number.parseInt(e.target.value, 10);
            if (Number.isFinite(value) && value !== settings.escalateMinutes)
              void save.trigger({ escalateMinutes: value });
          }}
        />
      </label>
      <label className="field">
        <span className="field-label">{t("Then tell")}</span>
        <select
          value={settings.backupUserId ?? ""}
          disabled={save.busy}
          onChange={(e) => void save.trigger({ backupUserId: e.target.value })}
        >
          <option value="">{t("Nobody (the app keeps ringing)")}</option>
          {members.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      </label>
      <p className="field-hint bots-form-wide">
        {t(
          "The ladder: the incident reaches your Inbox and phone; after one step a voice note goes to the phone; after two this app rings; after three the person above is told. Take it up with “I'm on it”, /ack <id> from the phone, or any change to the incident. Phones cannot be called: the gateways only send messages.",
        )}
      </p>
      {save.error && <span className="inline-error bots-form-wide">{save.error}</span>}
    </section>
  );
}
