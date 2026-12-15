/**
 * The field (ADR 0022, phase 2): what the field operations bots and the owner know about the sites and the
 * boxes in them. Each box's event history, sites with their customer, each box's identity card,
 * maintenance windows during which nothing is raised or touched, and incidents: problems someone (a bot,
 * a rule, the owner) is following until they are resolved.
 */
import { z } from "zod";
import { FieldOpsView } from "./field-ops.ts";
import { InfraView } from "./infra.ts";

/** A place boxes are installed: a customer's building, a plant room. Contact details stay on this computer. */
export const Site = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(120),
  customer: z.string().max(200),
  address: z.string().max(500),
  /** Who to reach there: names, phone numbers, e-mail. Kept in the local database only. */
  contact: z.string().max(1_000),
  notes: z.string().max(8_000),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Site = z.infer<typeof Site>;

export const SiteDraft = Site.omit({ id: true, createdAt: true, updatedAt: true }).extend({
  /** Omitted for a new site. */
  id: z.string().optional(),
});
export type SiteDraft = z.infer<typeof SiteDraft>;

const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** A box's identity card: where it is and what it drives. */
export const BoxProfile = z.object({
  deviceId: z.string(),
  siteId: z.string().optional(),
  /** The system it drives, e.g. "rooftop unit 2". */
  system: z.string().max(200),
  /** The day it was installed. */
  installedAt: LocalDate.optional(),
  notes: z.string().max(8_000),
  updatedAt: z.iso.datetime(),
});
export type BoxProfile = z.infer<typeof BoxProfile>;

export const FieldTarget = z.object({ kind: z.enum(["site", "device"]), id: z.string() });
export type FieldTarget = z.infer<typeof FieldTarget>;

/** A maintenance window: until `until` no incident is raised for the target and no bot acts on it. */
export const Maintenance = z.object({
  id: z.string(),
  target: FieldTarget,
  /** The site's or box's name when it started. */
  title: z.string(),
  until: z.iso.datetime(),
  reason: z.string(),
  startedAt: z.iso.datetime(),
  /** Who started it: "you", or a bot's @handle. */
  by: z.string(),
});
export type Maintenance = z.infer<typeof Maintenance>;

export const IncidentSeverity = z.enum(["info", "warning", "critical"]);
export type IncidentSeverity = z.infer<typeof IncidentSeverity>;

/**
 * open: noticed, nobody on it yet · fixing: someone works on it · waiting: waits on someone or something (a
 * visit, a part, the user) · escalated: handed to the user · resolved: over.
 */
export const IncidentStatus = z.enum(["open", "fixing", "waiting", "escalated", "resolved"]);
export type IncidentStatus = z.infer<typeof IncidentStatus>;

/** One step in an incident's log: what someone did or found. */
export const IncidentStep = z.object({
  at: z.iso.datetime(),
  /** "you", a bot's @handle, or "vidar" for what the service noticed itself. */
  by: z.string(),
  text: z.string(),
});
export type IncidentStep = z.infer<typeof IncidentStep>;

export const Incident = z.object({
  id: z.string(),
  title: z.string(),
  /** What raised it: "manual", or a health rule's name (`HEALTH_RULES`); with the target, what makes it unique. */
  rule: z.string(),
  severity: IncidentSeverity,
  status: IncidentStatus,
  siteId: z.string().optional(),
  deviceId: z.string().optional(),
  /** The bot working on it. */
  botId: z.string().optional(),
  /** What it was raised with (event data, readings). */
  evidence: z.string(),
  steps: z.array(IncidentStep),
  /** The GitHub issue (or other tracker) that follows it. */
  issueUrl: z.string().optional(),
  /** How often it was seen while open. */
  count: z.number().int().positive(),
  /** Photos taken as evidence (a box's camera), oldest first; `incident_photo` returns one. */
  photos: z
    .array(
      z.object({
        at: z.iso.datetime(),
        by: z.string(),
        deviceId: z.string(),
        /** Where the JPEG is on this computer. */
        path: z.string(),
      }),
    )
    .optional(),
  openedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().optional(),
});
export type Incident = z.infer<typeof Incident>;

