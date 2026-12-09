/**
 * Field records (ADR 0022): what is wrong and who acts on it (incidents being followed, work orders for a
 * technician, customer notices waiting for approval) as one list with a kind filter, where the devices are
 * (sites with their devices, each device's identity card), maintenance windows, stock, and the field's
 * settings (`FieldSettings.tsx`), each one tab. While the field has no records and its setup is not done,
 * the page shows the setup checklist instead of empty tabs. The bots work on the same records through their
 * field tools; the owner sees and steers them here.
 */

import type {
  CustomerNotice,
  DevicePhoto,
  DeviceSummary,
  FieldTarget,
  Incident,
  IncidentSeverity,
  IncidentStatus,
  Site,
  StockItem,
  WorkOrder,
} from "@vidar/protocol";
import { useEffect, useState } from "react";
import { requestOpenDevice } from "./DevicesPage.tsx";
import { FieldSettingsTab, FieldSetup, useFieldSetup } from "./FieldSettings.tsx";
import { useField } from "./fieldData.ts";
import { locale, msg, plural, t } from "./i18n.tsx";
import { MarkdownText } from "./markdown.tsx";
import { useNav } from "./nav.tsx";
import { useStore } from "./store.tsx";
import { timeAgo, useAction, useNow } from "./ui.tsx";

/** The page's tabs: what is wrong and who acts on it, where the devices are, maintenance, stock, settings. */
type FieldTab = "incidents" | "sites" | "maintenance" | "stock" | "settings";
/** The kinds of record in the list of what is wrong. */
type RecordKind = "incident" | "work_order" | "notice";
type RecordFilter = "all" | RecordKind;
/** One line of that list: an incident, a work order or a customer notice, newest change first. */
interface FieldRecord {
  kind: RecordKind;
  id: string;
  at: string;
}

