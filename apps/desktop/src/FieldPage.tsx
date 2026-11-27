/**
 * The field (ADR 0022, phase 2): incidents being followed, sites with the boxes in them (each box's identity
 * card), and maintenance windows. The bots work on the same records through their field tools; the owner
 * sees and steers them here.
 */

import type {
  BoxProfile,
  CustomerNotice,
  DeviceSummary,
  FieldTarget,
  Incident,
  IncidentSeverity,
  IncidentStatus,
  Site,
  StockItem,
  WorkOrder,
} from "@cockpit/protocol";
import {
  DEFAULT_FIELD_SETTINGS,
  DEFAULT_INFRA_SETTINGS,
  type DevicePhoto,
  type EngineeringSettings,
  type FieldSettings,
  type FieldView,
  type InfraSettings,
  type Rollout,
} from "@cockpit/protocol";
import { useEffect, useMemo, useState } from "react";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

type FieldTab =
  | "incidents"
  | "work_orders"
  | "notices"
  | "stock"
  | "sites"
  | "maintenance"
  | "health"
  | "rollouts"
  | "infra"
  | "engineering";

const SEVERITY_LABEL: Record<IncidentSeverity, string> = {
  info: "Info",
  warning: "Warning",
  critical: "Critical",
};
const STATUS_LABEL: Record<IncidentStatus, string> = {
  open: "Open",
  fixing: "Being fixed",
  waiting: "Waiting",
  escalated: "Needs you",
  resolved: "Resolved",
};

function useField() {
  const { workspace } = useStore();
  const field: FieldView = workspace?.field ?? {
    sites: [],
    boxes: [],
    maintenance: [],
    incidents: [],
    settings: DEFAULT_FIELD_SETTINGS,
    rollouts: [],
    infra: { settings: DEFAULT_INFRA_SETTINGS },
    ops: { workOrders: [], notices: [], stock: [] },
  };
  const devices = workspace?.devices.list ?? [];
  const bots = workspace?.bots ?? [];
  const where = (incident: Pick<Incident, "deviceId" | "siteId">) =>
    [
      incident.deviceId ? devices.find((d) => d.id === incident.deviceId)?.label : undefined,
      incident.siteId ? field.sites.find((s) => s.id === incident.siteId)?.name : undefined,
    ]
      .filter(Boolean)
      .join(" at ");
  return { field, devices, bots, where };
}

// Incidents.