/** One thing a box said: an event (not a heartbeat), or a telemetry sample taken from one every 15 minutes. */
export const DeviceEventRecord = z.object({
  deviceId: z.string(),
  at: z.iso.datetime(),
  name: z.string(),
  kind: z.enum(["event", "sample"]),
  data: z.record(z.string(), z.unknown()),
});
export type DeviceEventRecord = z.infer<typeof DeviceEventRecord>;

/**
 * One cell of a box's history strip (the Boxes board's "last 14 days"): `on` online the whole cell · `fault`
 * online with a fault active · `flap` online only part of it (it went away, or came back) · `off` silent the
 * whole cell · `none` before the box was added.
 */
export const HistoryCell = z.enum(["on", "fault", "flap", "off", "none"]);
export type HistoryCell = z.infer<typeof HistoryCell>;

/** A number a box reports, over the hours before its newest telemetry sample. */
export const DeviceReading = z.object({
  /** The heartbeat field: a temperature (a field named like `temp`) when the box sends one, else `rssi`. */
  name: z.string(),
  points: z.array(z.object({ at: z.iso.datetime(), value: z.number() })),
});
export type DeviceReading = z.infer<typeof DeviceReading>;

/** A box's history from its stored records: its strip of cells, oldest first, and its latest reading. */
export const DeviceHistory = z.object({
  deviceId: z.string(),
  cells: z.array(HistoryCell),
  /** How often it went offline in the period. */
  drops: z.number().int().nonnegative(),
  reading: DeviceReading.optional(),
});
export type DeviceHistory = z.infer<typeof DeviceHistory>;

/** The longest strip `device_history` draws. */
export const HISTORY_CELLS_MAX = 1_000;

/** How many records each box keeps; the oldest go first. */
export const DEVICE_EVENTS_KEPT = 2_000;
/** Longest maintenance window, in hours. */
export const MAINTENANCE_MAX_HOURS = 24 * 14;

/**
 * The health rules the service checks every few minutes (phase 3). Each one opens an incident while it holds
 * and resolves it when it stops holding. offline: silent past the limit · flapping: drops again and again ·
 * error_event: the firmware reported an error, alarm, fault or panic · crash_reset: restarted after a panic,
 * watchdog or brownout · reboot_loop: keeps restarting · firmware_failed: an update failed · rolled_back: the
 * new firmware was rolled back · pending_verify: new firmware not confirmed · stm_error: the STM does not
 * answer · box_fault: the box reports one of its own fault codes (F01-F08) · weak_signal: Wi-Fi weaker than the limit and than its own normal · firmware_drift: firmware unlike
 * the fleet's · config_drift: Wi-Fi network unlike its last backup · signal_trend / reboot_trend: getting
 * worse before it fails (forecast) · site_outage / fleet_outage: many boxes dropped at once ·
 * firmware_suspect: boxes on one firmware fail the same way.
 */
export const HEALTH_RULES = [
  "offline",
  "flapping",
  "error_event",
  "crash_reset",
  "reboot_loop",
  "firmware_failed",
  "rolled_back",
  "pending_verify",
  "stm_error",
  "box_fault",
  "weak_signal",
  "firmware_drift",
  "config_drift",
  "signal_trend",
  "reboot_trend",
  "site_outage",
  "fleet_outage",
  "firmware_suspect",
] as const;
export type HealthRule = (typeof HEALTH_RULES)[number];

/** The limits of the health rules and who takes what they find. */
export const FieldSettings = z.object({
  /** Run the health rules at all; off until the owner turns them on, so an upgrade never starts raising incidents and notices by itself. */
  enabled: z.boolean(),
  /** Minutes between checks. */
  scanMinutes: z.number().int().min(1).max(120),
  /** Silent this long: an incident (warning); `criticalOfflineMinutes`: critical. */
  offlineMinutes: z.number().int().min(3).max(1_440),
  criticalOfflineMinutes: z.number().int().min(5).max(10_080),
  /** Drops within an hour that count as flapping. */
  flapCount: z.number().int().min(2).max(50),
  /** Wi-Fi signal below this (dBm) is weak, unless it is the box's own normal. */
  weakSignalDbm: z.number().int().min(-100).max(-40),
  /** Look for things getting worse before they fail. */
  forecast: z.boolean(),
  /** Hand new incidents to the field technician bot (firmware suspicions to the engineer). */
  autoAssign: z.boolean(),
  /** Back up every online box's status and Wi-Fi networks once a day. */
  dailyBackup: z.boolean(),
});
export type FieldSettings = z.infer<typeof FieldSettings>;

