/**
 * The health scanner (ADR 0022, phase 3): runs the health rules (`field-health.ts`) every few minutes, and
 * soon after a box drops, comes back, restarts or reports an error. A new finding opens an incident (handed
 * to the field technician bot, a firmware suspicion to the engineer); a finding that is gone resolves its
 * incident. Boxes and sites in maintenance are left out. Once a day it also backs up every online box's
 * status and Wi-Fi networks, so a bot can see what changed or put it back.
 */
import {
  type BotRole,
  type BoxSnapshot,
  DEFAULT_FIELD_SETTINGS,
  type DeviceEvent,
  type DeviceRequestMessage,
  type FieldSettings,
  HEALTH_RULES,
  type Incident,
} from "@cockpit/protocol";
import type { EspDeviceRow, ServiceDatabase } from "./db.ts";
import type { FieldManager } from "./field.ts";
import { BY_SERVICE } from "./field.ts";
import { boxFindings, type Finding, findingKey, fleetFindings, type HealthBox } from "./field-health.ts";
import { RequestError } from "./runs.ts";

const DAY = 24 * 60 * 60_000;
/** Events after which the rules run again soon instead of at the next check. */
const PROMPT_EVENTS = /^(offline|online|firmware)$|error|alarm|fault|panic|fail/i;
const SOON_MS = 5_000;
const RULES: ReadonlySet<string> = new Set(HEALTH_RULES);

export interface ScanDeps {
  db: ServiceDatabase;
  field: FieldManager;
  devices: {
    list(): EspDeviceRow[];
    get(deviceId: string): EspDeviceRow | undefined;
    refresh(deviceId: string): Promise<{ esp: Record<string, unknown>; stm?: Record<string, unknown> }>;
    request(deviceId: string, message: DeviceRequestMessage): Promise<Record<string, unknown>>;
  };
  bots: { list(): readonly { id: string; role: BotRole; enabled: boolean; paused: boolean }[] };
  changed(): void;
  now?: () => number;
  soonMs?: number;
}

export class FieldScanner {
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #soon: ReturnType<typeof setTimeout> | undefined;
  #lastScanAt: string | undefined;
  #backingUp = false;
  /** What of the infrastructure is down now (phase 4), added to an outage's evidence. */
  cause?: () => string | undefined;

  constructor(private readonly deps: ScanDeps) {
    this.#now = deps.now ?? Date.now;
  }

  get lastScanAt(): string | undefined {
    return this.#lastScanAt;
  }

  settings(): FieldSettings {
    return { ...DEFAULT_FIELD_SETTINGS, ...this.deps.db.getFieldSettings() };
  }

  setSettings(change: Partial<FieldSettings>): void {
    const before = this.settings();
    const next = { ...before, ...change };
    if (next.criticalOfflineMinutes <= next.offlineMinutes)
      throw new RequestError("Critical offline must be longer than offline.");
    this.deps.db.saveFieldSettings(next);
    this.#arm();
    this.deps.changed();
    // Turned on: the first check runs now, not after a whole interval.
    if (next.enabled && !before.enabled) this.scan();
  }

  start(): void {
    this.#arm();
  }

