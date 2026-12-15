/**
 * The field (ADR 0022, phase 2): what is known about the sites and the boxes in them, for the field
 * operations bots and the owner.
 *
 * - Each box's history: every event but heartbeats, and a telemetry sample from a heartbeat every
 *   15 minutes.
 * - Sites and box identity cards.
 * - Maintenance windows: while one is on, nothing is raised for its site or box, and agents leave it alone.
 * - Incidents: problems followed until they are resolved, each with a log of who did what.
 *
 * Incidents reach the owner's inbox (and the gateways that have `incidents` on) when they open, are handed to
 * the owner, and close.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FieldAccess } from "@vidar/harness";
import {
  type BoxProfile,
  type BoxSnapshot,
  type DeviceEvent,
  type DeviceEventRecord,
  type DeviceHistory,
  type DevicePhoto,
  type FieldTarget,
  type FieldView,
  INFRA_RULES,
  type Incident,
  type IncidentSeverity,
  type IncidentStatus,
  MAINTENANCE_MAX_HOURS,
  type Maintenance,
  OWNER_USER_ID,
  type Rollout,
  type Site,
  type SiteDraft,
} from "@vidar/protocol";
import type { EspDeviceRow, ServiceDatabase } from "./db.ts";
import { historyCells, latestReading, READING_MS } from "./device-history.ts";
import type { FieldOps } from "./field-ops.ts";
import type { NewInboxItem } from "./inbox.ts";

type FieldOpsTools = ReturnType<FieldOps["tools"]>;

import { RequestError } from "./runs.ts";

/** A heartbeat is kept as a telemetry sample at most this often per box. */
export const SAMPLE_EVERY_MS = 15 * 60_000;
/** Resolved incidents stay in the view this long. */
const RESOLVED_SHOWN_MS = 7 * 24 * 60 * 60_000;
/** How many open incidents and maintenance windows a bot's prompt names. */
export const CONTEXT_ITEMS = 12;
const SEVERITY_RANK: Record<IncidentSeverity, number> = { info: 0, warning: 1, critical: 2 };
/** Rules whose incidents are told apart by their title too (manual ones, and the infrastructure checks: two brokers down are two problems). */
const INFRA_TITLED: ReadonlySet<string> = new Set<string>([...INFRA_RULES, "ci_failed", "stock_low"]);
/** Who acted, in logs: the owner from the app, or the service itself. */
export const BY_USER = "you";
export const BY_SERVICE = "vidar";

export interface FieldDeps {
  db: ServiceDatabase;
  devices: { list(): EspDeviceRow[]; get(deviceId: string): EspDeviceRow | undefined };
  inbox: { add(item: NewInboxItem, userId: string): void };
  bots: {
    list(): readonly { id: string; name: string; handle: string }[];
    /** The bot takes the incident: it is woken with it. */
    assign(botId: string, incident: Incident): void;
  };
  /** A photo from a box's camera (only boxes with one); saved on this computer. */
  camera?(deviceId: string): Promise<DevicePhoto>;
  changed(): void;
  now?: () => number;
}

export class FieldManager {
  readonly #lastSample = new Map<string, number>();
  readonly #now: () => number;
  /** Told every incident that is resolved (phase 5: its GitHub issue is closed). */
  onResolved?: (incident: Incident) => void;
  /** Backups and rollouts (phase 3), set by the service once the scanner and the rollouts exist. */
  ops?: {
    /** The latest infrastructure reading (phase 4), and a fresh one. */
    infraStatus(): unknown;
    infraCheck(): Promise<unknown>;
    /** The engineer's repository: CI and bot pull requests (phase 5), and a fresh look at GitHub. */
    engineering(): unknown;
    /** Work orders, customer notices and stock (phase 6), acting as `by`. */
    fieldOps?(by: string): FieldOpsTools;
    /** The counted facts of the last days, and a report's words from the lead (phase 7). */
    reportFacts?(days: number): unknown;
    publishReport?(id: string, text: string, by: string): unknown;
    engineeringPoll(): Promise<unknown>;
    snapshot(deviceId: string, by: string): Promise<BoxSnapshot>;
    snapshots(deviceId: string): BoxSnapshot[];
    rollouts(): Rollout[];
    startRollout(params: {
      kind: "esp" | "stm";
      version: string;
      deviceIds?: string[];
      batchSize?: number;
      watchMinutes?: number;
      by: string;
    }): string;
    controlRollout(id: string, action: "pause" | "resume" | "stop"): void;
  };

