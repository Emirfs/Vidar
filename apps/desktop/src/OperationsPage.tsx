/**
 * The field overview (ADR 0022, phase 7): every site and device, open incidents, maintenance, rollouts (run
 * from the Devices page) and what each bot is doing, live on one screen, and the morning and weekly reports.
 * Its counters show only while something counts; with nothing open one "All clear" line stands in for them,
 * and while the field has no records and its setup is not done, the setup checklist does. Their settings
 * are in Field records › Settings.
 */

import {
  DEFAULT_FIELD_SETTINGS,
  DEFAULT_INFRA_SETTINGS,
  DEFAULT_REACH_SETTINGS,
  type DeviceSummary,
  type FieldView,
  type Incident,
  type ReachView,
  type Report,
} from "@vidar/protocol";
import { useEffect, useRef, useState } from "react";
import { STATE_LABEL, TRIGGER_LABEL } from "./BotsPage.tsx";
import { SEVERITY_LABEL, STATUS_LABEL } from "./FieldPage.tsx";
import { FieldSetup, useFieldSetup } from "./FieldSettings.tsx";
import { locale, msg, percent, plural, t } from "./i18n.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { ROLLOUT_STATUS_LABEL } from "./Rollouts.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

type OpsTab = "board" | "reports";

const EMPTY_FIELD: FieldView = {
  sites: [],
  boxes: [],
  maintenance: [],
  incidents: [],
  settings: DEFAULT_FIELD_SETTINGS,
  rollouts: [],
  infra: { settings: DEFAULT_INFRA_SETTINGS },
  ops: { workOrders: [], notices: [], stock: [] },
};
const EMPTY_REACH: ReachView = {
  settings: DEFAULT_REACH_SETTINGS,
  reports: [],
  escalations: [],
  held: 0,
  quietNow: false,
};

const ESCALATION_STEP_LABEL: Record<ReachView["escalations"][number]["step"], string> = {
  notified: msg("notified"),
  voice: msg("voice note"),
  ringing: msg("ringing"),
  backup: msg("backup told"),
};

const SEVERITY_RANK: Record<Incident["severity"], number> = { critical: 0, warning: 1, info: 2 };

/** A box's state on the board, worst first: in maintenance, a critical incident, offline, an incident, fine. */
function boxState(device: DeviceSummary, incidents: Incident[], maintained: boolean) {
  if (maintained) return { key: "maintenance", label: t("In maintenance") };
  if (incidents.some((i) => i.severity === "critical"))
    return { key: "critical", label: t("Critical incident") };
  if (!device.online) return { key: "offline", label: t("Offline") };
  if (incidents.length > 0)
    return {
      key: "incident",
      label: plural(incidents.length, "{count} open incident", "{count} open incidents"),
    };
  return { key: "ok", label: t("Online") };
}