function IncidentDetail({ incident }: { incident: Incident }) {
  const { request } = useStore();
  const { bots, where } = useField();
  const now = useNow(30_000);
  const [note, setNote] = useState("");
  const [issue, setIssue] = useState(incident.issueUrl ?? "");
  useEffect(() => setIssue(incident.issueUrl ?? ""), [incident.issueUrl]);
  const update = useAction(
    (change: { status?: IncidentStatus; note?: string; botId?: string | null; issueUrl?: string | null }) =>
      request({ type: "incident_update", incidentId: incident.id, ...change }),
    () => setNote(""),
  );
  const nextStatuses: IncidentStatus[] =
    incident.status === "resolved"
      ? ["open"]
      : (["fixing", "waiting", "escalated", "resolved"] as const).filter((s) => s !== incident.status);
  return (
    <section className="panel incident-detail" aria-label={incident.title}>
      <header className="incident-head">
        <span className="incident-severity" data-severity={incident.severity}>
          {SEVERITY_LABEL[incident.severity]}
        </span>
        <div>
          <h2 className="panel-title">{incident.title}</h2>
          <p className="muted">
            {[
              where(incident),
              STATUS_LABEL[incident.status],
              `opened ${timeAgo(incident.openedAt, now)}`,
              incident.count > 1 ? `seen ${incident.count} times` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </header>
      {incident.evidence && <MarkdownText className="incident-evidence" text={incident.evidence} />}
      <div className="incident-controls">
        <label className="field">
          <span className="field-label">Bot on it</span>
          <select
            value={incident.botId ?? ""}
            disabled={update.busy}
            onChange={(event) => void update.trigger({ botId: event.target.value || null })}
          >
            <option value="">Nobody</option>
            {bots.map((bot) => (
              <option key={bot.id} value={bot.id}>
                {bot.name} (@{bot.handle}){bot.enabled ? "" : " · off"}
              </option>
            ))}
          </select>
        </label>
        <div className="row-actions">
          {nextStatuses.map((status) => (
            <button
              key={status}
              type="button"
              className={
                status === "resolved"
                  ? "button button-primary button-small"
                  : "button button-secondary button-small"
              }
              disabled={update.busy}
              onClick={() => void update.trigger({ status, ...(note.trim() ? { note: note.trim() } : {}) })}
            >
              {status === "open" ? "Reopen" : STATUS_LABEL[status]}
            </button>
          ))}
        </div>
      </div>
      <form
        className="incident-note"
        onSubmit={(event) => {
          event.preventDefault();
          if (note.trim()) void update.trigger({ note: note.trim() });
        }}
      >
        <input
          value={note}
          placeholder="Add a note to its log (also saved with a status change)"
          aria-label="Note"
          onChange={(event) => setNote(event.target.value)}
        />
        <button type="submit" className="button button-small" disabled={update.busy || !note.trim()}>
          Add
        </button>
      </form>
      <form
        className="incident-note"
        onSubmit={(event) => {
          event.preventDefault();
          void update.trigger({ issueUrl: issue.trim() || null });
        }}
      >
        <input
          value={issue}
          placeholder="GitHub issue that follows it (https://…)"
          aria-label="Issue link"
          onChange={(event) => setIssue(event.target.value)}
        />
        <button
          type="submit"
          className="button button-secondary button-small"
          disabled={update.busy || issue.trim() === (incident.issueUrl ?? "")}
        >
          Link
        </button>
        {incident.issueUrl && (
          <a className="link-button" href={incident.issueUrl} target="_blank" rel="noreferrer">
            Open
          </a>
        )}
      </form>
      {update.error && <p className="inline-error">{update.error}</p>}
      {(incident.photos?.length ?? 0) > 0 && <IncidentPhotos incident={incident} />}
      <span className="agent-section-label">Log</span>
      <ol className="incident-log">
        {[...incident.steps].reverse().map((step) => (
          <li key={`${step.at}:${step.by}:${step.text.slice(0, 20)}`}>
            <span className="incident-log-who">{step.by}</span>
            <span className="incident-log-text">{step.text}</span>
            <span className="muted" title={new Date(step.at).toLocaleString()}>
              {timeAgo(step.at, now)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function OpenIncident({ onOpened }: { onOpened: (id: string) => void }) {
  const { request } = useStore();
  const { field, devices, bots } = useField();
  const [draft, setDraft] = useState({
    title: "",
    severity: "warning" as IncidentSeverity,
    deviceId: "",
    siteId: "",
    detail: "",
    botId: "",
  });
  const open = useAction(
    () =>
      request({
        type: "incident_open",
        title: draft.title.trim(),
        severity: draft.severity,
        ...(draft.deviceId ? { deviceId: draft.deviceId } : {}),
        ...(draft.siteId ? { siteId: draft.siteId } : {}),
        ...(draft.detail.trim() ? { detail: draft.detail.trim() } : {}),
        ...(draft.botId ? { botId: draft.botId } : {}),
      }),
    (ack) => {
      setDraft({ title: "", severity: "warning", deviceId: "", siteId: "", detail: "", botId: "" });
      if (ack.createdId) onOpened(ack.createdId);
    },
  );
  return (
    <form
      className="panel bots-form"
      onSubmit={(event) => {
        event.preventDefault();
        void open.trigger();
      }}
    >
      <label className="field bots-form-wide">
        <span className="field-label">What is wrong</span>
        <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">Severity</span>
        <select
          value={draft.severity}
          onChange={(e) => setDraft({ ...draft, severity: e.target.value as IncidentSeverity })}
        >
          {(Object.keys(SEVERITY_LABEL) as IncidentSeverity[]).map((s) => (
            <option key={s} value={s}>
              {SEVERITY_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Box</span>
        <select value={draft.deviceId} onChange={(e) => setDraft({ ...draft, deviceId: e.target.value })}>
          <option value="">None</option>
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Site</span>
        <select value={draft.siteId} onChange={(e) => setDraft({ ...draft, siteId: e.target.value })}>
          <option value="">The box's, or none</option>
          {field.sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Hand to</span>
        <select value={draft.botId} onChange={(e) => setDraft({ ...draft, botId: e.target.value })}>
          <option value="">Nobody yet</option>
          {bots.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name} (@{b.handle})
            </option>
          ))}
        </select>
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">Details</span>
        <textarea
          rows={3}
          value={draft.detail}
          onChange={(e) => setDraft({ ...draft, detail: e.target.value })}
        />
      </label>
      <div className="row-actions bots-form-wide">
        <button type="submit" className="button button-primary" disabled={open.busy || !draft.title.trim()}>
          Open incident
        </button>
        {open.error && <span className="inline-error">{open.error}</span>}
      </div>
    </form>
  );
}

function Incidents({ selected }: { selected: string | undefined }) {
  const { field, bots, where } = useField();
  const { go } = useNav();
  const now = useNow(60_000);
  const [adding, setAdding] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const list = field.incidents.filter((i) => showResolved || i.status !== "resolved");
  const chosen = field.incidents.find((i) => i.id === selected) ?? list[0];
  return (
    <>
      <div className="row-actions">
        <button type="button" className="button button-secondary" onClick={() => setAdding((on) => !on)}>
          {adding ? "Cancel" : "Open an incident"}
        </button>
        <label className="check">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
          Show resolved (last 7 days)
        </label>
      </div>
      {adding && (
        <OpenIncident
          onOpened={(id) => {
            setAdding(false);
            go({ page: "field", incidentId: id });
          }}
        />
      )}
      {list.length === 0 ? (
        <p className="muted agent-quiet">
          No open incidents. The bots open them as they find problems; you can open one here too.
        </p>
      ) : (
        <div className="bots-layout">
          <ul className="bot-list" aria-label="Incidents">
            {list.map((incident) => (
              <li key={incident.id}>
                <button
                  type="button"
                  className="bot-list-item incident-item"
                  aria-current={incident.id === chosen?.id ? "true" : undefined}
                  onClick={() => go({ page: "field", incidentId: incident.id })}
                >
                  <span className="incident-dot" data-severity={incident.severity} aria-hidden="true" />
                  <span className="bot-list-text">
                    <span className="bot-list-name">{incident.title}</span>
                    <span className="muted bot-list-meta">
                      {[
                        where(incident),
                        STATUS_LABEL[incident.status],
                        incident.botId
                          ? `@${bots.find((b) => b.id === incident.botId)?.handle ?? "bot"}`
                          : "",
                        timeAgo(incident.updatedAt, now),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {chosen && <IncidentDetail key={chosen.id} incident={chosen} />}
        </div>
      )}
    </>
  );
}

// Sites and boxes.

const EMPTY_SITE = { name: "", customer: "", address: "", contact: "", notes: "" };

function SiteEditor({ site, onDone }: { site: Site | undefined; onDone: () => void }) {
  const { request } = useStore();
  const [form, setForm] = useState(
    site
      ? {
          name: site.name,
          customer: site.customer,
          address: site.address,
          contact: site.contact,
          notes: site.notes,
        }
      : EMPTY_SITE,
  );
  const save = useAction(
    () => request({ type: "site_save", site: { ...(site ? { id: site.id } : {}), ...form } }),
    onDone,
  );
  const remove = useAction(() => request({ type: "site_remove", siteId: site?.id ?? "" }), onDone);
  return (
    <form
      className="panel bots-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save.trigger();
      }}
    >
      {(["name", "customer", "address"] as const).map((key) => (
        <label key={key} className="field">
          <span className="field-label">{key[0]?.toUpperCase() + key.slice(1)}</span>
          <input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
        </label>
      ))}
      <label className="field bots-form-wide">
        <span className="field-label">Contact (kept on this computer only)</span>
        <textarea
          rows={2}
          value={form.contact}
          onChange={(e) => setForm({ ...form, contact: e.target.value })}
        />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">Notes</span>
        <textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </label>
      <div className="row-actions bots-form-wide">
        <button type="submit" className="button button-primary" disabled={save.busy || !form.name.trim()}>
          {site ? "Save" : "Add site"}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          Cancel
        </button>
        {site && (
          <button
            type="button"
            className="button button-secondary"
            disabled={remove.busy}
            onClick={() => void remove.trigger()}
          >
            Remove site
          </button>
        )}
        {(save.error ?? remove.error) && <span className="inline-error">{save.error ?? remove.error}</span>}
      </div>
    </form>
  );
}

function BoxRow({
  device,
  profile,
  sites,
}: {
  device: DeviceSummary;
  profile: BoxProfile | undefined;
  sites: readonly Site[];
}) {
  const { request } = useStore();
  const initial = useMemo(
    () => ({
      siteId: profile?.siteId ?? "",
      system: profile?.system ?? "",
      installedAt: profile?.installedAt ?? "",
      notes: profile?.notes ?? "",
    }),
    [profile],
  );
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial), [initial]);
  const save = useAction(() =>
    request({
      type: "box_profile_set",
      deviceId: device.id,
      siteId: form.siteId || null,
      system: form.system,
      installedAt: form.installedAt || null,
      notes: form.notes,
    }),
  );
  const changed = JSON.stringify(form) !== JSON.stringify(initial);
  return (
    <tr>
      <th scope="row">
        <span className="box-online" data-online={device.online || undefined} aria-hidden="true" />
        {device.label}
      </th>
      <td>
        <select
          value={form.siteId}
          aria-label={`${device.label}'s site`}
          onChange={(e) => setForm({ ...form, siteId: e.target.value })}
        >
          <option value="">No site</option>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </td>
      <td>
        <input
          value={form.system}
          placeholder="e.g. MHI VRF outdoor unit 2"
          aria-label={`What ${device.label} drives`}
          onChange={(e) => setForm({ ...form, system: e.target.value })}
        />
      </td>
      <td>
        <input
          type="date"
          value={form.installedAt}
          aria-label={`When ${device.label} was installed`}
          onChange={(e) => setForm({ ...form, installedAt: e.target.value })}
        />
      </td>
      <td>
        <input
          value={form.notes}
          aria-label={`Notes on ${device.label}`}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
        />
      </td>
      <td>
        <button
          type="button"
          className="button button-small"
          disabled={!changed || save.busy}
          onClick={() => void save.trigger()}
          title={save.error}
        >
          Save
        </button>
      </td>
    </tr>
  );
}

function Sites() {
  const { field, devices } = useField();
  const [editing, setEditing] = useState<string | "new">();
  return (
    <>
      <div className="row-actions">
        <button type="button" className="button button-secondary" onClick={() => setEditing("new")}>
          Add a site
        </button>
      </div>
      {editing !== undefined && (
        <SiteEditor
          key={editing}
          site={editing === "new" ? undefined : field.sites.find((s) => s.id === editing)}
          onDone={() => setEditing(undefined)}
        />
      )}
      {field.sites.length > 0 && (
        <ul className="field-sites">
          {field.sites.map((site) => {
            const boxes = field.boxes.filter((b) => b.siteId === site.id);
            return (
              <li key={site.id} className="panel">
                <button
                  type="button"
                  className="link-button field-site-name"
                  onClick={() => setEditing(site.id)}
                >
                  {site.name}
                </button>
                <span className="muted">
                  {[site.customer, site.address, `${boxes.length} box${boxes.length === 1 ? "" : "es"}`]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <section className="panel">
        <h2 className="panel-title">Boxes</h2>
        {devices.length === 0 ? (
          <p className="muted">No boxes yet: add them on the Devices page.</p>
        ) : (
          <div className="table-scroll">
            <table className="field-boxes">
              <thead>
                <tr>
                  <th scope="col">Box</th>
                  <th scope="col">Site</th>
                  <th scope="col">Drives</th>
                  <th scope="col">Installed</th>
                  <th scope="col">Notes</th>
                  <th scope="col">
                    <span className="visually-hidden">Save</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {devices.map((device) => (
                  <BoxRow
                    key={device.id}
                    device={device}
                    profile={field.boxes.find((b) => b.deviceId === device.id)}
                    sites={field.sites}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

// Maintenance.

function MaintenanceTab() {
  const { request } = useStore();
  const { field, devices } = useField();
  const now = useNow(30_000);
  const [target, setTarget] = useState("");
  const [hours, setHours] = useState("2");
  const [reason, setReason] = useState("");
  const start = useAction(
    () => {
      const [kind, id] = target.split(":") as [FieldTarget["kind"], string];
      return request({ type: "maintenance_start", target: { kind, id }, hours: Number(hours), reason });
    },
    () => setReason(""),
  );
  const end = useAction((maintenanceId: string) => request({ type: "maintenance_end", maintenanceId }));
  return (
    <>
      <form
        className="panel bots-form"
        onSubmit={(event) => {
          event.preventDefault();
          void start.trigger();
        }}
      >
        <label className="field">
          <span className="field-label">Site or box</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Choose…</option>
            {field.sites.map((s) => (
              <option key={s.id} value={`site:${s.id}`}>
                Site: {s.name}
              </option>
            ))}
            {devices.map((d) => (
              <option key={d.id} value={`device:${d.id}`}>
                Box: {d.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Hours</span>
          <input
            type="number"
            min={0.25}
            step={0.25}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">Why</span>
          <input
            value={reason}
            placeholder="e.g. filter change"
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <div className="row-actions bots-form-wide">
          <button
            type="submit"
            className="button button-primary"
            disabled={start.busy || !target || !(Number(hours) > 0)}
          >
            Start maintenance
          </button>
          {start.error && <span className="inline-error">{start.error}</span>}
        </div>
        <p className="field-hint bots-form-wide">
          While it lasts, nothing is raised for the site or box, its device agent is not woken by its events,
          and the bots leave it alone. From the phone: /maintenance &lt;site or box&gt; &lt;hours&gt;
          [reason].
        </p>
      </form>
      {field.maintenance.length === 0 ? (
        <p className="muted agent-quiet">Nothing is in maintenance.</p>
      ) : (
        <ul className="bot-lessons">
          {field.maintenance.map((m) => (
            <li key={m.id}>
              <span>
                <strong>{m.title}</strong>
                {m.reason ? ` · ${m.reason}` : ""}
              </span>
              <span className="muted">
                until {new Date(m.until).toLocaleString()} · started {timeAgo(m.startedAt, now)} by {m.by}
              </span>
              <button
                type="button"
                className="link-button"
                disabled={end.busy}
                onClick={() => void end.trigger(m.id)}
              >
                End now
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// Photos.

function IncidentPhotos({ incident }: { incident: Incident }) {
  const { request } = useStore();
  const [shown, setShown] = useState<DevicePhoto>();
  const load = useAction(
    (index: number) => request({ type: "incident_photo", incidentId: incident.id, index }),
    (ack) => setShown(ack.photo),
  );
  return (
    <div className="incident-photos">
      <span className="agent-section-label">Photos</span>
      <div className="row-actions">
        {(incident.photos ?? []).map((photo, index) => (
          <button
            key={photo.at}
            type="button"
            className="button button-secondary button-small"
            disabled={load.busy}
            onClick={() => void load.trigger(index)}
          >
            {new Date(photo.at).toLocaleString()} · {photo.by}
          </button>
        ))}
      </div>
      {load.error && <p className="inline-error">{load.error}</p>}
      {shown && <img className="incident-photo" src={shown.dataUrl} alt="Evidence from the box's camera" />}
    </div>
  );
}

// Health checks.

const NUMBER_SETTINGS: [keyof FieldSettings, string, number, number][] = [
  ["scanMinutes", "Check every (minutes)", 1, 120],
  ["offlineMinutes", "Offline after (minutes)", 3, 1_440],
  ["criticalOfflineMinutes", "Critical after (minutes)", 5, 10_080],
  ["flapCount", "Drops in an hour that count as flapping", 2, 50],
  ["weakSignalDbm", "Weak signal below (dBm)", -100, -40],
];
const SWITCH_SETTINGS: [keyof FieldSettings, string][] = [
  ["enabled", "Run the health checks"],
  ["forecast", "Warn before a box fails (signal getting weaker, restarts getting frequent)"],
  ["autoAssign", "Hand new incidents to the field technician bot (firmware suspicions to the engineer)"],
  ["dailyBackup", "Back up every online box once a day"],
];

function HealthTab() {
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
      {!settings.enabled && (
        <p className="field-hint bots-form-wide health-off">
          The health checks are off. Once on, every problem they find opens an incident at once, reaches your
          Inbox and, with Field incidents switched on, your phone; boxes that are down now count too.
        </p>
      )}
      <p className="field-hint bots-form-wide">
        {field.lastScanAt
          ? `Last check ${timeAgo(field.lastScanAt, now)}. `
          : "Not checked yet since the service started. "}
        Each problem opens an incident; it is resolved by itself when the problem is gone. Boxes and sites in
        maintenance are left out.
      </p>
      {SWITCH_SETTINGS.map(([key, label]) => (
        <label key={key} className="check bots-form-wide">
          <input
            type="checkbox"
            checked={Boolean(settings[key])}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ [key]: event.target.checked })}
          />
          {label}
        </label>
      ))}
      {NUMBER_SETTINGS.map(([key, label, min, max]) => (
        <label key={key} className="field">
          <span className="field-label">{label}</span>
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
        </label>
      ))}
      <div className="row-actions bots-form-wide">
        <button
          type="button"
          className="button button-secondary"
          disabled={scan.busy}
          onClick={() => void scan.trigger()}
        >
          Check now
        </button>
        {(save.error ?? scan.error) && <span className="inline-error">{save.error ?? scan.error}</span>}
      </div>
    </section>
  );
}

// Rollouts.

const STEP_LABEL: Record<Rollout["steps"][number]["state"], string> = {
  pending: "waiting its turn",
  backing_up: "backing up",
  updating: "updating",
  watching: "being watched",
  healthy: "healthy",
  skipped: "skipped",
  failed: "failed",
  rolling_back: "putting the old version back",
  rolled_back: "back on its old version",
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
          {rollout.status}
        </span>
        <div>
          <h2 className="panel-title">
            {rollout.kind.toUpperCase()} {rollout.version}
          </h2>
          <p className="muted">
            started {timeAgo(rollout.startedAt, now)} by {rollout.by} · {rollout.batchSize} at a time after
            the canary · each watched {rollout.watchMinutes} min{rollout.note ? ` · ${rollout.note}` : ""}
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
              {rollout.status === "paused" ? "Resume" : "Pause"}
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={control.busy}
              onClick={() => void control.trigger("stop")}
            >
              Stop
            </button>
          </div>
        )}
      </header>
      {control.error && <p className="inline-error">{control.error}</p>}
      <ol className="incident-log">
        {rollout.steps.map((step, index) => (
          <li key={step.deviceId}>
            <span className="incident-log-who">
              {index === 0 ? "canary · " : ""}
              {step.label}
            </span>
            <span className="incident-log-text">
              {STEP_LABEL[step.state]}
              {step.state === "watching" && step.watchUntil
                ? ` until ${new Date(step.watchUntil).toLocaleTimeString()}`
                : ""}
              {step.from ? ` · was ${step.from}` : ""}
              {step.note ? ` · ${step.note}` : ""}
            </span>
            <span className="muted">{step.finishedAt ? timeAgo(step.finishedAt, now) : ""}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function RolloutsTab() {
  const { request } = useStore();
  const { field, devices } = useField();
  const [form, setForm] = useState({
    kind: "esp" as "esp" | "stm",
    version: "",
    batchSize: "2",
    watchMinutes: "15",
  });
  const [chosen, setChosen] = useState<string[]>([]);
  const start = useAction(() =>
    request({
      type: "rollout_start",
      kind: form.kind,
      version: form.version.trim(),
      ...(chosen.length > 0 ? { deviceIds: chosen } : {}),
      batchSize: Number(form.batchSize) || 2,
      watchMinutes: Number(form.watchMinutes) || 15,
    }),
  );
  const busy = field.rollouts.some((r) => r.status === "running" || r.status === "paused");
  return (
    <>
      {!busy && (
        <form
          className="panel bots-form"
          onSubmit={(event) => {
            event.preventDefault();
            void start.trigger();
          }}
        >
          <label className="field">
            <span className="field-label">Firmware</span>
            <select
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as "esp" | "stm" })}
            >
              <option value="esp">ESP</option>
              <option value="stm">STM app</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Version (from the releases folder)</span>
            <input
              value={form.version}
              placeholder="e.g. 1.4.2"
              onChange={(e) => setForm({ ...form, version: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Boxes at a time after the canary</span>
            <input
              type="number"
              min={1}
              max={50}
              value={form.batchSize}
              onChange={(e) => setForm({ ...form, batchSize: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Watch each box (minutes)</span>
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
              Boxes, in order (none chosen: every box that takes it; the first is the canary)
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
                {chosen.indexOf(d.id) === 0 ? " (canary)" : ""}
              </label>
            ))}
          </fieldset>
          <div className="row-actions bots-form-wide">
            <button
              type="submit"
              className="button button-primary"
              disabled={start.busy || !form.version.trim()}
            >
              Start rollout
            </button>
            {start.error && <span className="inline-error">{start.error}</span>}
          </div>
          <p className="field-hint bots-form-wide">
            Each box is backed up first and watched after its update; an unhealthy box stops the rollout, gets
            its old image back when it is in the releases folder, and the field technician gets an incident.
          </p>
        </form>
      )}
      {field.rollouts.length === 0 ? (
        <p className="muted agent-quiet">No rollouts yet.</p>
      ) : (
        field.rollouts.map((rollout) => <RolloutCard key={rollout.id} rollout={rollout} />)
      )}
    </>
  );
}

// Infrastructure.

const INFRA_NUMBERS: [keyof InfraSettings, string, number, number][] = [
  ["scanMinutes", "Check every (minutes)", 1, 120],
  ["diskFreePercent", "Disk low below (% free)", 1, 50],
  ["memoryFreePercent", "Memory low below (% free)", 1, 50],
  ["cpuPercent", "CPU busy above (%, two checks)", 50, 100],
  ["brokerLatencyMs", "Broker slow above (ms)", 50, 30_000],
  ["certDays", "Certificate warning (days before)", 1, 365],
];
const INFRA_TEXTS: [keyof InfraSettings, string, string][] = [
  ["internetTarget", "Way out to the internet (host:port, empty: not checked)", "1.1.1.1:443"],
  ["dnsName", "Name looked up for DNS (empty: not checked)", "example.com"],
];

const bytes = (value: number) =>
  value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GB` : `${Math.round(value / 1024 ** 2)} MB`;

function InfraTab() {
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
        {!settings.enabled && (
          <p className="field-hint bots-form-wide health-off">
            The infrastructure checks are off. Once on, what they find opens incidents for the infrastructure
            bot (@infra, else the lead) and reaches your Inbox and phone like the field's.
          </p>
        )}
        <label className="check bots-form-wide">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ enabled: event.target.checked })}
          />
          Run the infrastructure checks
        </label>
        {INFRA_NUMBERS.map(([key, label, min, max]) => (
          <label key={key} className="field">
            <span className="field-label">{label}</span>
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
          </label>
        ))}
        {INFRA_TEXTS.map(([key, label, placeholder]) => (
          <label key={key} className="field">
            <span className="field-label">{label}</span>
            <input
              value={draft[key] ?? String(settings[key])}
              placeholder={placeholder}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
              onBlur={() => {
                if (draft[key] !== undefined) commit(key, draft[key].trim());
              }}
            />
          </label>
        ))}
        <label className="field bots-form-wide">
          <span className="field-label">More TLS certificates to watch (host:port, one per line)</span>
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
        <div className="row-actions bots-form-wide">
          <button
            type="button"
            className="button button-secondary"
            disabled={scan.busy}
            onClick={() => void scan.trigger()}
          >
            {scan.busy ? "Checking…" : "Check now"}
          </button>
          {(save.error ?? scan.error) && <span className="inline-error">{save.error ?? scan.error}</span>}
        </div>
      </section>
      {reading ? (
        <section className="panel">
          <h2 className="panel-title">Latest reading · {timeAgo(reading.at, now)}</h2>
          <table className="field-boxes infra-reading">
            <tbody>
              {reading.brokers.map((broker) => (
                <tr key={`${broker.host}:${broker.port}`}>
                  <th scope="row">
                    Broker {broker.host}:{broker.port}
                  </th>
                  <td data-ok={broker.state === "connected" || undefined}>
                    {broker.state}
                    {broker.connectMs === undefined ? "" : ` · TCP ${Math.round(broker.connectMs)} ms`}
                    {broker.error ? ` · ${broker.error}` : ""}
                  </td>
                </tr>
              ))}
              {reading.disk && (
                <tr>
                  <th scope="row">Disk ({reading.disk.path})</th>
                  <td>
                    {bytes(reading.disk.freeBytes)} free of {bytes(reading.disk.totalBytes)} (
                    {reading.disk.freePercent.toFixed(1)}%)
                  </td>
                </tr>
              )}
              <tr>
                <th scope="row">Memory</th>
                <td>
                  {bytes(reading.memory.freeBytes)} free of {bytes(reading.memory.totalBytes)} (
                  {reading.memory.freePercent.toFixed(1)}%)
                </td>
              </tr>
              <tr>
                <th scope="row">CPU</th>
                <td>
                  {reading.cpuPercent === undefined
                    ? "known from the second check"
                    : `${Math.round(reading.cpuPercent)}% busy`}
                </td>
              </tr>
              {reading.internet && (
                <tr>
                  <th scope="row">Internet</th>
                  <td data-ok={reading.internet.ok || undefined}>
                    {reading.internet.ok
                      ? `reachable · ${Math.round(reading.internet.ms ?? 0)} ms`
                      : reading.internet.error}
                  </td>
                </tr>
              )}
              {reading.dns && (
                <tr>
                  <th scope="row">DNS</th>
                  <td data-ok={reading.dns.ok || undefined}>
                    {reading.dns.ok ? `answers · ${Math.round(reading.dns.ms ?? 0)} ms` : reading.dns.error}
                  </td>
                </tr>
              )}
              {reading.certs.map((cert) => (
                <tr key={`cert:${cert.host}:${cert.port}`}>
                  <th scope="row">
                    Certificate {cert.host}:{cert.port}
                  </th>
                  <td>
                    {cert.error ??
                      `until ${new Date(cert.validTo ?? "").toLocaleDateString()} (${Math.floor(cert.daysLeft ?? 0)} days)`}
                  </td>
                </tr>
              ))}
              <tr>
                <th scope="row">This service</th>
                <td>
                  up {Math.round(reading.service.uptimeSeconds / 3600)} h · {bytes(reading.service.rssBytes)}{" "}
                  · event loop {Math.round(reading.service.eventLoopLagMs)} ms late
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      ) : (
        <p className="muted agent-quiet">Not read yet: Check now reads it, even while the checks are off.</p>
      )}
    </>
  );
}

// Engineering.

function EngineeringTab() {
  const { request, workspace } = useStore();
  const now = useNow(30_000);
  const view = workspace?.engineering;
  const bots = workspace?.bots ?? [];
  const engineer = bots.find((b) => b.role === "engineer");
  const [botId, setBotId] = useState("");
  const [source, setSource] = useState("");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const chosenBot = botId || engineer?.id || "";
  const save = useAction(
    (change: Partial<EngineeringSettings>) => request({ type: "engineering_settings_set", settings: change }),
    () => setDraft({}),
  );
  const link = useAction(
    () => request({ type: "engineering_link", botId: chosenBot, source: source.trim() }),
    () => setSource(""),
  );
  const poll = useAction(() => request({ type: "engineering_poll" }));
  if (!view) return <p className="muted agent-quiet">Connect to the cockpit service.</p>;
  const { settings } = view;
  const text = (key: "repository" | "branch", label: string, placeholder: string) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        value={draft[key] ?? settings[key]}
        placeholder={placeholder}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
        onBlur={() => {
          const value = draft[key]?.trim();
          if (value !== undefined && value !== settings[key]) void save.trigger({ [key]: value });
        }}
      />
    </label>
  );
  return (
    <>
      <section className="panel bots-form">
        <p className="field-hint bots-form-wide">
          The engineer bot gets a working copy of its own on a bot/&lt;handle&gt; branch: a worktree of a
          local git repository, or a clone of a GitHub repository, in its folder. Your own checkout is never
          touched.
        </p>
        <label className="field">
          <span className="field-label">Bot</span>
          <select value={chosenBot} onChange={(event) => setBotId(event.target.value)}>
            <option value="">Choose…</option>
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} (@{b.handle})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Repository: a local git folder or GitHub owner/name</span>
          <input
            value={source}
            placeholder="e.g. C:\code\firmware or acme/firmware"
            onChange={(e) => setSource(e.target.value)}
          />
        </label>
        <div className="row-actions bots-form-wide">
          <button
            type="button"
            className="button button-primary"
            disabled={link.busy || !chosenBot || !source.trim()}
            onClick={() => void link.trigger()}
          >
            {link.busy ? "Setting up…" : "Give it a working copy"}
          </button>
          {link.error && <span className="inline-error">{link.error}</span>}
        </div>
        {settings.workingCopy && (
          <p className="field-hint bots-form-wide">Working copy: {settings.workingCopy}</p>
        )}
      </section>
      <section className="panel bots-form">
        {!settings.enabled && (
          <p className="field-hint bots-form-wide health-off">
            The repository watcher is off. Once on, it uses your gh login to read CI and pull requests; a
            failing workflow opens an incident for the engineer.
          </p>
        )}
        <label className="check bots-form-wide">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ enabled: event.target.checked })}
          />
          Watch the repository on GitHub
        </label>
        {text("repository", "GitHub repository (owner/name)", "found from the working copy")}
        {text("branch", "Branch whose CI is watched (empty: the default)", "main")}
        <label className="field">
          <span className="field-label">Look every (minutes)</span>
          <input
            type="number"
            min={1}
            max={120}
            value={draft.pollMinutes ?? String(settings.pollMinutes)}
            onChange={(event) => setDraft({ ...draft, pollMinutes: event.target.value })}
            onBlur={() => {
              const value = Number.parseInt(draft.pollMinutes ?? "", 10);
              if (Number.isFinite(value) && value !== settings.pollMinutes)
                void save.trigger({ pollMinutes: value });
            }}
          />
        </label>
        <label className="check bots-form-wide">
          <input
            type="checkbox"
            checked={settings.issues}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ issues: event.target.checked })}
          />
          Open a GitHub issue for an incident that lasts {settings.issueAfterHours} h or comes back 3 times,
          and close it when the incident is resolved (title, box and evidence only; keep the repository
          private)
        </label>
        <label className="check bots-form-wide">
          <input
            type="checkbox"
            checked={settings.jiraToEngineer}
            disabled={save.busy}
            onChange={(event) => void save.trigger({ jiraToEngineer: event.target.checked })}
          />
          Hand Jira cards that come onto the board to the engineer bot
        </label>
        <div className="row-actions bots-form-wide">
          <button
            type="button"
            className="button button-secondary"
            disabled={poll.busy || !settings.enabled || !settings.repository}
            onClick={() => void poll.trigger()}
          >
            {poll.busy ? "Looking…" : "Look now"}
          </button>
          {view.lastPollAt && <span className="muted">Last look {timeAgo(view.lastPollAt, now)}</span>}
          {(save.error ?? poll.error ?? view.error) && (
            <span className="inline-error">{save.error ?? poll.error ?? view.error}</span>
          )}
        </div>
      </section>
      {(view.ci.length > 0 || view.pullRequests.length > 0) && (
        <section className="panel">
          <h2 className="panel-title">{view.branch ? `CI on ${view.branch}` : "CI"}</h2>
          <ol className="incident-log">
            {view.ci.map((run) => (
              <li key={run.workflow}>
                <span className="incident-log-who" data-ok={run.conclusion === "success" || undefined}>
                  {run.conclusion ?? run.status}
                </span>
                <a className="incident-log-text" href={run.url} target="_blank" rel="noreferrer">
                  {run.workflow}
                </a>
                <span className="muted">{timeAgo(run.at, now)}</span>
              </li>
            ))}
          </ol>
          {view.pullRequests.length > 0 && (
            <>
              <h2 className="panel-title">Bot pull requests</h2>
              <ol className="incident-log">
                {view.pullRequests.map((pr) => (
                  <li key={pr.number}>
                    <span className="incident-log-who">{pr.state.toLowerCase()}</span>
                    <a className="incident-log-text" href={pr.url} target="_blank" rel="noreferrer">
                      #{pr.number} {pr.title}
                    </a>
                    <span className="muted">{pr.branch}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>
      )}
    </>
  );
}

// Work orders (phase 6).

const ORDER_STATUS_LABEL: Record<WorkOrder["status"], string> = {
  open: "Open",
  scheduled: "Planned",
  done: "Done",
  cancelled: "Cancelled",
};

const EMPTY_ORDER = {
  kind: "visit" as WorkOrder["kind"],
  title: "",
  siteId: "",
  deviceId: "",
  incidentId: "",
  technicianId: "",
  symptom: "",
  steps: "",
  parts: "",
  visitAt: "",
};

/** `datetime-local` text for an ISO time, and back. */
const localInput = (iso: string | undefined) => {
  if (!iso) return "";
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (value: string) => (value ? new Date(value).toISOString() : undefined);

function WorkOrderEditor({ order, onDone }: { order: WorkOrder | undefined; onDone: () => void }) {
  const { request, workspace } = useStore();
  const { field, devices } = useField();
  const users = workspace?.team.users ?? [];
  const [form, setForm] = useState(
    order
      ? {
          kind: order.kind,
          title: order.title,
          siteId: order.siteId ?? "",
          deviceId: order.deviceId ?? "",
          incidentId: order.incidentId ?? "",
          technicianId: order.technicianId ?? "",
          symptom: order.symptom,
          steps: order.steps,
          parts: order.parts.join(", "),
          visitAt: localInput(order.visitAt),
        }
      : EMPTY_ORDER,
  );
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm({ ...form, [key]: event.target.value });
  const save = useAction(() => {
    const visitAt = fromLocalInput(form.visitAt);
    return request({
      type: "work_order_save",
      order: {
        ...(order ? { id: order.id } : {}),
        kind: form.kind,
        title: form.title,
        symptom: form.symptom,
        steps: form.steps,
        parts: form.parts
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean),
        ...(form.siteId ? { siteId: form.siteId } : {}),
        ...(form.deviceId ? { deviceId: form.deviceId } : {}),
        ...(form.incidentId ? { incidentId: form.incidentId } : {}),
        ...(form.technicianId ? { technicianId: form.technicianId } : {}),
        ...(visitAt ? { visitAt } : {}),
      },
    });
  }, onDone);
  return (
    <form
      className="panel bots-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save.trigger();
      }}
    >
      <label className="field">
        <span className="field-label">Title</span>
        <input
          value={form.title}
          placeholder="e.g. Replace the box at the North site"
          onChange={set("title")}
        />
      </label>
      <label className="field">
        <span className="field-label">Kind</span>
        <select value={form.kind} onChange={set("kind")}>
          <option value="visit">Visit (fix something)</option>
          <option value="install">Installation</option>
        </select>
      </label>
      <label className="field">
        <span className="field-label">Site</span>
        <select value={form.siteId} onChange={set("siteId")}>
          <option value="">The box's site</option>
          {field.sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Box</span>
        <select value={form.deviceId} onChange={set("deviceId")}>
          <option value="">None</option>
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Technician</span>
        <select value={form.technicianId} onChange={set("technicianId")}>
          <option value="">Nobody yet</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Planned for</span>
        <input type="datetime-local" value={form.visitAt} onChange={set("visitAt")} />
      </label>
      <label className="field">
        <span className="field-label">Incident</span>
        <select value={form.incidentId} onChange={set("incidentId")}>
          <option value="">None</option>
          {field.incidents
            .filter((i) => i.status !== "resolved" || i.id === form.incidentId)
            .map((i) => (
              <option key={i.id} value={i.id}>
                {i.title}
              </option>
            ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Parts to take</span>
        <input value={form.parts} placeholder="Comma-separated stock names" onChange={set("parts")} />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">What is wrong</span>
        <textarea rows={2} value={form.symptom} onChange={set("symptom")} />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">What to do on site</span>
        <textarea rows={5} value={form.steps} placeholder="1. …" onChange={set("steps")} />
      </label>
      <div className="row-actions bots-form-wide">
        <button type="submit" className="button button-primary" disabled={save.busy || !form.title.trim()}>
          {order ? "Save" : "Write work order"}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          Cancel
        </button>
        {save.error && <span className="inline-error">{save.error}</span>}
      </div>
      <p className="field-hint bots-form-wide">
        The work order goes on the board as a card for the technician and into their inbox, with the site's
        address and contact. Its incident waits for the visit.
      </p>
    </form>
  );
}

function WorkOrderReportForm({ order }: { order: WorkOrder }) {
  const { request } = useStore();
  const [result, setResult] = useState("");
  const [visitAt, setVisitAt] = useState(localInput(order.visitAt));
  const report = useAction(
    (status: "scheduled" | "done" | "cancelled") => {
      const at = fromLocalInput(visitAt);
      return request({
        type: "work_order_report",
        workOrderId: order.id,
        status,
        ...(result.trim() ? { result: result.trim() } : {}),
        ...(status === "scheduled" && at ? { visitAt: at } : {}),
      });
    },
    () => setResult(""),
  );
  return (
    <div className="work-order-report">
      <label className="field">
        <span className="field-label">What you found and did</span>
        <textarea rows={3} value={result} onChange={(e) => setResult(e.target.value)} />
      </label>
      <div className="row-actions">
        <button
          type="button"
          className="button button-primary"
          disabled={report.busy || !result.trim()}
          onClick={() => void report.trigger("done")}
        >
          Report done
        </button>
        <input
          type="datetime-local"
          aria-label="Visit planned for"
          value={visitAt}
          onChange={(e) => setVisitAt(e.target.value)}
        />
        <button
          type="button"
          className="button button-secondary"
          disabled={report.busy || !visitAt}
          onClick={() => void report.trigger("scheduled")}
        >
          Plan the visit
        </button>
        <button
          type="button"
          className="link-button"
          disabled={report.busy}
          onClick={() => void report.trigger("cancelled")}
        >
          Cancel the work order
        </button>
        {report.error && <span className="inline-error">{report.error}</span>}
      </div>
    </div>
  );
}

function WorkOrdersTab() {
  const { workspace } = useStore();
  const { field, devices } = useField();
  const now = useNow(60_000);
  const owner = workspace?.team.me.role === "owner";
  const users = workspace?.team.users ?? [];
  const [editing, setEditing] = useState<string | "new">();
  const [opened, setOpened] = useState<string>();
  const orders = field.ops.workOrders;
  return (
    <>
      {owner && (
        <div className="row-actions">
          <button type="button" className="button button-secondary" onClick={() => setEditing("new")}>
            Write a work order
          </button>
        </div>
      )}
      {editing !== undefined && (
        <WorkOrderEditor
          key={editing}
          order={editing === "new" ? undefined : orders.find((o) => o.id === editing)}
          onDone={() => setEditing(undefined)}
        />
      )}
      {orders.length === 0 ? (
        <p className="muted agent-quiet">
          No work orders. When a problem cannot be fixed from afar, a bot (or you) writes one for a technician
          on the team.
        </p>
      ) : (
        <ul className="field-orders">
          {orders.map((order) => {
            const site = field.sites.find((s) => s.id === order.siteId);
            const box = devices.find((d) => d.id === order.deviceId);
            const technician = users.find((u) => u.id === order.technicianId);
            const live = order.status === "open" || order.status === "scheduled";
            const mine = owner || order.technicianId === workspace?.team.me.userId;
            return (
              <li key={order.id} className={`panel field-order field-order-${order.status}`}>
                <div className="field-order-head">
                  <button
                    type="button"
                    className="link-button field-site-name"
                    aria-expanded={opened === order.id}
                    onClick={() => setOpened(opened === order.id ? undefined : order.id)}
                  >
                    {order.title}
                  </button>
                  <span className={`pill${order.status === "open" ? " pill-warning" : ""}`}>
                    {ORDER_STATUS_LABEL[order.status]}
                  </span>
                </div>
                <span className="muted">
                  {[
                    order.kind === "install" ? "Installation" : "Visit",
                    site?.name,
                    box?.label,
                    technician ? `for ${technician.name}` : "no technician yet",
                    order.visitAt ? `planned ${new Date(order.visitAt).toLocaleString()}` : undefined,
                    `written ${timeAgo(order.createdAt, now)} by ${order.by}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {opened === order.id && (
                  <div className="field-order-body">
                    {site && (
                      <p>
                        <strong>{site.name}</strong>
                        {site.customer ? ` (${site.customer})` : ""}
                        <br />
                        {site.address}
                        {site.contact ? (
                          <>
                            <br />
                            Contact: {site.contact}
                          </>
                        ) : null}
                      </p>
                    )}
                    {order.symptom && (
                      <p>
                        <strong>What is wrong:</strong> {order.symptom}
                      </p>
                    )}
                    {order.steps && <MarkdownText text={order.steps} />}
                    {order.parts.length > 0 && (
                      <p>
                        <strong>Take:</strong> {order.parts.join(", ")}
                      </p>
                    )}
                    {order.result && (
                      <p>
                        <strong>Report:</strong> {order.result}
                      </p>
                    )}
                    {live && mine && <WorkOrderReportForm order={order} />}
                    {live && owner && (
                      <button type="button" className="link-button" onClick={() => setEditing(order.id)}>
                        Change the work order
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

// Customer notices (phase 6).

const NOTICE_STATUS_LABEL: Record<CustomerNotice["status"], string> = {
  draft: "Waiting for you",
  approved: "Approved, not sent",
  sent: "Sent",
  rejected: "Rejected",
};

/** The link that opens an approved notice ready to send in the owner's own WhatsApp or mail app. */
function sendLink(notice: CustomerNotice): string {
  if (notice.channel === "whatsapp")
    return `https://wa.me/${notice.to.replace(/\D/g, "")}?text=${encodeURIComponent(notice.body)}`;
  const subject = notice.subject ? `subject=${encodeURIComponent(notice.subject)}&` : "";
  return `mailto:${notice.to}?${subject}body=${encodeURIComponent(notice.body)}`;
}

function NoticeCard({ notice }: { notice: CustomerNotice }) {
  const { request } = useStore();
  const { field } = useField();
  const now = useNow(60_000);
  const [body, setBody] = useState(notice.body);
  const [note, setNote] = useState("");
  const decide = useAction((status: "approved" | "rejected" | "sent") =>
    request({
      type: "notice_decide",
      noticeId: notice.id,
      status,
      ...(status === "approved" && body.trim() !== notice.body ? { body: body.trim() } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    }),
  );
  const site = field.sites.find((s) => s.id === notice.siteId);
  const incident = field.incidents.find((i) => i.id === notice.incidentId);
  return (
    <li className={`panel field-notice field-notice-${notice.status}`}>
      <div className="field-order-head">
        <strong>
          {notice.channel === "whatsapp" ? "WhatsApp" : "E-mail"} to {notice.to}
        </strong>
        <span
          className={`pill${notice.status === "draft" || notice.status === "approved" ? " pill-warning" : ""}`}
        >
          {NOTICE_STATUS_LABEL[notice.status]}
        </span>
      </div>
      <span className="muted">
        {[
          site?.name,
          incident ? `about ${incident.title}` : undefined,
          `written ${timeAgo(notice.createdAt, now)} by ${notice.by}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
      {notice.subject && (
        <p>
          <strong>Subject:</strong> {notice.subject}
        </p>
      )}
      {notice.status === "draft" ? (
        <>
          <label className="field">
            <span className="field-label">Text (change it before approving if you like)</span>
            <textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Note for the bot</span>
            <input
              value={note}
              placeholder="Why, if you reject it"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <div className="row-actions">
            <button
              type="button"
              className="button button-primary"
              disabled={decide.busy || !body.trim()}
              onClick={() => void decide.trigger("approved")}
            >
              Approve
            </button>
            <button
              type="button"
              className="button button-secondary"
              disabled={decide.busy}
              onClick={() => void decide.trigger("rejected")}
            >
              Reject
            </button>
            {decide.error && <span className="inline-error">{decide.error}</span>}
          </div>
        </>
      ) : (
        <p className="field-notice-body">{notice.body}</p>
      )}
      {notice.status === "approved" && (
        <div className="row-actions">
          <a className="button button-primary" href={sendLink(notice)} target="_blank" rel="noreferrer">
            Open in {notice.channel === "whatsapp" ? "WhatsApp" : "your mail app"}
          </a>
          <button
            type="button"
            className="button button-secondary"
            disabled={decide.busy}
            onClick={() => void decide.trigger("sent")}
          >
            Mark sent
          </button>
          {decide.error && <span className="inline-error">{decide.error}</span>}
        </div>
      )}
      {notice.note && <p className="muted">Note: {notice.note}</p>}
    </li>
  );
}

function NoticesTab() {
  const { field } = useField();
  const notices = field.ops.notices;
  return (
    <>
      <p className="field-hint">
        Bots only draft messages to customers. Nothing reaches a customer until you approve it and send it
        yourself from your own WhatsApp or mail app. From the phone: /notices, /approve &lt;id&gt;, /reject
        &lt;id&gt;.
      </p>
      {notices.length === 0 ? (
        <p className="muted agent-quiet">No customer notices.</p>
      ) : (
        <ul className="field-orders">
          {notices.map((notice) => (
            <NoticeCard key={`${notice.id}:${notice.status}`} notice={notice} />
          ))}
        </ul>
      )}
    </>
  );
}

// Stock (phase 6).

const EMPTY_STOCK = {
  name: "",
  kind: "part" as StockItem["kind"],
  quantity: "0",
  minimum: "0",
  location: "",
  notes: "",
};

function StockRow({ item }: { item: StockItem }) {
  const { request } = useStore();
  const [form, setForm] = useState({
    quantity: String(item.quantity),
    minimum: String(item.minimum),
    location: item.location,
  });
  const changed =
    form.quantity !== String(item.quantity) ||
    form.minimum !== String(item.minimum) ||
    form.location !== item.location;
  const save = useAction(() =>
    request({
      type: "stock_save",
      item: {
        id: item.id,
        name: item.name,
        kind: item.kind,
        notes: item.notes,
        quantity: Math.max(0, Math.round(Number(form.quantity) || 0)),
        minimum: Math.max(0, Math.round(Number(form.minimum) || 0)),
        location: form.location,
      },
    }),
  );
  const remove = useAction(() => request({ type: "stock_remove", itemId: item.id }));
  const low = item.quantity < item.minimum;
  return (
    <tr className={low ? "stock-low" : undefined}>
      <th scope="row">
        {item.name}
        {item.notes ? <span className="muted"> · {item.notes}</span> : null}
      </th>
      <td>{item.kind === "box" ? "Box" : "Part"}</td>
      <td>
        <input
          type="number"
          min={0}
          aria-label={`${item.name} quantity`}
          value={form.quantity}
          onChange={(e) => setForm({ ...form, quantity: e.target.value })}
        />
        {low && <span className="inline-error"> below minimum</span>}
      </td>
      <td>
        <input
          type="number"
          min={0}
          aria-label={`${item.name} minimum`}
          value={form.minimum}
          onChange={(e) => setForm({ ...form, minimum: e.target.value })}
        />
      </td>
      <td>
        <input
          aria-label={`${item.name} place`}
          value={form.location}
          onChange={(e) => setForm({ ...form, location: e.target.value })}
        />
      </td>
      <td className="row-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={save.busy || !changed}
          onClick={() => void save.trigger()}
        >
          Save
        </button>
        <button
          type="button"
          className="link-button"
          disabled={remove.busy}
          onClick={() => void remove.trigger()}
        >
          Remove
        </button>
        {(save.error ?? remove.error) && <span className="inline-error">{save.error ?? remove.error}</span>}
      </td>
    </tr>
  );
}

function StockTab() {
  const { request } = useStore();
  const { field } = useField();
  const [form, setForm] = useState(EMPTY_STOCK);
  const add = useAction(
    () =>
      request({
        type: "stock_save",
        item: {
          name: form.name,
          kind: form.kind,
          quantity: Math.max(0, Math.round(Number(form.quantity) || 0)),
          minimum: Math.max(0, Math.round(Number(form.minimum) || 0)),
          location: form.location,
          notes: form.notes,
        },
      }),
    () => setForm(EMPTY_STOCK),
  );
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm({ ...form, [key]: event.target.value });
  const stock = field.ops.stock;
  return (
    <>
      <form
        className="panel bots-form"
        onSubmit={(event) => {
          event.preventDefault();
          void add.trigger();
        }}
      >
        <label className="field">
          <span className="field-label">Name</span>
          <input value={form.name} placeholder="e.g. Spare field box" onChange={set("name")} />
        </label>
        <label className="field">
          <span className="field-label">Kind</span>
          <select value={form.kind} onChange={set("kind")}>
            <option value="box">Spare box</option>
            <option value="part">Part</option>
          </select>
        </label>
        <label className="field">
          <span className="field-label">Quantity</span>
          <input type="number" min={0} value={form.quantity} onChange={set("quantity")} />
        </label>
        <label className="field">
          <span className="field-label">Minimum</span>
          <input type="number" min={0} value={form.minimum} onChange={set("minimum")} />
        </label>
        <label className="field">
          <span className="field-label">Where it is kept</span>
          <input value={form.location} onChange={set("location")} />
        </label>
        <label className="field">
          <span className="field-label">Notes</span>
          <input value={form.notes} onChange={set("notes")} />
        </label>
        <div className="row-actions bots-form-wide">
          <button type="submit" className="button button-primary" disabled={add.busy || !form.name.trim()}>
            Add to stock
          </button>
          {add.error && <span className="inline-error">{add.error}</span>}
        </div>
        <p className="field-hint bots-form-wide">
          When an item falls below its minimum, an incident is opened for the field operations bot to order
          more. Bots take items out of stock when a work order needs them.
        </p>
      </form>
      {stock.length === 0 ? (
        <p className="muted agent-quiet">Nothing in stock yet.</p>
      ) : (
        <section className="panel">
          <div className="table-scroll">
            <table className="field-boxes">
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Quantity</th>
                  <th scope="col">Minimum</th>
                  <th scope="col">Place</th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {stock.map((item) => (
                  <StockRow key={`${item.id}:${item.updatedAt}`} item={item} />
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

export function FieldPage({
  incidentId,
  tab: opening,
}: {
  incidentId: string | undefined;
  tab?: "work_orders" | "notices" | "stock" | undefined;
}) {
  const { workspace } = useStore();
  const { field } = useField();
  const [tab, setTab] = useState<FieldTab>(opening ?? "incidents");
  // Opening an incident (from the inbox, a link) shows the incidents; a notice, the notices.
  useEffect(() => {
    if (incidentId) setTab("incidents");
  }, [incidentId]);
  useEffect(() => {
    if (opening) setTab(opening);
  }, [opening]);
  const liveOrders = field.ops.workOrders.filter(
    (o) => o.status === "open" || o.status === "scheduled",
  ).length;
  const drafts = field.ops.notices.filter((n) => n.status === "draft").length;
  const lowStock = field.ops.stock.filter((i) => i.quantity < i.minimum).length;
  const open = field.incidents.filter((i) => i.status !== "resolved").length;
  const tabs: [FieldTab, string][] = [
    ["incidents", open > 0 ? `Incidents (${open})` : "Incidents"],
    ["work_orders", liveOrders > 0 ? `Work orders (${liveOrders})` : "Work orders"],
    ["notices", drafts > 0 ? `Customer notices (${drafts})` : "Customer notices"],
    ["stock", lowStock > 0 ? `Stock (${lowStock} low)` : "Stock"],
    ["sites", "Sites and boxes"],
    [
      "maintenance",
      field.maintenance.length > 0 ? `Maintenance (${field.maintenance.length})` : "Maintenance",
    ],
    ["health", "Health checks"],
    ["infra", "Infrastructure"],
    ["engineering", "Engineering"],
    ["rollouts", field.rollouts.some((r) => r.status === "running") ? "Rollouts ●" : "Rollouts"],
  ];
  return (
    <div className="canvas-inner bots-page field-page">
      <div className="title-row">
        <div>
          <h1>Field</h1>
          <p className="title-line">
            {workspace
              ? `${field.sites.length} site${field.sites.length === 1 ? "" : "s"}, ${workspace.devices.list.length} box${workspace.devices.list.length === 1 ? "" : "es"}, ${open} open incident${open === 1 ? "" : "s"}.`
              : "Connect to the cockpit service to see the field."}
          </p>
        </div>
      </div>
      <div className="segmented agent-tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <label key={id} className="segment">
            <input type="radio" name="field-tab" checked={tab === id} onChange={() => setTab(id)} />
            {label}
          </label>
        ))}
      </div>
      {tab === "incidents" && <Incidents selected={incidentId} />}
      {tab === "work_orders" && <WorkOrdersTab />}
      {tab === "notices" && <NoticesTab />}
      {tab === "stock" && <StockTab />}
      {tab === "sites" && <Sites />}
      {tab === "maintenance" && <MaintenanceTab />}
      {tab === "health" && <HealthTab />}
      {tab === "rollouts" && <RolloutsTab />}
      {tab === "infra" && <InfraTab />}
      {tab === "engineering" && <EngineeringTab />}
    </div>
  );
}