  stop(): void {
    clearInterval(this.#timer);
    clearTimeout(this.#soon);
    this.#timer = undefined;
  }

  #arm(): void {
    clearInterval(this.#timer);
    const settings = this.settings();
    this.#timer = settings.enabled
      ? setInterval(() => this.scan(), settings.scanMinutes * 60_000)
      : undefined;
    this.#timer?.unref?.();
  }

  /** A board event: the rules run again shortly after one that can change what they find. */
  event(_deviceId: string, event: DeviceEvent): void {
    if (!PROMPT_EVENTS.test(event.name)) return;
    clearTimeout(this.#soon);
    this.#soon = setTimeout(() => this.scan(), this.deps.soonMs ?? SOON_MS);
    this.#soon.unref?.();
  }

  /** The boxes as the rules see them; those in maintenance (their own or their site's) left out. */
  #boxes(deviceIds?: readonly string[], since?: number): HealthBox[] {
    const profiles = new Map(this.deps.db.listBoxProfiles().map((p) => [p.deviceId, p]));
    const from = new Date(since ?? this.#now() - 14 * DAY).toISOString();
    return this.deps.devices
      .list()
      .filter((d) =>
        deviceIds ? deviceIds.includes(d.id) : !this.deps.field.maintenanceOf({ deviceId: d.id }),
      )
      .map((d) => {
        const siteId = profiles.get(d.id)?.siteId;
        const backup = this.deps.db.listBoxSnapshots(d.id, 1)[0];
        return {
          id: d.id,
          label: d.label,
          online: d.online,
          ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}),
          ...(d.info ? { info: d.info } : {}),
          ...(siteId ? { siteId } : {}),
          history: this.deps.db.listDeviceEvents(d.id, 2_000, from),
          ...(backup?.ssid ? { backupSsid: backup.ssid } : {}),
        };
      });
  }

  /** The enabled bot whose job a finding is: the technician (or the engineer), else the lead. */
  botFor(owner: Finding["owner"]): string | undefined {
    const bots = this.deps.bots.list().filter((b) => b.enabled && !b.paused);
    const role: BotRole = owner === "engineer" ? "engineer" : "technician";
    return (bots.find((b) => b.role === role) ?? bots.find((b) => b.role === "lead"))?.id;
  }

  /** Runs the rules now: opens incidents for new findings and resolves those whose finding is gone. */
  scan(): Finding[] {
    const settings = this.settings();
    if (!settings.enabled) return [];
    const now = this.#now();
    const findings = fleetFindings(this.#boxes(), settings, now).filter(
      (f) => !(f.siteId && !f.deviceId && this.deps.field.maintenanceOf({ siteId: f.siteId })),
    );
    const open = this.deps.field.openIncidents().filter((i) => RULES.has(i.rule));
    const byKey = new Map(open.map((i) => [findingKey(i), i]));
    const seen = new Set<string>();
    for (const finding of findings) {
      const key = findingKey(finding);
      seen.add(key);
      const existing = byKey.get(key);
      const rank = { info: 0, warning: 1, critical: 2 } as const;
      if (existing && rank[finding.severity] <= rank[existing.severity]) continue;
      const { incident, created } = this.deps.field.open({
        title: finding.title,
        severity: finding.severity,
        rule: finding.rule,
        ...(finding.deviceId ? { deviceId: finding.deviceId } : {}),
        ...(finding.siteId ? { siteId: finding.siteId } : {}),
        evidence:
          finding.rule === "site_outage" || finding.rule === "fleet_outage"
            ? [finding.evidence, this.cause?.()].filter(Boolean).join("\n")
            : finding.evidence,
        by: BY_SERVICE,
      });
      if (created && settings.autoAssign && finding.severity !== "info") {
        const botId = this.botFor(finding.owner);
        if (botId) this.deps.field.update(incident.id, { botId, by: BY_SERVICE });
      }
    }
    for (const incident of open) {
      if (seen.has(findingKey(incident)) || incident.status === "escalated") continue;
      // A box that went into maintenance keeps its incident: it was not seen to clear.
      if (incident.deviceId && this.deps.field.maintenanceOf({ deviceId: incident.deviceId })) continue;
      this.deps.field.update(incident.id, {
        status: "resolved",
        note: "The health check no longer sees it.",
        by: BY_SERVICE,
      });
    }
    this.#lastScanAt = new Date(now).toISOString();
    if (settings.dailyBackup) void this.#dailyBackups();
    this.deps.changed();
    return findings;
  }

  /** What is wrong with these boxes judged only on what they said since `since` (a rollout's watch). */
  health(deviceId: string, since: number): Finding[] {
    const box = this.#boxes([deviceId], since)[0];
    return box ? boxFindings(box, this.settings(), this.#now()) : [];
  }

  // Backups.

  async snapshot(deviceId: string, reason: string, by: string): Promise<BoxSnapshot> {
    const device = this.deps.devices.get(deviceId);
    if (!device) throw new RequestError("This box was removed from cockpit.");
    if (!device.online) throw new RequestError(`${device.label} is offline: a backup needs it to answer.`);
    const { esp, stm } = await this.deps.devices.refresh(deviceId);
    let wifi: unknown;
    try {
      wifi = await this.deps.devices.request(deviceId, { type: "wifi", op: "list" });
    } catch {
      // A firmware without the Wi-Fi list: the backup has the status only.
    }
    const info = this.deps.devices.get(deviceId)?.info;
    const snapshot: BoxSnapshot = {
      id: crypto.randomUUID().slice(0, 8),
      deviceId,
      at: new Date(this.#now()).toISOString(),
      reason,
      by,
      ...(info?.firmware ? { firmware: info.firmware } : {}),
      ...(info?.ssid ? { ssid: info.ssid } : {}),
      ...(info?.board ? { board: info.board } : {}),
      esp,
      ...(stm ? { stm } : {}),
      ...(wifi === undefined ? {} : { wifi }),
    };
    this.deps.db.addBoxSnapshot(snapshot);
    this.deps.changed();
    return snapshot;
  }

  snapshots(deviceId: string, limit = 30): BoxSnapshot[] {
    return this.deps.db.listBoxSnapshots(deviceId, limit);
  }

  /** One backup a day of every online box, one box at a time. */
  async #dailyBackups(): Promise<void> {
    if (this.#backingUp) return;
    this.#backingUp = true;
    try {
      for (const device of this.deps.devices.list()) {
        if (!device.online || this.deps.field.maintenanceOf({ deviceId: device.id })) continue;
        const last = this.deps.db.listBoxSnapshots(device.id, 1)[0];
        if (last && this.#now() - Date.parse(last.at) < DAY) continue;
        await this.snapshot(device.id, "daily", BY_SERVICE).catch(() => undefined);
      }
    } finally {
      this.#backingUp = false;
    }
  }
}

export type { Incident };