  /** The work order, notice and stock tools, when the service set them up. */
  #fieldOps(by: string): Partial<FieldAccess> {
    const tools = this.ops?.fieldOps?.(by);
    if (!tools) return {};
    const json = (value: unknown) => value as Record<string, unknown>;
    return {
      workOrders: () => tools.workOrders().map(json),
      technicians: () => tools.technicians().map(json),
      saveWorkOrder: (fields) => json(tools.saveWorkOrder(fields) ?? {}),
      notices: () => tools.notices().map(json),
      draftNotice: (fields) => json(tools.draftNotice(fields)),
      stock: () => tools.stock().map(json),
      adjustStock: (name, delta, note) => json(tools.adjustStock(name, delta, note)),
    };
  }

  #ops(): NonNullable<FieldManager["ops"]> {
    if (!this.ops) throw new RequestError("Backups and rollouts are not reachable here.");
    return this.ops;
  }

  constructor(private readonly deps: FieldDeps) {
    this.#now = deps.now ?? Date.now;
  }

  #iso(offsetMs = 0): string {
    return new Date(this.#now() + offsetMs).toISOString();
  }

  // History.

  /** A board event: kept, except heartbeats, which become a sample every 15 minutes. */
  record(deviceId: string, event: DeviceEvent): void {
    const { at, data } = event;
    if (event.name === "heartbeat") {
      const last = this.#lastSample.get(deviceId) ?? 0;
      if (this.#now() - last < SAMPLE_EVERY_MS) return;
      this.#lastSample.set(deviceId, this.#now());
      this.deps.db.addDeviceEvent({ deviceId, at, name: "sample", kind: "sample", data });
      return;
    }
    this.deps.db.addDeviceEvent({ deviceId, at, name: event.name, kind: "event", data });
  }

  history(deviceId: string, limit: number, since?: string): DeviceEventRecord[] {
    return this.deps.db.listDeviceEvents(deviceId, limit, since);
  }

  /** Every box's history strip since `from` in cells of `cellMinutes`, and its reading of the last hours. */
  histories(from: string, cellMinutes: number): DeviceHistory[] {
    const now = this.#now();
    const start = Date.parse(from);
    // The reading reaches back further than a short strip.
    const since = new Date(Math.min(start, now - READING_MS)).toISOString();
    return this.deps.devices.list().map((device) => {
      const records = this.deps.db.listDeviceActivity(device.id, since);
      const reading = latestReading(records);
      return {
        deviceId: device.id,
        ...historyCells(records, {
          from: start,
          cellMs: cellMinutes * 60_000,
          now,
          createdAt: Date.parse(device.createdAt),
          onlineNow: device.online,
        }),
        ...(reading ? { reading } : {}),
      };
    });
  }

  // Lookup.

  #device(nameOrId: string): EspDeviceRow {
    const key = nameOrId.trim().toLocaleLowerCase();
    const devices = this.deps.devices.list();
    const found =
      devices.find((d) => d.id === nameOrId) ??
      devices.find((d) => [d.label, ...d.aliases].some((n) => n.toLocaleLowerCase() === key));
    if (!found)
      throw new RequestError(
        `No box called "${nameOrId}". Boxes: ${devices.map((d) => d.label).join(", ") || "none"}.`,
      );
    return found;
  }

  #site(nameOrId: string): Site {
    const key = nameOrId.trim().toLocaleLowerCase();
    const sites = this.deps.db.listSites();
    const found =
      sites.find((s) => s.id === nameOrId) ?? sites.find((s) => s.name.toLocaleLowerCase() === key);
    if (!found)
      throw new RequestError(
        `No site called "${nameOrId}". Sites: ${sites.map((s) => s.name).join(", ") || "none"}.`,
      );
    return found;
  }

  #profile(deviceId: string): BoxProfile | undefined {
    return this.deps.db.listBoxProfiles().find((p) => p.deviceId === deviceId);
  }

  #requireIncident(id: string): Incident {
    const incident = this.deps.db.getIncident(id);
    if (!incident) throw new RequestError(`No incident ${id}.`);
    return incident;
  }

  // Sites and boxes.

  saveSite(draft: SiteDraft): string {
    const existing = draft.id ? this.deps.db.listSites().find((s) => s.id === draft.id) : undefined;
    if (draft.id && !existing) throw new RequestError("That site was removed.");
    const now = this.#iso();
    const site: Site = {
      ...draft,
      id: existing?.id ?? crypto.randomUUID().slice(0, 8),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.deps.db.saveSite(site);
    this.deps.changed();
    return site.id;
  }

  removeSite(siteId: string): void {
    if (!this.deps.db.removeSite(siteId)) throw new RequestError("That site was removed already.");
    for (const profile of this.deps.db.listBoxProfiles())
      if (profile.siteId === siteId) {
        const { siteId: _gone, ...rest } = profile;
        this.deps.db.saveBoxProfile({ ...rest, updatedAt: this.#iso() });
      }
    this.deps.changed();
  }

  setBox(params: {
    deviceId: string;
    siteId?: string | null;
    system?: string;
    installedAt?: string | null;
    notes?: string;
  }): BoxProfile {
    if (!this.deps.devices.get(params.deviceId)) throw new RequestError("This box was removed from Vidar.");
    if (params.siteId && !this.deps.db.listSites().some((s) => s.id === params.siteId))
      throw new RequestError("That site was removed.");
    const current: BoxProfile = this.#profile(params.deviceId) ?? {
      deviceId: params.deviceId,
      system: "",
      notes: "",
      updatedAt: this.#iso(),
    };
    const next: BoxProfile = { ...current, updatedAt: this.#iso() };
    if (params.siteId === null) delete next.siteId;
    else if (params.siteId !== undefined) next.siteId = params.siteId;
    if (params.installedAt === null) delete next.installedAt;
    else if (params.installedAt !== undefined) next.installedAt = params.installedAt;
    if (params.system !== undefined) next.system = params.system;
    if (params.notes !== undefined) next.notes = params.notes;
    this.deps.db.saveBoxProfile(next);
    this.deps.changed();
    return next;
  }

  /** A box was removed from Vidar: its card goes, its history and incidents stay. */
  forgetBox(deviceId: string): void {
    this.deps.db.removeBoxProfile(deviceId);
    this.#lastSample.delete(deviceId);
  }

  // Maintenance.

  #titleOf(target: FieldTarget): string {
    if (target.kind === "site")
      return this.deps.db.listSites().find((s) => s.id === target.id)?.name ?? "Site";
    return this.deps.devices.get(target.id)?.label ?? "Box";
  }

  maintenance(): Maintenance[] {
    return this.deps.db.listMaintenance(this.#iso());
  }

  startMaintenance(target: FieldTarget, hours: number, reason: string, by: string): string {
    if (!(hours > 0 && hours <= MAINTENANCE_MAX_HOURS))
      throw new RequestError(`A window lasts more than 0 and at most ${MAINTENANCE_MAX_HOURS} hours.`);
    if (target.kind === "site" && !this.deps.db.listSites().some((s) => s.id === target.id))
      throw new RequestError("That site was removed.");
    if (target.kind === "device" && !this.deps.devices.get(target.id))
      throw new RequestError("This box was removed from Vidar.");
    const entry: Maintenance = {
      id: crypto.randomUUID().slice(0, 8),
      target,
      title: this.#titleOf(target),
      until: this.#iso(hours * 60 * 60_000),
      reason: reason.trim(),
      startedAt: this.#iso(),
      by,
    };
    this.deps.db.saveMaintenance(entry);
    this.deps.changed();
    return entry.id;
  }

  endMaintenance(id: string): void {
    if (!this.deps.db.removeMaintenance(id))
      throw new RequestError("That maintenance window is over already.");
    this.deps.changed();
  }

  /** The window in force for a box (its own, or its site's). */
  maintenanceOf(target: { deviceId?: string; siteId?: string }): Maintenance | undefined {
    const siteId = target.siteId ?? (target.deviceId ? this.#profile(target.deviceId)?.siteId : undefined);
    return this.maintenance().find(
      (m) =>
        (target.deviceId !== undefined && m.target.kind === "device" && m.target.id === target.deviceId) ||
        (siteId !== undefined && m.target.kind === "site" && m.target.id === siteId),
    );
  }

  // Incidents.

  #notify(incident: Incident, tone: NewInboxItem["tone"], title: string, detail?: string): void {
    this.deps.inbox.add(
      { kind: "incident", tone, title, ...(detail ? { detail } : {}), incidentId: incident.id },
      OWNER_USER_ID,
    );
  }

  #where(incident: Pick<Incident, "siteId" | "deviceId">): string {
    const box = incident.deviceId ? this.deps.devices.get(incident.deviceId)?.label : undefined;
    const site = incident.siteId
      ? this.deps.db.listSites().find((s) => s.id === incident.siteId)?.name
      : undefined;
    return [box, site].filter(Boolean).join(" at ");
  }

  /**
   * Opens an incident, or, when the same problem (rule and place) is open already, counts it again and
   * raises its severity if this one is worse. Refused while its box or site is in maintenance, unless the
   * owner opens it.
   */
  open(params: {
    title: string;
    severity: IncidentSeverity;
    rule?: string;
    siteId?: string;
    deviceId?: string;
    evidence?: string;
    botId?: string;
    by: string;
  }): { incident: Incident; created: boolean } {
    if (params.deviceId && !this.deps.devices.get(params.deviceId))
      throw new RequestError("This box was removed from Vidar.");
    const siteId = params.siteId ?? (params.deviceId ? this.#profile(params.deviceId)?.siteId : undefined);
    const window = this.maintenanceOf({
      ...(params.deviceId ? { deviceId: params.deviceId } : {}),
      ...(siteId ? { siteId } : {}),
    });
    if (window && params.by !== BY_USER)
      throw new RequestError(
        `${window.title} is in maintenance until ${window.until}${window.reason ? ` (${window.reason})` : ""}: nothing is raised for it and it is left alone.`,
      );
    const rule = params.rule ?? "manual";
    const same = this.deps.db
      .listIncidents(this.#iso())
      .find(
        (i) =>
          i.status !== "resolved" &&
          i.rule === rule &&
          i.deviceId === params.deviceId &&
          i.siteId === siteId &&
          (!(rule === "manual" || INFRA_TITLED.has(rule)) || i.title === params.title),
      );
    const now = this.#iso();
    if (same) {
      const worse = SEVERITY_RANK[params.severity] > SEVERITY_RANK[same.severity];
      const next: Incident = {
        ...same,
        count: same.count + 1,
        ...(worse ? { severity: params.severity } : {}),
        steps: [
          ...same.steps,
          {
            at: now,
            by: params.by,
            text: `Seen again${worse ? `, now ${params.severity}` : ""}${params.evidence ? `: ${params.evidence}` : "."}`,
          },
        ],
        updatedAt: now,
      };
      this.deps.db.saveIncident(next);
      if (worse && params.severity === "critical")
        this.#notify(next, "failed", `Incident is critical now: ${next.title}`, this.#where(next));
      this.deps.changed();
      return { incident: next, created: false };
    }
    const incident: Incident = {
      id: crypto.randomUUID().slice(0, 8),
      title: params.title,
      rule,
      severity: params.severity,
      status: "open",
      ...(siteId ? { siteId } : {}),
      ...(params.deviceId ? { deviceId: params.deviceId } : {}),
      evidence: params.evidence ?? "",
      steps: [{ at: now, by: params.by, text: `Opened${params.evidence ? `: ${params.evidence}` : "."}` }],
      count: 1,
      openedAt: now,
      updatedAt: now,
    };
    this.deps.db.saveIncident(incident);
    // Info is kept quietly; warnings and worse reach the owner.
    if (incident.severity !== "info")
      this.#notify(
        incident,
        incident.severity === "critical" ? "failed" : "warning",
        `Incident: ${incident.title}`,
        [this.#where(incident), params.evidence].filter(Boolean).join(" · "),
      );
    this.deps.changed();
    if (params.botId)
      return { incident: this.update(incident.id, { botId: params.botId, by: params.by }), created: true };
    return { incident, created: true };
  }

  update(
    incidentId: string,
    change: {
      status?: IncidentStatus;
      note?: string;
      botId?: string | null;
      issueUrl?: string | null;
      by: string;
    },
  ): Incident {
    const current = this.#requireIncident(incidentId);
    const now = this.#iso();
    const next: Incident = { ...current, steps: [...current.steps], updatedAt: now };
    const said: string[] = [];
    if (change.botId === null) {
      delete next.botId;
      said.push("No bot on it now.");
    } else if (change.botId !== undefined && change.botId !== current.botId) {
      const bot = this.deps.bots.list().find((b) => b.id === change.botId);
      if (!bot) throw new RequestError("That bot was removed.");
      next.botId = bot.id;
      said.push(`Handed to ${bot.name} (@${bot.handle}).`);
    }
    if (change.issueUrl === null) delete next.issueUrl;
    else if (change.issueUrl !== undefined) {
      next.issueUrl = change.issueUrl;
      said.push(`Followed in ${change.issueUrl}.`);
    }
    if (change.status !== undefined && change.status !== current.status) {
      next.status = change.status;
      if (change.status === "resolved") next.resolvedAt = now;
      else delete next.resolvedAt;
      said.push(`Status: ${change.status}.`);
    }
    if (change.note) said.push(change.note);
    if (said.length === 0) return current;
    next.steps.push({ at: now, by: change.by, text: said.join(" ") });
    this.deps.db.saveIncident(next);
    if (next.status !== current.status) {
      if (next.status === "escalated")
        this.#notify(next, "waiting", `Incident needs you: ${next.title}`, change.note ?? this.#where(next));
      else if (next.status === "resolved" && current.severity !== "info")
        this.#notify(next, "ok", `Resolved: ${next.title}`, change.note ?? "");
      if (next.status === "resolved") this.onResolved?.(next);
    }
    if (next.botId && next.botId !== current.botId && next.status !== "resolved")
      this.deps.bots.assign(next.botId, next);
    this.deps.changed();
    return next;
  }

  /** Open incidents a bot holds, for its prompt and when it is turned on. */
  assigned(botId: string): Incident[] {
    return this.deps.db
      .listIncidents(this.#iso())
      .filter((i) => i.botId === botId && i.status !== "resolved");
  }

  /** Takes a photo with a box's camera as evidence for an incident, and logs it. */
  async photo(incidentId: string, deviceId: string, by: string): Promise<Incident> {
    const camera = this.deps.camera;
    if (!camera) throw new RequestError("No camera is reachable here.");
    const device = this.deps.devices.get(deviceId);
    if (!device) throw new RequestError("This box was removed from Vidar.");
    this.#requireIncident(incidentId);
    const shot = await camera(deviceId);
    // Read again: the incident may have changed while the photo was taken.
    const current = this.#requireIncident(incidentId);
    const now = this.#iso();
    const next: Incident = {
      ...current,
      photos: [...(current.photos ?? []), { at: now, by, deviceId, path: shot.path }],
      steps: [...current.steps, { at: now, by, text: `Took a photo with ${device.label}'s camera.` }],
      updatedAt: now,
    };
    this.deps.db.saveIncident(next);
    this.deps.changed();
    return next;
  }

  /** One of an incident's photos, read back from this computer. */
  readPhoto(incidentId: string, index: number): DevicePhoto {
    const photo = this.#requireIncident(incidentId).photos?.[index];
    if (!photo) throw new RequestError("That photo is not there.");
    let jpeg: Buffer;
    try {
      jpeg = readFileSync(photo.path);
    } catch {
      throw new RequestError("The photo's file was removed from this computer.");
    }
    return {
      dataUrl: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
      path: photo.path,
      width: 0,
      height: 0,
      size: jpeg.length,
      sha256: createHash("sha256").update(jpeg).digest("hex"),
      at: photo.at,
    };
  }

  /** Every incident not resolved yet. */
  openIncidents(): Incident[] {
    return this.deps.db.listIncidents(this.#iso()).filter((i) => i.status !== "resolved");
  }

  // Views.

  /** The field's records; the health settings, last check and rollouts come from their own managers. */
  view(
    extra: Pick<FieldView, "settings" | "rollouts" | "infra" | "ops"> & { lastScanAt?: string | undefined },
  ): FieldView {
    return {
      sites: this.deps.db.listSites(),
      boxes: this.deps.db.listBoxProfiles(),
      maintenance: this.maintenance(),
      incidents: this.deps.db.listIncidents(this.#iso(-RESOLVED_SHOWN_MS)).slice(0, 200),
      settings: extra.settings,
      rollouts: extra.rollouts,
      infra: extra.infra,
      ops: extra.ops,
      ...(extra.lastScanAt ? { lastScanAt: extra.lastScanAt } : {}),
    };
  }

  /** A short picture of the field for a bot's prompt. */
  context(): string {
    const open = this.deps.db.listIncidents(this.#iso()).filter((i) => i.status !== "resolved");
    const windows = this.maintenance();
    // A bot's prompt names at most this many of each (ADR 0035); the incident and maintenance tools list all.
    const shown = open.slice(0, CONTEXT_ITEMS);
    const more = (all: number, listed: number, tool: string) =>
      all > listed ? ` …and ${all - listed} more (the ${tool} tool lists them)` : "";
    return [
      open.length > 0
        ? `Open incidents: ${shown.map((i) => `${i.id} "${i.title}" (${i.severity}, ${i.status}${i.botId ? `, ${this.deps.bots.list().find((b) => b.id === i.botId)?.handle ?? "a bot"}` : ""})`).join("; ")}${more(open.length, shown.length, "incident")}.`
        : "No open incidents.",
      windows.length > 0
        ? `In maintenance now (leave alone): ${windows
            .slice(0, CONTEXT_ITEMS)
            .map((m) => `${m.title} until ${m.until}${m.reason ? ` (${m.reason})` : ""}`)
            .join("; ")}${more(windows.length, Math.min(windows.length, CONTEXT_ITEMS), "maintenance")}.`
        : "Nothing is in maintenance.",
    ].join("\n");
  }

  /** What one session gets, acting as `by` ("@tech", or "you" for the owner's own agents). */
  access(by: string, selfBotId?: string): FieldAccess {
    const boxView = (device: EspDeviceRow) => {
      const profile = this.#profile(device.id);
      const site = profile?.siteId
        ? this.deps.db.listSites().find((s) => s.id === profile.siteId)
        : undefined;
      return {
        id: device.id,
        name: device.label,
        aliases: device.aliases,
        online: device.online,
        ...(device.lastSeenAt ? { lastSeen: device.lastSeenAt } : {}),
        ...(device.info ? { info: device.info } : {}),
        identity: profile ?? null,
        site: site ? { id: site.id, name: site.name, customer: site.customer, address: site.address } : null,
        maintenance: this.maintenanceOf({ deviceId: device.id }) ?? null,
        openIncidents: this.deps.db
          .listIncidents(this.#iso())
          .filter((i) => i.deviceId === device.id && i.status !== "resolved")
          .map((i) => ({ id: i.id, title: i.title, severity: i.severity, status: i.status })),
      };
    };
    const incidentView = (incident: Incident) => ({
      ...incident,
      where: this.#where(incident),
      bot: incident.botId
        ? (this.deps.bots.list().find((b) => b.id === incident.botId)?.handle ?? null)
        : null,
    });
    return {
      sites: () =>
        this.deps.db.listSites().map((site) => ({
          ...site,
          boxes: this.deps.db
            .listBoxProfiles()
            .filter((p) => p.siteId === site.id)
            .map((p) => this.deps.devices.get(p.deviceId)?.label ?? p.deviceId),
        })),
      site: (nameOrId) => {
        const site = this.#site(nameOrId);
        const boxes = this.deps.db
          .listBoxProfiles()
          .filter((p) => p.siteId === site.id)
          .flatMap((p) => {
            const device = this.deps.devices.get(p.deviceId);
            return device ? [boxView(device)] : [];
          });
        return { ...site, boxes, maintenance: this.maintenanceOf({ siteId: site.id }) ?? null };
      },
      saveSite: (fields) => {
        const existing = fields.id ? this.#site(fields.id) : undefined;
        if (!existing && !fields.name?.trim()) throw new RequestError("A new site needs a name.");
        const id = this.saveSite({
          ...(existing ? { id: existing.id } : {}),
          name: (fields.name ?? existing?.name ?? "").trim(),
          customer: fields.customer ?? existing?.customer ?? "",
          address: fields.address ?? existing?.address ?? "",
          contact: fields.contact ?? existing?.contact ?? "",
          notes: fields.notes ?? existing?.notes ?? "",
        });
        return this.#site(id);
      },
      box: (nameOrId) => boxView(this.#device(nameOrId)),
      setBox: (nameOrId, fields) => {
        const device = this.#device(nameOrId);
        this.setBox({
          deviceId: device.id,
          ...(fields.site === undefined
            ? {}
            : { siteId: fields.site === null ? null : this.#site(fields.site).id }),
          ...(fields.system === undefined ? {} : { system: fields.system }),
          ...(fields.installedAt === undefined ? {} : { installedAt: fields.installedAt }),
          ...(fields.notes === undefined ? {} : { notes: fields.notes }),
        });
        return boxView(device);
      },
      history: (nameOrId, options) => {
        const device = this.#device(nameOrId);
        const since =
          options.sinceHours === undefined ? undefined : this.#iso(-options.sinceHours * 60 * 60_000);
        const records = this.history(device.id, options.names ? 2_000 : options.last, since);
        return (options.names ? records.filter((r) => options.names?.includes(r.name)) : records)
          .slice(0, options.last)
          .map(({ deviceId: _id, ...rest }) => rest);
      },
      incidents: (filter) => {
        const box = filter.box ? this.#device(filter.box).id : undefined;
        const site = filter.site ? this.#site(filter.site).id : undefined;
        return this.deps.db
          .listIncidents(this.#iso(-RESOLVED_SHOWN_MS))
          .filter(
            (i) =>
              (filter.all || i.status !== "resolved") &&
              (box === undefined || i.deviceId === box) &&
              (site === undefined || i.siteId === site),
          )
          .map((i) => {
            const { steps, ...rest } = incidentView(i);
            return { ...rest, lastStep: steps.at(-1) };
          });
      },
      incident: (id) => incidentView(this.#requireIncident(id)),
      openIncident: (fields) => {
        const deviceId = fields.box ? this.#device(fields.box).id : undefined;
        const siteId = fields.site ? this.#site(fields.site).id : undefined;
        const { incident, created } = this.open({
          title: fields.title,
          severity: fields.severity,
          ...(fields.rule ? { rule: fields.rule } : {}),
          ...(deviceId ? { deviceId } : {}),
          ...(siteId ? { siteId } : {}),
          ...(fields.evidence ? { evidence: fields.evidence } : {}),
          by,
        });
        return { incident: incidentView(incident), created };
      },
      updateIncident: (id, change) => {
        let botId: string | null | undefined;
        if (change.assign !== undefined) {
          const to = change.assign.trim().toLowerCase();
          if (to === "me") {
            if (!selfBotId)
              throw new RequestError('Only a bot can take an incident with "me"; name a bot with @handle.');
            botId = selfBotId;
          } else if (to === "none" || to === "user") botId = null;
          else {
            const bot = this.deps.bots.list().find((b) => b.handle === to.replace(/^@/, ""));
            if (!bot) throw new RequestError(`No bot is called ${change.assign}.`);
            botId = bot.id;
          }
        }
        return incidentView(
          this.update(id, {
            ...(change.status ? { status: change.status } : {}),
            ...(change.note ? { note: change.note } : {}),
            ...(botId === undefined ? {} : { botId }),
            ...(change.issueUrl ? { issueUrl: change.issueUrl } : {}),
            by,
          }),
        );
      },
      maintenance: () => this.maintenance(),
      startMaintenance: (target, hours, reason) => {
        const device = this.deps.devices
          .list()
          .find(
            (d) =>
              d.id === target ||
              [d.label, ...d.aliases].some((n) => n.toLocaleLowerCase() === target.toLocaleLowerCase()),
          );
        const ref: FieldTarget = device
          ? { kind: "device", id: device.id }
          : { kind: "site", id: this.#site(target).id };
        const id = this.startMaintenance(ref, hours, reason, by);
        return this.maintenance().find((m) => m.id === id) ?? {};
      },
      endMaintenance: (id) => this.endMaintenance(id),
      photo: async (incidentId, box) => incidentView(await this.photo(incidentId, this.#device(box).id, by)),
      backup: async (box) => {
        const ops = this.#ops();
        const { esp: _esp, stm: _stm, ...shown } = await ops.snapshot(this.#device(box).id, by);
        return { ...shown, saved: "The full status and Wi-Fi list are in it: box_backup get shows them." };
      },
      backups: (box, full) =>
        this.#ops()
          .snapshots(this.#device(box).id)
          .map((s) =>
            full ? s : { id: s.id, at: s.at, reason: s.reason, by: s.by, firmware: s.firmware, ssid: s.ssid },
          ),
      rollouts: () => this.#ops().rollouts(),
      ...this.#fieldOps(by),
      ...(this.ops?.reportFacts && this.ops.publishReport
        ? {
            reportFacts: (days: number) => this.ops?.reportFacts?.(days) as Record<string, unknown>,
            publishReport: (id: string, text: string) =>
              this.ops?.publishReport?.(id, text, by) as Record<string, unknown>,
          }
        : {}),
      repo: async (fresh) => {
        const ops = this.#ops();
        return (fresh ? await ops.engineeringPoll() : ops.engineering()) as Record<string, unknown>;
      },
      infra: async (fresh) => {
        const ops = this.#ops();
        return ((fresh ? await ops.infraCheck() : ops.infraStatus()) ?? {
          note: "Not checked yet: use infra with check: true.",
        }) as Record<string, unknown>;
      },
      startRollout: (params) => {
        const ops = this.#ops();
        const id = ops.startRollout({
          kind: params.kind,
          version: params.version,
          ...(params.boxes ? { deviceIds: params.boxes.map((b) => this.#device(b).id) } : {}),
          ...(params.batchSize === undefined ? {} : { batchSize: params.batchSize }),
          ...(params.watchMinutes === undefined ? {} : { watchMinutes: params.watchMinutes }),
          by,
        });
        return ops.rollouts().find((r) => r.id === id) ?? { id };
      },
      controlRollout: (id, action) => {
        const ops = this.#ops();
        ops.controlRollout(id, action);
        return ops.rollouts().find((r) => r.id === id) ?? { id };
      },
    };
  }
}
