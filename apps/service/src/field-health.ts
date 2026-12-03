/**
 * The field's health rules (ADR 0022, phase 3), as pure functions: from each box's state and history, what
 * is wrong right now. A finding holds while its condition does; the scanner (`field-scan.ts`) opens an
 * incident for a new one and resolves it once the finding is gone. Nothing here calls a model: the rules are
 * cheap, and a bot is woken only for what they find.
 *
 * Each box is judged against its own normal where that matters (its usual signal, its usual restarts), and
 * against the fleet where that matters (its firmware, many boxes dropping at once).
 */
import { FAULTS } from "@vidar/devices/catalog";
import type {
  DeviceEventRecord,
  DeviceInfo,
  FieldSettings,
  HealthRule,
  IncidentSeverity,
} from "@vidar/protocol";

/** One box as the rules see it. */
export interface HealthBox {
  id: string;
  label: string;
  online: boolean;
  lastSeenAt?: string;
  info?: DeviceInfo;
  siteId?: string;
  /** Its records of the last 14 days, newest first. */
  history: readonly DeviceEventRecord[];
  /** The Wi-Fi network of its last backup. */
  backupSsid?: string;
}

/** Something wrong now: the rule, where, how bad, and what shows it. */
export interface Finding {
  rule: HealthRule;
  severity: IncidentSeverity;
  title: string;
  deviceId?: string;
  siteId?: string;
  evidence: string;
  /** Which bot's job it is. */
  owner: "technician" | "engineer";
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Errors, crash restarts and failed updates count while they are this recent. */
const RECENT_MS = 30 * MINUTE;
/** An update that is not confirmed this long after it is a finding. */
const PENDING_VERIFY_MS = 30 * MINUTE;
const ERROR_NAME = /error|alarm|fault|panic|fail/i;
/** The box's own fault codes and STM restores have their rule (box_fault) or are told as they happen. */
const OWN_REPORTS = new Set(["fault", "stm_recovery", "stm_restarted"]);
const CRASH_REASON = /panic|wdt|watchdog|brown|exception|lockup/i;
/**
 * ESP-IDF reset reasons (`esp_reset_reason_t`), as the boards report `idf_reset`: 4 panic, 5 interrupt
 * watchdog, 6 task watchdog, 7 other watchdog and 9 brownout are crashes; 1 power on, 3 software, 8 deep sleep
 * are not.
 */
const IDF_RESET: Record<number, string> = {
  0: "unknown",
  1: "power on",
  2: "external pin",
  3: "software",
  4: "panic",
  5: "interrupt watchdog",
  6: "task watchdog",
  7: "watchdog",
  8: "deep sleep",
  9: "brownout",
  10: "SDIO",
};
const IDF_CRASHES = new Set([4, 5, 6, 7, 9]);

/** A reset reason that means the box crashed: an IDF code (numbers), or a reason's name (text). */
function isCrash(reason: unknown, romCode = false): boolean {
  if (typeof reason === "string") return CRASH_REASON.test(reason);
  // ROM reset codes mean other things than IDF ones; only their names are read.
  return !romCode && typeof reason === "number" && IDF_CRASHES.has(reason);
}

function resetName(reason: unknown): string {
  if (typeof reason === "number") return IDF_RESET[reason] ?? `reset code ${reason}`;
  return typeof reason === "string" && reason ? reason : "unknown";
}
/** The signal of the last day must fall this far below its usual (dBm) to be a forecast. */
const SIGNAL_DROP_DB = 8;
/** Samples needed on each side of a signal comparison. */
const MIN_SAMPLES = 8;

const ms = (iso: string | undefined) => (iso ? Date.parse(iso) : Number.NaN);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const mean = (values: readonly number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
const minutes = (value: number) =>
  value < 90 * MINUTE ? `${Math.round(value / MINUTE)} min` : `${(value / HOUR).toFixed(1)} h`;

/** When a box went silent: its last `offline` event with no `online` after it, else when it was last seen. */
export function offlineSince(box: HealthBox): number | undefined {
  if (box.online) return undefined;
  for (const record of box.history) {
    if (record.kind !== "event") continue;
    if (record.name === "online") break;
    if (record.name === "offline") return ms(record.at) - (num(record.data.silentMs) ?? 0);
  }
  const seen = ms(box.lastSeenAt);
  return Number.isNaN(seen) ? undefined : seen;
}

/** Restarts: `online` events that are a boot (not the return of a box that only went quiet). */
function boots(box: HealthBox, since: number): DeviceEventRecord[] {
  return box.history.filter(
    (r) => r.kind === "event" && r.name === "online" && r.data.returned !== true && ms(r.at) >= since,
  );
}

function rssiSamples(box: HealthBox, from: number, to: number): number[] {
  return box.history.flatMap((r) => {
    const at = ms(r.at);
    const rssi = num(r.data.rssi);
    return r.kind === "sample" && at >= from && at < to && rssi !== undefined ? [rssi] : [];
  });
}

/** The box's usual signal: the mean of its samples older than a day (undefined with too few). */
export function usualSignal(box: HealthBox, now: number): number | undefined {
  const older = rssiSamples(box, now - 14 * DAY, now - DAY);
  return older.length >= MIN_SAMPLES ? mean(older) : undefined;
}

/** What is wrong with one box on its own. */
export function boxFindings(box: HealthBox, settings: FieldSettings, now: number): Finding[] {
  const out: Finding[] = [];
  const at = (
    rule: HealthRule,
    severity: IncidentSeverity,
    title: string,
    evidence: string,
    owner: Finding["owner"] = "technician",
  ) =>
    out.push({
      rule,
      severity,
      title: `${box.label}: ${title}`,
      deviceId: box.id,
      ...(box.siteId ? { siteId: box.siteId } : {}),
      evidence,
      owner,
    });
  const recent = now - RECENT_MS;

  const silentSince = offlineSince(box);
  if (silentSince !== undefined) {
    const silent = now - silentSince;
    if (silent >= settings.offlineMinutes * MINUTE)
      at(
        "offline",
        silent >= settings.criticalOfflineMinutes * MINUTE ? "critical" : "warning",
        "offline",
        `Silent for ${minutes(silent)} (since ${new Date(silentSince).toISOString()}).`,
      );
  }

  const drops = box.history.filter(
    (r) => r.kind === "event" && r.name === "offline" && ms(r.at) >= now - HOUR,
  );
  if (drops.length >= settings.flapCount)
    at("flapping", "warning", "keeps dropping off", `${drops.length} drops in the last hour.`);

  const errors = box.history.filter(
    (r) =>
      r.kind === "event" &&
      ms(r.at) >= recent &&
      r.name !== "firmware" &&
      !OWN_REPORTS.has(r.name) &&
      ERROR_NAME.test(r.name),
  );
  if (errors.length > 0)
    at(
      "error_event",
      errors.some((r) => /panic|fault/i.test(r.name)) ? "critical" : "warning",
      `reported ${errors[0]?.name}`,
      errors
        .slice(0, 5)
        .map((r) => `${r.at} ${r.name} ${JSON.stringify(r.data)}`)
        .join("\n"),
    );

  const hourBoots = boots(box, now - HOUR);
  const crashes = boots(box, recent).filter(
    (r) => isCrash(r.data.idf_reset) || isCrash(r.data.rom_reset, true),
  );
  if (hourBoots.length >= 3)
    at(
      "reboot_loop",
      "critical",
      "keeps restarting",
      `${hourBoots.length} restarts in the last hour; reasons: ${[...new Set(hourBoots.map((r) => resetName(r.data.idf_reset ?? r.data.rom_reset)))].join(", ")}.`,
    );
  else if (crashes.length > 0)
    at(
      "crash_reset",
      "warning",
      "restarted after a crash",
      crashes.map((r) => `${r.at}: ${resetName(r.data.idf_reset ?? r.data.rom_reset)}`).join("\n"),
    );

  const updates = box.history.filter(
    (r) => r.kind === "event" && r.name === "firmware" && ms(r.at) >= now - DAY,
  );
  const lastUpdate = updates[0];
  if (lastUpdate && lastUpdate.data.ok === false)
    at(
      "firmware_failed",
      lastUpdate.data.manualSwdRequired ? "critical" : "warning",
      `firmware update failed (${String(lastUpdate.data.kind ?? "")} ${String(lastUpdate.data.version ?? "")})`.replace(
        " ( )",
        "",
      ),
      `At ${lastUpdate.at}, stage ${String(lastUpdate.data.stage ?? "?")}: ${String(lastUpdate.data.error ?? "no reason given")}${lastUpdate.data.restored ? `; the last good image went back (${String(lastUpdate.data.restored)})` : ""}${lastUpdate.data.manualSwdRequired ? "; it needs a cable (SWD) on site" : ""}.`,
    );
  if (box.info?.rolledBack)
    at(
      "rolled_back",
      "warning",
      "its new firmware was rolled back",
      `Running ${box.info.firmware ?? "?"} after rolling back from ${box.info.rolledBack}.`,
    );
  if (box.info?.pendingVerify && (num(box.info.uptimeMs) ?? 0) >= PENDING_VERIFY_MS)
    at(
      "pending_verify",
      "warning",
      "new firmware not confirmed",
      `${box.info.firmware ?? "Its firmware"} has run ${minutes(num(box.info.uptimeMs) ?? 0)} without being marked good.`,
    );
  if (box.online && box.info?.status?.stmError)
    at("stm_error", "warning", "its STM does not answer", `STM STATUS: ${box.info.status.stmError}.`);

  // The box's own STM and board faults (ESP 0.7.0+). ESP crashes, rollbacks and weak Wi-Fi have their own rules.
  const own = (box.info?.faults ?? []).filter((f) => FAULTS[f.code]?.stm !== false);
  if (box.online && own.length > 0) {
    const critical = own.some((f) => (FAULTS[f.code]?.severity ?? "warning") === "critical");
    const first = own[0];
    at(
      "box_fault",
      critical ? "critical" : "warning",
      own.length === 1 && first
        ? `${first.code} ${FAULTS[first.code]?.title ?? first.name}`
        : `${own.length} faults: ${own.map((f) => f.code).join(", ")}`,
      own
        .map((f) => {
          const info = FAULTS[f.code];
          return `${f.code} ${info?.title ?? f.name}${f.detail ? ` (${f.detail})` : ""}${f.since ? `, since ${f.since}` : ""}.${info ? ` ${info.hint}` : ""}`;
        })
        .join("\n"),
    );
  }

  const rssi = num(box.info?.rssi);
  if (box.online && rssi !== undefined && rssi < settings.weakSignalDbm) {
    const usual = usualSignal(box, now);
    // Weak for the fleet but normal for this box (a box far from its access point): not a problem.
    if (usual === undefined || usual >= settings.weakSignalDbm + 3)
      at(
        "weak_signal",
        rssi < settings.weakSignalDbm - 10 ? "warning" : "info",
        "weak Wi-Fi signal",
        `${rssi} dBm (limit ${settings.weakSignalDbm})${usual === undefined ? "" : `, usually ${Math.round(usual)} dBm`}.`,
      );
  }

  if (box.backupSsid && box.info?.ssid && box.info.ssid !== box.backupSsid)
    at(
      "config_drift",
      "info",
      "on another Wi-Fi network than its backup",
      `Now on "${box.info.ssid}", its last backup was on "${box.backupSsid}".`,
    );

  if (settings.forecast) {
    const lastDay = rssiSamples(box, now - DAY, now + 1);
    const usual = usualSignal(box, now);
    if (usual !== undefined && lastDay.length >= MIN_SAMPLES && usual - mean(lastDay) >= SIGNAL_DROP_DB)
      at(
        "signal_trend",
        "warning",
        "Wi-Fi signal is getting weaker",
        `Last 24 h ${Math.round(mean(lastDay))} dBm against its usual ${Math.round(usual)} dBm: it may drop off soon.`,
      );
    const dayBoots = boots(box, now - DAY).length;
    const older = boots(box, now - 14 * DAY).length - dayBoots;
    const oldest = box.history.at(-1);
    const days = oldest ? Math.min(13, (now - DAY - ms(oldest.at)) / DAY) : 0;
    if (days >= 3 && dayBoots >= 3 && dayBoots >= 3 * Math.max(older / days, 1 / days))
      at(
        "reboot_trend",
        "warning",
        "restarts more often than usual",
        `${dayBoots} restarts in the last 24 h against ${(older / days).toFixed(1)} a day before.`,
      );
  }
  return out;
}

/**
 * Everything wrong across the fleet: each box's findings, then what they say together. Many boxes of one
 * site (or of the fleet) silent at once is one outage, not many offline boxes; boxes on one firmware failing
 * the same way point at the firmware.
 */
export function fleetFindings(boxes: readonly HealthBox[], settings: FieldSettings, now: number): Finding[] {
  const perBox = boxes.map((box) => ({ box, findings: boxFindings(box, settings, now) }));
  const out: Finding[] = [];
  const explained = new Set<string>();
  const isDown = (box: HealthBox) => {
    const since = offlineSince(box);
    return since !== undefined && now - since >= settings.offlineMinutes * MINUTE;
  };

  const sites = new Map<string, HealthBox[]>();
  for (const box of boxes) if (box.siteId) sites.set(box.siteId, [...(sites.get(box.siteId) ?? []), box]);
  for (const [siteId, members] of sites) {
    const down = members.filter(isDown);
    if (members.length < 2 || down.length < 2 || down.length * 3 < members.length * 2) continue;
    for (const box of down) explained.add(box.id);
    out.push({
      rule: "site_outage",
      severity: "critical",
      title: `${down.length} of ${members.length} boxes at one site are offline`,
      siteId,
      evidence: `Offline: ${down.map((b) => b.label).join(", ")}. More likely the site's power or network than each box.`,
      owner: "technician",
    });
  }
  const left = boxes.filter((box) => !explained.has(box.id));
  const leftDown = left.filter(isDown);
  if (left.length >= 3 && leftDown.length * 5 >= left.length * 3) {
    for (const box of leftDown) explained.add(box.id);
    out.push({
      rule: "fleet_outage",
      severity: "critical",
      title: `${leftDown.length} of ${left.length} boxes are offline at once`,
      evidence: `Offline: ${leftDown.map((b) => b.label).join(", ")}. More likely the broker, this service's network or the internet than each box.`,
      owner: "technician",
    });
  }

  for (const { box, findings } of perBox)
    for (const finding of findings)
      if (!(explained.has(box.id) && (finding.rule === "offline" || finding.rule === "flapping")))
        out.push(finding);

  // Firmware: unlike the fleet's, or failing the same way on several boxes.
  const versions = new Map<string, HealthBox[]>();
  for (const box of boxes)
    if (box.info?.firmware)
      versions.set(box.info.firmware, [...(versions.get(box.info.firmware) ?? []), box]);
  const withFirmware = boxes.filter((b) => b.info?.firmware).length;
  const [common, commonBoxes] = [...versions].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (common && commonBoxes && withFirmware >= 3 && commonBoxes.length * 2 > withFirmware)
    for (const box of boxes)
      if (box.info?.firmware && box.info.firmware !== common)
        out.push({
          rule: "firmware_drift",
          severity: "info",
          title: `${box.label}: firmware unlike the fleet's`,
          deviceId: box.id,
          ...(box.siteId ? { siteId: box.siteId } : {}),
          evidence: `Runs ${box.info.firmware}; ${commonBoxes.length} of ${withFirmware} boxes run ${common}.`,
          owner: "technician",
        });
  const failing = new Set(["error_event", "crash_reset", "reboot_loop", "firmware_failed"]);
  for (const [version, members] of versions) {
    const bad = perBox.filter(
      ({ box, findings }) => members.includes(box) && findings.some((f) => failing.has(f.rule)),
    );
    if (bad.length < 2) continue;
    out.push({
      rule: "firmware_suspect",
      severity: "warning",
      title: `Firmware ${version} fails on ${bad.length} boxes`,
      evidence: bad
        .map(
          ({ box, findings }) =>
            `${box.label}: ${findings
              .filter((f) => failing.has(f.rule))
              .map((f) => f.rule)
              .join(", ")}`,
        )
        .join("\n"),
      owner: "engineer",
    });
  }
  return out;
}

/**
 * What makes two findings (or a finding and an incident) the same problem: the rule and the place, as the
 * field's incidents are matched (a box's site comes from its card).
 */
export const findingKey = (f: { rule: string; deviceId?: string | undefined; siteId?: string | undefined }) =>
  `${f.rule}|${f.deviceId ?? ""}|${f.siteId ?? ""}`;