export const DEFAULT_FIELD_SETTINGS: FieldSettings = {
  enabled: false,
  scanMinutes: 5,
  offlineMinutes: 10,
  criticalOfflineMinutes: 120,
  flapCount: 3,
  weakSignalDbm: -80,
  forecast: true,
  autoAssign: true,
  dailyBackup: true,
};

/** A box's status and saved Wi-Fi networks at one moment, to compare with or put back (passwords never come back). */
export const BoxSnapshot = z.object({
  id: z.string(),
  deviceId: z.string(),
  at: z.iso.datetime(),
  /** daily, before an update, or asked for. */
  reason: z.string(),
  by: z.string(),
  firmware: z.string().optional(),
  ssid: z.string().optional(),
  board: z.string().optional(),
  esp: z.record(z.string(), z.unknown()),
  stm: z.record(z.string(), z.unknown()).optional(),
  wifi: z.unknown().optional(),
});
export type BoxSnapshot = z.infer<typeof BoxSnapshot>;

/**
 * One box in a rollout. pending → backing_up → updating → watching → healthy; or skipped (offline, in
 * maintenance, no image), failed (the update failed or the box was unhealthy after it), rolling_back →
 * rolled_back (the previous version went back on).
 */
export const RolloutStep = z.object({
  deviceId: z.string(),
  label: z.string(),
  state: z.enum([
    "pending",
    "backing_up",
    "updating",
    "watching",
    "healthy",
    "skipped",
    "failed",
    "rolling_back",
    "rolled_back",
  ]),
  /** The image this box gets. */
  path: z.string(),
  /** The firmware it had before, and its image when one is in the releases folder (for a rollback). */
  from: z.string().optional(),
  fromPath: z.string().optional(),
  note: z.string().optional(),
  startedAt: z.iso.datetime().optional(),
  watchUntil: z.iso.datetime().optional(),
  finishedAt: z.iso.datetime().optional(),
});
export type RolloutStep = z.infer<typeof RolloutStep>;

/**
 * A staged firmware rollout: the first box (the canary) alone, then the rest `batchSize` at a time; each box
 * is watched for `watchMinutes` after its update, and an unhealthy one stops the rollout and is rolled back.
 */
export const Rollout = z.object({
  id: z.string(),
  kind: z.enum(["esp", "stm"]),
  version: z.string(),
  status: z.enum(["running", "paused", "done", "stopped", "failed"]),
  batchSize: z.number().int().min(1).max(50),
  watchMinutes: z.number().int().min(1).max(1_440),
  steps: z.array(RolloutStep),
  by: z.string(),
  startedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** Why it stopped or failed. */
  note: z.string().optional(),
});
export type Rollout = z.infer<typeof Rollout>;

/** The field as the owner's clients see it. */
export const FieldView = z.object({
  sites: z.array(Site),
  boxes: z.array(BoxProfile),
  /** Windows in force now. */
  maintenance: z.array(Maintenance),
  /** Open incidents, and those resolved in the last 7 days; newest change first. */
  incidents: z.array(Incident),
  settings: FieldSettings,
  /** When the health rules last ran. */
  lastScanAt: z.iso.datetime().optional(),
  /** Rollouts running or paused, and those finished in the last 7 days; newest first. */
  rollouts: z.array(Rollout),
  /** The infrastructure checks (phase 4): their settings and latest reading. */
  infra: InfraView,
  /** Work orders, customer notices and stock (phase 6). */
  ops: FieldOpsView,
});
export type FieldView = z.infer<typeof FieldView>;