function Board({ field, reach }: { field: FieldView; reach: ReachView }) {
  const { workspace } = useStore();
  const nav = useNav();
  const now = useNow(30_000);
  const setup = useFieldSetup();
  const devices = workspace?.devices.list ?? [];
  // The team: device bots show with their devices above, not here a second time.
  const bots = (workspace?.bots ?? []).filter((bot) => !bot.deviceId);
  const open = field.incidents
    .filter((i) => i.status !== "resolved")
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.updatedAt.localeCompare(a.updatedAt),
    );
  const siteOf = (deviceId: string) => field.boxes.find((b) => b.deviceId === deviceId)?.siteId;
  const maintained = (deviceId: string) =>
    field.maintenance.some(
      (m) =>
        (m.target.kind === "device" && m.target.id === deviceId) ||
        (m.target.kind === "site" && m.target.id === siteOf(deviceId)),
    );
  const groups = [
    ...field.sites.map((site) => ({
      id: site.id,
      name: site.name,
      detail: site.customer,
      devices: devices.filter((d) => siteOf(d.id) === site.id),
    })),
    { id: "", name: t("No site"), detail: "", devices: devices.filter((d) => !siteOf(d.id)) },
  ].filter((g) => g.id !== "" || g.devices.length > 0);
  const running = field.rollouts.filter((r) => r.status === "running" || r.status === "paused");
  const counters: [string, number, boolean][] = [
    [msg("Open incidents"), open.length, false],
    [msg("Critical"), open.filter((i) => i.severity === "critical").length, true],
    [msg("Devices offline"), devices.filter((d) => !d.online).length, true],
    [msg("In maintenance"), field.maintenance.length, false],
    [
      msg("Work orders open"),
      field.ops.workOrders.filter((o) => o.status === "open" || o.status === "scheduled").length,
      false,
    ],
    [msg("Notices waiting"), field.ops.notices.filter((n) => n.status === "draft").length, false],
  ];
  // No record of any kind yet and the setup not done: the checklist says what to do first.
  const fresh =
    setup.left > 0 &&
    field.incidents.length === 0 &&
    field.ops.workOrders.length === 0 &&
    field.ops.notices.length === 0 &&
    field.sites.length === 0 &&
    field.maintenance.length === 0 &&
    field.ops.stock.length === 0;
  return (
    <>
      {fresh ? (
        <FieldSetup />
      ) : counters.every(([, value]) => value === 0) ? (
        <p className="ops-all-clear">
          {t("All clear: nothing open, no device offline, nothing in maintenance.")}
        </p>
      ) : (
        <div className="ops-counters">
          {counters.map(([label, value, alarming]) => (
            <div key={label} className={`ops-counter${alarming && value > 0 ? " ops-counter-alarm" : ""}`}>
              <span className="ops-counter-value">{value}</span>
              <span className="ops-counter-label">{t(label)}</span>
            </div>
          ))}
        </div>
      )}
      {reach.quietNow && (
        <p className="field-hint">
          {t("Quiet hours: only critical incidents reach your phone now")}
          {reach.held > 0
            ? `; ${plural(reach.held, "{count} item waits for the morning", "{count} items wait for the morning")}`
            : ""}
          .
        </p>
      )}
      <div className="ops-grid">
        <section className="panel ops-sites">
          <h2 className="panel-title">{t("Sites and devices")}</h2>
          {groups.length === 0 ? (
            <p className="muted">{t("No devices yet: add them on the Devices page.")}</p>
          ) : (
            groups.map((group) => (
              <div key={group.id || "none"} className="ops-site">
                <div className="ops-site-name">
                  <strong>{group.name}</strong>
                  {group.detail && <span className="muted"> · {group.detail}</span>}
                </div>
                <ul className="ops-boxes">
                  {group.devices.map((device) => {
                    const own = open.filter((i) => i.deviceId === device.id);
                    const state = boxState(device, own, maintained(device.id));
                    return (
                      <li key={device.id}>
                        <button
                          type="button"
                          className={`ops-box ops-box-${state.key}`}
                          title={`${device.label}: ${state.label}`}
                          onClick={(event) =>
                            nav.open(
                              own[0] ? { page: "field", incidentId: own[0].id } : { page: "devices" },
                              event,
                            )
                          }
                        >
                          <span className="ops-box-dot" aria-hidden="true" />
                          <span className="ops-box-name">{device.label}</span>
                          <span className="ops-box-state">{state.label}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </section>
        <section className="panel">
          <h2 className="panel-title">{t("Open incidents")}</h2>
          {open.length === 0 ? (
            <p className="muted">{t("Nothing open.")}</p>
          ) : (
            <ul className="ops-list">
              {open.slice(0, 12).map((incident) => {
                const bot = bots.find((b) => b.id === incident.botId);
                const escalation = reach.escalations.find((e) => e.incidentId === incident.id);
                return (
                  <li key={incident.id}>
                    <button
                      type="button"
                      className="link-button"
                      onClick={(event) => nav.open({ page: "field", incidentId: incident.id }, event)}
                    >
                      {incident.title}
                    </button>
                    <span className="muted">
                      {[
                        t(SEVERITY_LABEL[incident.severity]),
                        t(STATUS_LABEL[incident.status]),
                        bot ? `@${bot.handle}` : t("no bot"),
                        t("updated {ago}", { ago: timeAgo(incident.updatedAt, now) }),
                        escalation && escalation.step !== "notified"
                          ? t("escalation: {step}", { step: t(ESCALATION_STEP_LABEL[escalation.step]) })
                          : undefined,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {(field.maintenance.length > 0 || running.length > 0) && (
            <>
              <h2 className="panel-title">{t("Under way")}</h2>
              <ul className="ops-list">
                {field.maintenance.map((m) => (
                  <li key={m.id}>
                    <span>{t("Maintenance: {title}", { title: m.title })}</span>
                    <span className="muted">
                      {t("until {time}", { time: new Date(m.until).toLocaleString(locale()) })}
                    </span>
                  </li>
                ))}
                {running.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      className="link-button"
                      onClick={(event) => nav.open({ page: "devices" }, event)}
                    >
                      {t("Rollout {version} ({status})", {
                        version: r.version,
                        status: t(ROLLOUT_STATUS_LABEL[r.status]),
                      })}
                    </button>
                    <span className="muted">
                      {t("{done} of {total} devices done", {
                        done: r.steps.filter((s) => s.state === "healthy").length,
                        total: r.steps.length,
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        <section className="panel">
          <h2 className="panel-title">{t("The team now")}</h2>
          {bots.length === 0 ? (
            <p className="muted">{t("No bots yet: set up the field operations team on the Bots page.")}</p>
          ) : (
            <ul className="ops-list">
              {bots.map((bot) => (
                <li key={bot.id}>
                  <button
                    type="button"
                    className="link-button"
                    onClick={(event) => nav.open({ page: "bots", botId: bot.id }, event)}
                  >
                    @{bot.handle}
                  </button>
                  <span className="muted">
                    {[
                      t(STATE_LABEL[!bot.enabled ? "off" : bot.paused ? "paused" : bot.state]),
                      bot.cards > 0 ? plural(bot.cards, "{count} card", "{count} cards") : undefined,
                      field.incidents.filter((i) => i.botId === bot.id && i.status !== "resolved").length > 0
                        ? plural(
                            field.incidents.filter((i) => i.botId === bot.id && i.status !== "resolved")
                              .length,
                            "{count} incident",
                            "{count} incidents",
                          )
                        : undefined,
                      bot.lastWakeAt
                        ? t("woke {ago}", { ago: timeAgo(bot.lastWakeAt, now) }) +
                          (bot.lastTrigger ? ` (${t(TRIGGER_LABEL[bot.lastTrigger])})` : "")
                        : undefined,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}

/** Uptime per box, lowest first: one series, so no legend; the numbers are in the table below it. */
function UptimeChart({ report }: { report: Report }) {
  const boxes = report.facts.boxes
    .filter((b) => b.uptimePercent !== undefined)
    .sort((a, b) => (a.uptimePercent ?? 0) - (b.uptimePercent ?? 0));
  if (boxes.length === 0) return null;
  return (
    <figure className="ops-chart">
      <figcaption>
        {report.kind === "weekly" ? t("Uptime per device, last 7 days") : t("Uptime per device, last day")}
      </figcaption>
      <ul className="ops-bars">
        {boxes.map((b) => (
          <li
            key={b.deviceId}
            title={t("{label}: {percent}% online", { label: b.label, percent: b.uptimePercent ?? 0 })}
          >
            <span className="ops-bar-label">{b.label}</span>
            <span className="ops-bar-track">
              <span className="ops-bar" style={{ width: `${Math.max(1, b.uptimePercent ?? 0)}%` }} />
            </span>
            <span className="ops-bar-value">{percent(b.uptimePercent ?? 0)}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

function ReportDetail({ report }: { report: Report }) {
  const { facts } = report;
  return (
    <article className="panel ops-report">
      <header className="field-order-head">
        <strong>
          {report.kind === "morning" ? t("Morning report") : t("Weekly reliability report")} ·{" "}
          {new Date(report.createdAt).toLocaleString(locale())}
        </strong>
        <span className="muted">
          {report.deliveredAt
            ? t("by {name}", { name: report.by })
            : t("@lead is writing it (the counted facts go out by themselves)")}
        </span>
      </header>
      <MarkdownText text={report.text} />
      <UptimeChart report={report} />
      {(facts.boxes.length > 0 || facts.sites.length > 0) && (
        <div className="table-scroll">
          <table className="field-boxes">
            <thead>
              <tr>
                <th scope="col">{t("Device or site")}</th>
                <th scope="col">{t("Uptime")}</th>
                <th scope="col">{t("Incidents")}</th>
                <th scope="col">{t("Restarts")}</th>
              </tr>
            </thead>
            <tbody>
              {facts.sites.map((s) => (
                <tr key={`site:${s.siteId}`}>
                  <th scope="row">{t("Site: {name}", { name: s.name })}</th>
                  <td>{s.uptimePercent === undefined ? "–" : percent(s.uptimePercent)}</td>
                  <td>{s.incidents}</td>
                  <td>–</td>
                </tr>
              ))}
              {facts.boxes.map((b) => (
                <tr key={b.deviceId}>
                  <th scope="row">{b.label}</th>
                  <td>{b.uptimePercent === undefined ? "–" : percent(b.uptimePercent)}</td>
                  <td>{b.incidents}</td>
                  <td>{b.restarts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted">
        {t("{opened} opened · {resolved} resolved", {
          opened: facts.incidents.opened,
          resolved: facts.incidents.resolved,
        })}
        {facts.incidents.meanRepairMinutes === undefined
          ? ""
          : ` · ${t("mean repair {minutes} min", { minutes: facts.incidents.meanRepairMinutes })}`}
        {facts.forecasts.made > 0
          ? ` · ${t("forecasts {came} of {made} came true", {
              came: facts.forecasts.cameTrue,
              made: facts.forecasts.made,
            })}`
          : ""}
      </p>
    </article>
  );
}

function Reports({ reach, opened }: { reach: ReachView; opened: string | undefined }) {
  const { request } = useStore();
  const [selected, setSelected] = useState(opened ?? reach.reports[0]?.id);
  useEffect(() => {
    if (opened) setSelected(opened);
  }, [opened]);
  const make = useAction(
    (kind: "morning" | "weekly") => request({ type: "report_make", kind }),
    (ack) => {
      if (typeof ack?.createdId === "string") setSelected(ack.createdId);
    },
  );
  const report = reach.reports.find((r) => r.id === selected) ?? reach.reports[0];
  return (
    <>
      <div className="row-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={make.busy}
          onClick={() => void make.trigger("morning")}
        >
          {t("Make the morning report now")}
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={make.busy}
          onClick={() => void make.trigger("weekly")}
        >
          {t("Make the weekly report now")}
        </button>
        {make.error && <span className="inline-error">{make.error}</span>}
      </div>
      {reach.reports.length === 0 ? (
        <p className="muted agent-quiet">
          {t(
            "No reports yet. Turn them on under Settings, or make one now. With the lead bot on, it writes them from the counted facts; otherwise the facts go out as they are.",
          )}
        </p>
      ) : (
        <div className="ops-reports">
          <ul className="ops-list">
            {reach.reports.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className={`link-button${r.id === report?.id ? " ops-selected" : ""}`}
                  aria-current={r.id === report?.id}
                  onClick={() => setSelected(r.id)}
                >
                  {r.kind === "morning" ? t("Morning") : t("Weekly")} ·{" "}
                  {new Date(r.createdAt).toLocaleDateString(locale())}
                </button>
              </li>
            ))}
          </ul>
          {report && <ReportDetail report={report} />}
        </div>
      )}
    </>
  );
}

export function OperationsPage({ reportId }: { reportId: string | undefined }) {
  const { workspace } = useStore();
  const field = workspace?.field ?? EMPTY_FIELD;
  const reach = workspace?.reach ?? EMPTY_REACH;
  const [tab, setTab] = useState<OpsTab>(reportId ? "reports" : "board");
  useEffect(() => {
    if (reportId) setTab("reports");
  }, [reportId]);
  const tabs: [OpsTab, string][] = [
    ["board", t("Now")],
    [
      "reports",
      reach.reports.length > 0 ? t("Reports ({count})", { count: reach.reports.length }) : t("Reports"),
    ],
  ];
  return (
    <div className="canvas-inner bots-page field-page ops-page">
      <div className="title-row">
        <div>
          <h1>{t("Field overview")}</h1>
          <p className="title-line" data-about="">
            {t("The field, the team and the reports, live.")}
          </p>
        </div>
      </div>
      <div className="segmented agent-tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <label key={id} className="segment">
            <input type="radio" name="ops-tab" checked={tab === id} onChange={() => setTab(id)} />
            {label}
          </label>
        ))}
      </div>
      {tab === "board" && <Board field={field} reach={reach} />}
      {tab === "reports" && <Reports reach={reach} opened={reportId} />}
    </div>
  );
}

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