export const SEVERITY_LABEL: Record<IncidentSeverity, string> = {
  info: msg("Info"),
  warning: msg("Warning"),
  critical: msg("Critical"),
};
export const STATUS_LABEL: Record<IncidentStatus, string> = {
  open: msg("Still open"),
  fixing: msg("Being fixed"),
  waiting: msg("Waiting"),
  escalated: msg("Needs you"),
  resolved: msg("Resolved"),
};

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
          {t(SEVERITY_LABEL[incident.severity])}
        </span>
        <div>
          <h2 className="panel-title">{incident.title}</h2>
          <p className="muted">
            {[
              where(incident),
              t(STATUS_LABEL[incident.status]),
              t("opened {ago}", { ago: timeAgo(incident.openedAt, now) }),
              incident.count > 1 ? t("seen {count} times", { count: incident.count }) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </header>
      {incident.evidence && <MarkdownText className="incident-evidence" text={incident.evidence} />}
      <div className="incident-controls">
        <label className="field">
          <span className="field-label">{t("Bot on it")}</span>
          <select
            value={incident.botId ?? ""}
            disabled={update.busy}
            onChange={(event) => void update.trigger({ botId: event.target.value || null })}
          >
            <option value="">{t("Nobody")}</option>
            {bots.map((bot) => (
              <option key={bot.id} value={bot.id}>
                {bot.name} (@{bot.handle}){bot.enabled ? "" : ` · ${t("off")}`}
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
              {status === "open" ? t("Reopen") : t(STATUS_LABEL[status])}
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
          placeholder={t("Add a note to its log (also saved with a status change)")}
          aria-label={t("Note")}
          onChange={(event) => setNote(event.target.value)}
        />
        <button type="submit" className="button button-small" disabled={update.busy || !note.trim()}>
          {t("Add")}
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
          placeholder={t("GitHub issue that follows it (https://…)")}
          aria-label={t("Issue link")}
          onChange={(event) => setIssue(event.target.value)}
        />
        <button
          type="submit"
          className="button button-secondary button-small"
          disabled={update.busy || issue.trim() === (incident.issueUrl ?? "")}
        >
          {t("Link")}
        </button>
        {incident.issueUrl && (
          <a className="link-button" href={incident.issueUrl} target="_blank" rel="noreferrer">
            {t("Open")}
          </a>
        )}
      </form>
      {update.error && <p className="inline-error">{update.error}</p>}
      {(incident.photos?.length ?? 0) > 0 && <IncidentPhotos incident={incident} />}
      <span className="agent-section-label">{t("Log")}</span>
      <ol className="incident-log">
        {[...incident.steps].reverse().map((step) => (
          <li key={`${step.at}:${step.by}:${step.text.slice(0, 20)}`}>
            <span className="incident-log-who">{step.by}</span>
            <span className="incident-log-text">{step.text}</span>
            <span className="muted" title={new Date(step.at).toLocaleString(locale())}>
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
        <span className="field-label">{t("What is wrong")}</span>
        <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">{t("Severity")}</span>
        <select
          value={draft.severity}
          onChange={(e) => setDraft({ ...draft, severity: e.target.value as IncidentSeverity })}
        >
          {(Object.keys(SEVERITY_LABEL) as IncidentSeverity[]).map((s) => (
            <option key={s} value={s}>
              {t(SEVERITY_LABEL[s])}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Device")}</span>
        <select value={draft.deviceId} onChange={(e) => setDraft({ ...draft, deviceId: e.target.value })}>
          <option value="">{t("None")}</option>
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Site")}</span>
        <select value={draft.siteId} onChange={(e) => setDraft({ ...draft, siteId: e.target.value })}>
          <option value="">{t("The device's, or none")}</option>
          {field.sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Hand to")}</span>
        <select value={draft.botId} onChange={(e) => setDraft({ ...draft, botId: e.target.value })}>
          <option value="">{t("Nobody yet")}</option>
          {bots.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name} (@{b.handle})
            </option>
          ))}
        </select>
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">{t("Details")}</span>
        <textarea
          rows={3}
          value={draft.detail}
          onChange={(e) => setDraft({ ...draft, detail: e.target.value })}
        />
      </label>
      <div className="row-actions bots-form-wide">
        <button type="submit" className="button button-primary" disabled={open.busy || !draft.title.trim()}>
          {t("Open incident")}
        </button>
        {open.error && <span className="inline-error">{open.error}</span>}
      </div>
    </form>
  );
}

/**
 * Incidents, work orders and customer notices as one list, newest change first, with a filter by kind; the
 * chosen record shows beside it. An incident is chosen through the address (a link or the inbox opens it).
 */
function Records({
  selected,
  kind: opening,
  adding: startAdding = false,
}: {
  selected: string | undefined;
  kind?: RecordKind | undefined;
  adding?: boolean;
}) {
  const { workspace } = useStore();
  const { field, bots, devices, where } = useField();
  const { go } = useNav();
  const now = useNow(60_000);
  const owner = workspace?.team.me.role === "owner";
  const users = workspace?.team.users ?? [];
  const [filter, setFilter] = useState<RecordFilter>(opening ?? "all");
  useEffect(() => {
    if (opening) setFilter(opening);
  }, [opening]);
  const [form, setForm] = useState<"incident" | "work_order" | undefined>(
    startAdding ? "incident" : undefined,
  );
  const [editing, setEditing] = useState<string>();
  const [showResolved, setShowResolved] = useState(false);
  const [picked, setPicked] = useState<{ kind: RecordKind; id: string }>();
  useEffect(() => {
    if (selected) setPicked({ kind: "incident", id: selected });
  }, [selected]);
  const shows = (kind: RecordKind) => filter === "all" || filter === kind;
  const records: FieldRecord[] = [
    ...(shows("incident")
      ? field.incidents
          .filter((i) => showResolved || i.status !== "resolved")
          .map((i) => ({ kind: "incident" as const, id: i.id, at: i.updatedAt }))
      : []),
    ...(shows("work_order")
      ? field.ops.workOrders.map((o) => ({ kind: "work_order" as const, id: o.id, at: o.updatedAt }))
      : []),
    ...(shows("notice")
      ? field.ops.notices.map((n) => ({ kind: "notice" as const, id: n.id, at: n.decidedAt ?? n.createdAt }))
      : []),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const chosen =
    records.find((r) => r.kind === picked?.kind && r.id === picked.id) ??
    records.find((r) => r.kind === "incident" && r.id === selected) ??
    records[0];
  const open = field.incidents.filter((i) => i.status !== "resolved").length;
  const liveOrders = field.ops.workOrders.filter(
    (o) => o.status === "open" || o.status === "scheduled",
  ).length;
  const drafts = field.ops.notices.filter((n) => n.status === "draft").length;
  const filters: [RecordFilter, string][] = [
    ["all", t("All")],
    ["incident", open > 0 ? t("Incidents ({count})", { count: open }) : t("Incidents")],
    ["work_order", liveOrders > 0 ? t("Work orders ({count})", { count: liveOrders }) : t("Work orders")],
    ["notice", drafts > 0 ? t("Customer notices ({count})", { count: drafts }) : t("Customer notices")],
  ];
  const choose = (record: FieldRecord) => {
    setPicked({ kind: record.kind, id: record.id });
    setEditing(undefined);
    if (record.kind === "incident") go({ page: "field", incidentId: record.id });
  };
  const line = (record: FieldRecord): { title: string; meta: string; dot?: string } => {
    if (record.kind === "incident") {
      const incident = field.incidents.find((i) => i.id === record.id) as Incident;
      return {
        title: incident.title,
        dot: incident.severity,
        meta: [
          where(incident),
          t(STATUS_LABEL[incident.status]),
          incident.botId ? `@${bots.find((b) => b.id === incident.botId)?.handle ?? t("bot")}` : "",
          timeAgo(incident.updatedAt, now),
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    if (record.kind === "work_order") {
      const order = field.ops.workOrders.find((o) => o.id === record.id) as WorkOrder;
      const technician = users.find((u) => u.id === order.technicianId);
      return {
        title: order.title,
        meta: [
          t("Work order"),
          t(ORDER_STATUS_LABEL[order.status]),
          field.sites.find((s) => s.id === order.siteId)?.name,
          devices.find((d) => d.id === order.deviceId)?.label,
          technician ? t("for {name}", { name: technician.name }) : undefined,
          timeAgo(order.updatedAt, now),
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }
    const notice = field.ops.notices.find((n) => n.id === record.id) as CustomerNotice;
    return {
      title: t("{channel} to {to}", {
        channel: notice.channel === "whatsapp" ? "WhatsApp" : t("E-mail"),
        to: notice.to,
      }),
      meta: [
        t("Customer notice"),
        t(NOTICE_STATUS_LABEL[notice.status]),
        field.sites.find((s) => s.id === notice.siteId)?.name,
        timeAgo(notice.decidedAt ?? notice.createdAt, now),
      ]
        .filter(Boolean)
        .join(" · "),
    };
  };
  const chosenOrder =
    chosen?.kind === "work_order" ? field.ops.workOrders.find((o) => o.id === chosen.id) : undefined;
  const chosenNotice =
    chosen?.kind === "notice" ? field.ops.notices.find((n) => n.id === chosen.id) : undefined;
  const chosenIncident =
    chosen?.kind === "incident" ? field.incidents.find((i) => i.id === chosen.id) : undefined;
  return (
    <>
      <div className="row-actions field-records-bar">
        <div className="segmented field-sections" role="radiogroup" aria-label={t("Show")}>
          {filters.map(([id, label]) => (
            <label key={id} className="segment">
              <input
                type="radio"
                name="field-records"
                checked={filter === id}
                onChange={() => setFilter(id)}
              />
              {label}
            </label>
          ))}
        </div>
        {shows("incident") && (
          <label className="check">
            <input
              type="checkbox"
              checked={showResolved}
              onChange={(e) => setShowResolved(e.target.checked)}
            />
            {t("Show resolved (last 7 days)")}
          </label>
        )}
        <span className="field-records-new">
          <button
            type="button"
            className="button button-secondary"
            aria-expanded={form === "incident"}
            onClick={() => setForm((now) => (now === "incident" ? undefined : "incident"))}
          >
            {form === "incident" ? t("Cancel") : t("Open an incident")}
          </button>
          {owner && (
            <button
              type="button"
              className="button button-secondary"
              aria-expanded={form === "work_order"}
              onClick={() => setForm((now) => (now === "work_order" ? undefined : "work_order"))}
            >
              {t("Write a work order")}
            </button>
          )}
        </span>
      </div>
      {form === "incident" && (
        <OpenIncident
          onOpened={(id) => {
            setForm(undefined);
            go({ page: "field", incidentId: id });
          }}
        />
      )}
      {form === "work_order" && <WorkOrderEditor order={undefined} onDone={() => setForm(undefined)} />}
      {records.length === 0 ? (
        <p className="muted agent-quiet">
          {filter === "incident"
            ? t("No open incidents. The bots open them as they find problems; you can open one here too.")
            : filter === "work_order"
              ? t(
                  "No work orders. When a problem cannot be fixed from afar, a bot (or you) writes one for a technician on the team.",
                )
              : filter === "notice"
                ? t("No customer notices.")
                : t("Nothing open: no incidents, work orders or customer notices.")}
        </p>
      ) : (
        <div className="bots-layout">
          <ul className="bot-list" aria-label={t("Field records")}>
            {records.map((record) => {
              const { title, meta, dot } = line(record);
              return (
                <li key={`${record.kind}:${record.id}`}>
                  <button
                    type="button"
                    className="bot-list-item incident-item"
                    aria-current={record === chosen ? "true" : undefined}
                    onClick={() => choose(record)}
                  >
                    <span
                      className="incident-dot"
                      data-severity={dot}
                      data-kind={record.kind}
                      aria-hidden="true"
                    />
                    <span className="bot-list-text">
                      <span className="bot-list-name">{title}</span>
                      <span className="muted bot-list-meta">{meta}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {chosenIncident && <IncidentDetail key={chosenIncident.id} incident={chosenIncident} />}
          {chosenOrder &&
            (editing === chosenOrder.id ? (
              <WorkOrderEditor
                key={chosenOrder.id}
                order={chosenOrder}
                onDone={() => setEditing(undefined)}
              />
            ) : (
              <WorkOrderDetail
                key={chosenOrder.id}
                order={chosenOrder}
                onChange={() => setEditing(chosenOrder.id)}
              />
            ))}
          {chosenNotice && (
            <NoticeCard key={`${chosenNotice.id}:${chosenNotice.status}`} notice={chosenNotice} />
          )}
        </div>
      )}
    </>
  );
}

// Sites and boxes.

const SITE_FIELD_LABEL = {
  name: msg("Name"),
  customer: msg("Customer"),
  address: msg("Address"),
} as const;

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
          <span className="field-label">{t(SITE_FIELD_LABEL[key])}</span>
          <input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
        </label>
      ))}
      <label className="field bots-form-wide">
        <span className="field-label">{t("Contact (kept on this computer only)")}</span>
        <textarea
          rows={2}
          value={form.contact}
          onChange={(e) => setForm({ ...form, contact: e.target.value })}
        />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">{t("Notes")}</span>
        <textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
      </label>
      <div className="row-actions bots-form-wide">
        <button type="submit" className="button button-primary" disabled={save.busy || !form.name.trim()}>
          {site ? t("Save") : t("Add site")}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          {t("Cancel")}
        </button>
        {site && (
          <button
            type="button"
            className="button button-secondary"
            disabled={remove.busy}
            onClick={() => void remove.trigger()}
          >
            {t("Remove site")}
          </button>
        )}
        {(save.error ?? remove.error) && <span className="inline-error">{save.error ?? remove.error}</span>}
      </div>
    </form>
  );
}

/** A device in a site's list: opens it on the Devices page, where its identity card is edited. */
function SiteDevice({ device, system }: { device: DeviceSummary; system: string | undefined }) {
  const { open } = useNav();
  return (
    <li>
      <span className="box-online" data-online={device.online || undefined} aria-hidden="true" />
      <button
        type="button"
        className="link-button"
        onClick={(event) => {
          requestOpenDevice(device.id);
          open({ page: "devices" }, event);
        }}
      >
        {device.label}
      </button>
      {system && <span className="muted"> · {system}</span>}
    </li>
  );
}

function Sites({ adding = false }: { adding?: boolean }) {
  const { field, devices } = useField();
  const [editing, setEditing] = useState<string | "new" | undefined>(adding ? "new" : undefined);
  const profileOf = (deviceId: string) => field.boxes.find((b) => b.deviceId === deviceId);
  const unplaced = devices.filter((d) => !profileOf(d.id)?.siteId);
  const groups = [
    ...field.sites.map((site) => ({
      site,
      devices: devices.filter((d) => profileOf(d.id)?.siteId === site.id),
    })),
    ...(unplaced.length > 0 ? [{ site: undefined, devices: unplaced }] : []),
  ];
  return (
    <>
      <div className="row-actions">
        <button type="button" className="button button-secondary" onClick={() => setEditing("new")}>
          {t("Add a site")}
        </button>
      </div>
      <p className="field-hint">
        {t("A device's site and what it drives are set on the Devices page, under the device's Overview.")}
      </p>
      {editing !== undefined && (
        <SiteEditor
          key={editing}
          site={editing === "new" ? undefined : field.sites.find((s) => s.id === editing)}
          onDone={() => setEditing(undefined)}
        />
      )}
      {devices.length === 0 && field.sites.length === 0 && (
        <p className="muted">{t("No devices yet: add them on the Devices page.")}</p>
      )}
      {groups.length > 0 && (
        <ul className="field-sites">
          {groups.map(({ site, devices: here }) => (
            <li key={site?.id ?? ""} className="panel">
              {site ? (
                <button
                  type="button"
                  className="link-button field-site-name"
                  onClick={() => setEditing(site.id)}
                >
                  {site.name}
                </button>
              ) : (
                <strong className="field-site-name">{t("No site")}</strong>
              )}
              <span className="muted">
                {[site?.customer, site?.address, plural(here.length, "{count} device", "{count} devices")]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {here.length > 0 && (
                <ul className="field-site-devices">
                  {here.map((device) => (
                    <SiteDevice key={device.id} device={device} system={profileOf(device.id)?.system} />
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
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
          <span className="field-label">{t("Site or device")}</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">{t("Choose…")}</option>
            {field.sites.map((s) => (
              <option key={s.id} value={`site:${s.id}`}>
                {t("Site: {name}", { name: s.name })}
              </option>
            ))}
            {devices.map((d) => (
              <option key={d.id} value={`device:${d.id}`}>
                {t("Device: {name}", { name: d.label })}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t("Hours")}</span>
          <input
            type="number"
            min={0.25}
            step={0.25}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">{t("Why")}</span>
          <input
            value={reason}
            placeholder={t("e.g. filter change")}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <div className="row-actions bots-form-wide">
          <button
            type="submit"
            className="button button-primary"
            disabled={start.busy || !target || !(Number(hours) > 0)}
          >
            {t("Start maintenance")}
          </button>
          {start.error && <span className="inline-error">{start.error}</span>}
        </div>
        <p className="field-hint bots-form-wide">
          {t(
            "While it lasts, nothing is raised for the site or device, its device agent is not woken by its events, and the bots leave it alone. From the phone: /maintenance <site or device> <hours> [reason].",
          )}
        </p>
      </form>
      {field.maintenance.length === 0 ? (
        <p className="muted agent-quiet">{t("Nothing is in maintenance.")}</p>
      ) : (
        <ul className="bot-lessons">
          {field.maintenance.map((m) => (
            <li key={m.id}>
              <span>
                <strong>{m.title}</strong>
                {m.reason ? ` · ${m.reason}` : ""}
              </span>
              <span className="muted">
                {t("until {time} · started {ago} by {name}", {
                  time: new Date(m.until).toLocaleString(locale()),
                  ago: timeAgo(m.startedAt, now),
                  name: m.by,
                })}
              </span>
              <button
                type="button"
                className="link-button"
                disabled={end.busy}
                onClick={() => void end.trigger(m.id)}
              >
                {t("End now")}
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
      <span className="agent-section-label">{t("Photos")}</span>
      <div className="row-actions">
        {(incident.photos ?? []).map((photo, index) => (
          <button
            key={photo.at}
            type="button"
            className="button button-secondary button-small"
            disabled={load.busy}
            onClick={() => void load.trigger(index)}
          >
            {new Date(photo.at).toLocaleString(locale())} · {photo.by}
          </button>
        ))}
      </div>
      {load.error && <p className="inline-error">{load.error}</p>}
      {shown && (
        <img className="incident-photo" src={shown.dataUrl} alt={t("Evidence from the device's camera")} />
      )}
    </div>
  );
}

// Work orders (phase 6).

const ORDER_STATUS_LABEL: Record<WorkOrder["status"], string> = {
  open: msg("Still open"),
  scheduled: msg("Planned"),
  done: msg("Done"),
  cancelled: msg("Cancelled"),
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
        <span className="field-label">{t("Title")}</span>
        <input
          value={form.title}
          placeholder={t("e.g. Replace the device at the North site")}
          onChange={set("title")}
        />
      </label>
      <label className="field">
        <span className="field-label">{t("Kind")}</span>
        <select value={form.kind} onChange={set("kind")}>
          <option value="visit">{t("Visit (fix something)")}</option>
          <option value="install">{t("Installation")}</option>
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Site")}</span>
        <select value={form.siteId} onChange={set("siteId")}>
          <option value="">{t("The device's site")}</option>
          {field.sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Device")}</span>
        <select value={form.deviceId} onChange={set("deviceId")}>
          <option value="">{t("None")}</option>
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Technician")}</span>
        <select value={form.technicianId} onChange={set("technicianId")}>
          <option value="">{t("Nobody yet")}</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">{t("Planned for")}</span>
        <input type="datetime-local" value={form.visitAt} onChange={set("visitAt")} />
      </label>
      <label className="field">
        <span className="field-label">{t("Incident")}</span>
        <select value={form.incidentId} onChange={set("incidentId")}>
          <option value="">{t("None")}</option>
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
        <span className="field-label">{t("Parts to take")}</span>
        <input value={form.parts} placeholder={t("Comma-separated stock names")} onChange={set("parts")} />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">{t("What is wrong")}</span>
        <textarea rows={2} value={form.symptom} onChange={set("symptom")} />
      </label>
      <label className="field bots-form-wide">
        <span className="field-label">{t("What to do on site")}</span>
        <textarea rows={5} value={form.steps} placeholder="1. …" onChange={set("steps")} />
      </label>
      <div className="row-actions bots-form-wide">
        <button type="submit" className="button button-primary" disabled={save.busy || !form.title.trim()}>
          {order ? t("Save") : t("Write work order")}
        </button>
        <button type="button" className="button button-secondary" onClick={onDone}>
          {t("Cancel")}
        </button>
        {save.error && <span className="inline-error">{save.error}</span>}
      </div>
      <p className="field-hint bots-form-wide">
        {t(
          "The work order goes on the board as a card for the technician and into their inbox, with the site's address and contact. Its incident waits for the visit.",
        )}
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
        <span className="field-label">{t("What you found and did")}</span>
        <textarea rows={3} value={result} onChange={(e) => setResult(e.target.value)} />
      </label>
      <div className="row-actions">
        <button
          type="button"
          className="button button-primary"
          disabled={report.busy || !result.trim()}
          onClick={() => void report.trigger("done")}
        >
          {t("Report done")}
        </button>
        <input
          type="datetime-local"
          aria-label={t("Visit planned for")}
          value={visitAt}
          onChange={(e) => setVisitAt(e.target.value)}
        />
        <button
          type="button"
          className="button button-secondary"
          disabled={report.busy || !visitAt}
          onClick={() => void report.trigger("scheduled")}
        >
          {t("Plan the visit")}
        </button>
        <button
          type="button"
          className="link-button"
          disabled={report.busy}
          onClick={() => void report.trigger("cancelled")}
        >
          {t("Cancel the work order")}
        </button>
        {report.error && <span className="inline-error">{report.error}</span>}
      </div>
    </div>
  );
}

/** One work order beside the list: where, what is wrong, what to do, the report form and its change. */
function WorkOrderDetail({ order, onChange }: { order: WorkOrder; onChange: () => void }) {
  const { workspace } = useStore();
  const { field, devices } = useField();
  const now = useNow(60_000);
  const owner = workspace?.team.me.role === "owner";
  const users = workspace?.team.users ?? [];
  const site = field.sites.find((s) => s.id === order.siteId);
  const box = devices.find((d) => d.id === order.deviceId);
  const technician = users.find((u) => u.id === order.technicianId);
  const live = order.status === "open" || order.status === "scheduled";
  const mine = owner || order.technicianId === workspace?.team.me.userId;
  return (
    <article className={`panel field-order field-order-${order.status}`} aria-label={order.title}>
      <div className="field-order-head">
        <h2 className="panel-title">{order.title}</h2>
        <span className={`pill${order.status === "open" ? " pill-warning" : ""}`}>
          {t(ORDER_STATUS_LABEL[order.status])}
        </span>
      </div>
      <span className="muted">
        {[
          order.kind === "install" ? t("Installation") : t("Visit"),
          site?.name,
          box?.label,
          technician ? t("for {name}", { name: technician.name }) : t("no technician yet"),
          order.visitAt
            ? t("planned {time}", { time: new Date(order.visitAt).toLocaleString(locale()) })
            : undefined,
          t("written {ago} by {name}", { ago: timeAgo(order.createdAt, now), name: order.by }),
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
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
                {t("Contact: {contact}", { contact: site.contact })}
              </>
            ) : null}
          </p>
        )}
        {order.symptom && (
          <p>
            <strong>{t("What is wrong:")}</strong> {order.symptom}
          </p>
        )}
        {order.steps && <MarkdownText text={order.steps} />}
        {order.parts.length > 0 && (
          <p>
            <strong>{t("Take:")}</strong> {order.parts.join(", ")}
          </p>
        )}
        {order.result && (
          <p>
            <strong>{t("Report:")}</strong> {order.result}
          </p>
        )}
        {live && mine && <WorkOrderReportForm order={order} />}
        {live && owner && (
          <button type="button" className="link-button" onClick={onChange}>
            {t("Change the work order")}
          </button>
        )}
      </div>
    </article>
  );
}

// Customer notices (phase 6).

const NOTICE_STATUS_LABEL: Record<CustomerNotice["status"], string> = {
  draft: msg("Waiting for you"),
  approved: msg("Approved, not sent"),
  sent: msg("Sent"),
  rejected: msg("Rejected"),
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
    <article className={`panel field-order field-notice field-notice-${notice.status}`}>
      <div className="field-order-head">
        <strong>
          {t("{channel} to {to}", {
            channel: notice.channel === "whatsapp" ? "WhatsApp" : t("E-mail"),
            to: notice.to,
          })}
        </strong>
        <span
          className={`pill${notice.status === "draft" || notice.status === "approved" ? " pill-warning" : ""}`}
        >
          {t(NOTICE_STATUS_LABEL[notice.status])}
        </span>
      </div>
      <span className="muted">
        {[
          site?.name,
          incident ? t("about {title}", { title: incident.title }) : undefined,
          t("written {ago} by {name}", { ago: timeAgo(notice.createdAt, now), name: notice.by }),
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
      {notice.subject && (
        <p>
          <strong>{t("Subject:")}</strong> {notice.subject}
        </p>
      )}
      {notice.status === "draft" ? (
        <>
          <label className="field">
            <span className="field-label">{t("Text (change it before approving if you like)")}</span>
            <textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">{t("Note for the bot")}</span>
            <input
              value={note}
              placeholder={t("Why, if you reject it")}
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
              {t("Approve")}
            </button>
            <button
              type="button"
              className="button button-secondary"
              disabled={decide.busy}
              onClick={() => void decide.trigger("rejected")}
            >
              {t("Reject")}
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
            {notice.channel === "whatsapp" ? t("Open in WhatsApp") : t("Open in your mail app")}
          </a>
          <button
            type="button"
            className="button button-secondary"
            disabled={decide.busy}
            onClick={() => void decide.trigger("sent")}
          >
            {t("Mark sent")}
          </button>
          {decide.error && <span className="inline-error">{decide.error}</span>}
        </div>
      )}
      {notice.note && <p className="muted">{t("Note: {note}", { note: notice.note })}</p>}
      <p className="field-hint">
        {t(
          "Bots only draft messages to customers. Nothing reaches a customer until you approve it and send it yourself from your own WhatsApp or mail app. From the phone: /notices, /approve <id>, /reject <id>.",
        )}
      </p>
    </article>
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
      <td>{item.kind === "box" ? t("Device") : t("Part")}</td>
      <td>
        <input
          type="number"
          min={0}
          aria-label={t("{name} quantity", { name: item.name })}
          value={form.quantity}
          onChange={(e) => setForm({ ...form, quantity: e.target.value })}
        />
        {low && <span className="inline-error"> {t("below minimum")}</span>}
      </td>
      <td>
        <input
          type="number"
          min={0}
          aria-label={t("{name} minimum", { name: item.name })}
          value={form.minimum}
          onChange={(e) => setForm({ ...form, minimum: e.target.value })}
        />
      </td>
      <td>
        <input
          aria-label={t("{name} place", { name: item.name })}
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
          {t("Save")}
        </button>
        <button
          type="button"
          className="link-button"
          disabled={remove.busy}
          onClick={() => void remove.trigger()}
        >
          {t("Remove")}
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
          <span className="field-label">{t("Name")}</span>
          <input value={form.name} placeholder={t("e.g. Spare field device")} onChange={set("name")} />
        </label>
        <label className="field">
          <span className="field-label">{t("Kind")}</span>
          <select value={form.kind} onChange={set("kind")}>
            <option value="box">{t("Spare device")}</option>
            <option value="part">{t("Part")}</option>
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t("Quantity")}</span>
          <input type="number" min={0} value={form.quantity} onChange={set("quantity")} />
        </label>
        <label className="field">
          <span className="field-label">{t("Minimum")}</span>
          <input type="number" min={0} value={form.minimum} onChange={set("minimum")} />
        </label>
        <label className="field">
          <span className="field-label">{t("Where it is kept")}</span>
          <input value={form.location} onChange={set("location")} />
        </label>
        <label className="field">
          <span className="field-label">{t("Notes")}</span>
          <input value={form.notes} onChange={set("notes")} />
        </label>
        <div className="row-actions bots-form-wide">
          <button type="submit" className="button button-primary" disabled={add.busy || !form.name.trim()}>
            {t("Add to stock")}
          </button>
          {add.error && <span className="inline-error">{add.error}</span>}
        </div>
        <p className="field-hint bots-form-wide">
          {t(
            "When an item falls below its minimum, an incident is opened for the field operations bot to order more. Bots take items out of stock when a work order needs them.",
          )}
        </p>
      </form>
      {stock.length === 0 ? (
        <p className="muted agent-quiet">{t("Nothing in stock yet.")}</p>
      ) : (
        <section className="panel">
          <div className="table-scroll">
            <table className="field-boxes">
              <thead>
                <tr>
                  <th scope="col">{t("Item")}</th>
                  <th scope="col">{t("Kind")}</th>
                  <th scope="col">{t("Quantity")}</th>
                  <th scope="col">{t("Minimum")}</th>
                  <th scope="col">{t("Place")}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t("Actions")}</span>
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

/** Which tab a `tab` in the address opens, and which kind of record it filters to. */
const OPENING: Record<"work_orders" | "notices" | "stock", { tab: FieldTab; kind?: RecordKind }> = {
  work_orders: { tab: "incidents", kind: "work_order" },
  notices: { tab: "incidents", kind: "notice" },
  stock: { tab: "stock" },
};

export function FieldPage({
  incidentId,
  tab: opening,
}: {
  incidentId: string | undefined;
  tab?: "work_orders" | "notices" | "stock" | undefined;
}) {
  const { workspace } = useStore();
  const { field } = useField();
  const setup = useFieldSetup();
  const [tab, setTab] = useState<FieldTab>(opening ? OPENING[opening].tab : "incidents");
  /** Set once the user leaves the setup checklist for the records, and what to open there first. */
  const [browsing, setBrowsing] = useState<{ adding?: "incident" | "site" }>();
  // Opening an incident (from the inbox, a link) shows the incidents; a notice, the notices.
  useEffect(() => {
    if (incidentId) setTab("incidents");
  }, [incidentId]);
  useEffect(() => {
    if (opening) setTab(OPENING[opening].tab);
  }, [opening]);
  const liveOrders = field.ops.workOrders.filter(
    (o) => o.status === "open" || o.status === "scheduled",
  ).length;
  const drafts = field.ops.notices.filter((n) => n.status === "draft").length;
  const lowStock = field.ops.stock.filter((i) => i.quantity < i.minimum).length;
  const open = field.incidents.filter((i) => i.status !== "resolved").length;
  const waiting = open + liveOrders + drafts;
  // Nothing recorded yet and the setup not done: the checklist is the page until the user asks for more.
  const empty =
    field.incidents.length === 0 &&
    field.ops.workOrders.length === 0 &&
    field.ops.notices.length === 0 &&
    field.sites.length === 0 &&
    field.maintenance.length === 0 &&
    field.ops.stock.length === 0;
  const fresh = workspace !== undefined && empty && setup.left > 0 && !browsing && !incidentId && !opening;
  const tabs: [FieldTab, string][] = [
    ["incidents", waiting > 0 ? t("Incidents ({count})", { count: waiting }) : t("Incidents")],
    ["sites", t("Sites")],
    [
      "maintenance",
      field.maintenance.length > 0
        ? t("Maintenance ({count})", { count: field.maintenance.length })
        : t("Maintenance"),
    ],
    ["stock", lowStock > 0 ? t("Stock ({count} low)", { count: lowStock }) : t("Stock")],
    ["settings", t("Settings")],
  ];
  const browse = (next: FieldTab, adding?: "incident" | "site") => {
    setTab(next);
    setBrowsing(adding ? { adding } : {});
  };
  return (
    <div className="canvas-inner bots-page field-page">
      <div className="title-row">
        <div>
          <h1>{t("Field records")}</h1>
          <p className="title-line">
            {workspace
              ? t("{sites}, {boxes}, {incidents}.", {
                  sites: plural(field.sites.length, "{count} site", "{count} sites"),
                  boxes: plural(workspace.devices.list.length, "{count} device", "{count} devices"),
                  incidents: plural(open, "{count} open incident", "{count} open incidents"),
                })
              : t("Connect to the Vidar service to see the field.")}
          </p>
        </div>
      </div>
      {fresh ? (
        <>
          <FieldSetup />
          <div className="row-actions field-fresh-actions">
            <span className="muted">{t("Or start with a record:")}</span>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => browse("incidents", "incident")}
            >
              {t("Open an incident")}
            </button>
            <button type="button" className="button button-secondary" onClick={() => browse("sites", "site")}>
              {t("Add a site")}
            </button>
            <button type="button" className="link-button" onClick={() => browse("incidents")}>
              {t("Show the records")}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="segmented agent-tabs" role="tablist">
            {tabs.map(([id, label]) => (
              <label key={id} className="segment">
                <input type="radio" name="field-tab" checked={tab === id} onChange={() => setTab(id)} />
                {label}
              </label>
            ))}
          </div>
          {tab === "incidents" && (
            <Records
              selected={incidentId}
              kind={opening ? OPENING[opening].kind : undefined}
              adding={browsing?.adding === "incident"}
            />
          )}
          {tab === "sites" && <Sites adding={browsing?.adding === "site"} />}
          {tab === "maintenance" && <MaintenanceTab />}
          {tab === "stock" && <StockTab />}
          {tab === "settings" && <FieldSettingsTab />}
        </>
      )}
    </div>
  );
}
