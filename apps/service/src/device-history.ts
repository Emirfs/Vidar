/**
 * A box's history for the Boxes board (`device_history`): its strip of cells since a start (the board asks for
 * 14 days in 2-hour cells) and its temperature or signal over the last hours, both from what the field already
 * stores in `device_events`: its `online` and `offline` events and a telemetry sample from a heartbeat every
 * 15 minutes. Pure, so the cells are tested without a database.
 */
import {
  type DeviceEventRecord,
  type DeviceHistory,
  HISTORY_CELLS_MAX,
  type HistoryCell,
} from "@vidar/protocol";

/** How far back the reading reaches: 40 samples, one every 15 minutes. */
export const READING_MS = 10 * 60 * 60_000;
/** Online this much less than its cell still counts as the whole cell (the watchdog's silence is an estimate). */
const SLACK_MS = 60_000;
const TEMPERATURE = /temp/i;

export interface HistoryWindow {
  from: number;
  cellMs: number;
  now: number;
  /** When the box was added: cells before it are `none`. */
  createdAt: number;
  /** Whether it is online now: its state through a period without a connection event. */
  onlineNow: boolean;
}

/** A fault seen in a record: a sample (heartbeat) naming active faults, or a `fault` event that is not a clear. */
function faulty(record: DeviceEventRecord): boolean {
  if (record.kind === "sample") return Array.isArray(record.data.faults) && record.data.faults.length > 0;
  return record.name === "fault" && record.data["fault.active"] !== false;
}

/**
 * The box's cells from `from` to now, oldest first, and how often it went offline, from its records (oldest
 * first). Like the reports' uptime, an `offline` event counts from when the box went silent (`silentMs`
 * before it), and the state at `from` is the opposite of the first change after it, else the state now.
 */
export function historyCells(
  records: readonly DeviceEventRecord[],
  window: HistoryWindow,
): { cells: HistoryCell[]; drops: number } {
  const { from, cellMs, now, createdAt } = window;
  const count = Math.min(HISTORY_CELLS_MAX, Math.max(0, Math.ceil((now - from) / cellMs)));
  const changes = records
    .filter((r) => r.kind === "event" && (r.name === "online" || r.name === "offline"))
    .map((r) => {
      const at = Date.parse(r.at);
      const silent = typeof r.data.silentMs === "number" ? r.data.silentMs : 0;
      return { online: r.name === "online", at: r.name === "offline" ? at - silent : at };
    })
    .filter((c) => !Number.isNaN(c.at) && c.at < now)
    .sort((a, b) => a.at - b.at);
  const up = new Array<number>(count).fill(0);
  const drops = new Array<number>(count).fill(0);
  const faults = new Array<boolean>(count).fill(false);
  const cellOf = (at: number) => Math.floor((at - from) / cellMs);
  /** Adds the online stretch `start`…`end` to the cells it covers. */
  const addUp = (start: number, end: number) => {
    for (let cell = Math.max(0, cellOf(start)); cell < count; cell++) {
      const a = from + cell * cellMs;
      if (a >= end) break;
      up[cell] = (up[cell] ?? 0) + Math.min(end, a + cellMs) - Math.max(start, a);
    }
  };
  const inside = changes.filter((c) => c.at > from);
  let online = inside[0] ? !inside[0].online : window.onlineNow;
  let since = from;
  for (const change of inside) {
    if (online && !change.online) addUp(since, change.at);
    if (online !== change.online) since = change.at;
    if (!change.online && online) {
      const cell = cellOf(change.at);
      if (cell >= 0 && cell < count) drops[cell] = (drops[cell] ?? 0) + 1;
    }
    online = change.online;
  }
  if (online) addUp(since, now);
  for (const record of records) {
    if (!faulty(record)) continue;
    const cell = cellOf(Date.parse(record.at));
    if (cell >= 0 && cell < count) faults[cell] = true;
  }
  const cells = up.map((online, cell): HistoryCell => {
    const start = Math.max(from + cell * cellMs, createdAt);
    const span = Math.min(from + (cell + 1) * cellMs, now) - start;
    if (span <= 0) return "none";
    if (online <= 0) return "off";
    if (faults[cell]) return "fault";
    return (drops[cell] ?? 0) > 0 || online < span - SLACK_MS ? "flap" : "on";
  });
  return { cells, drops: drops.reduce((a, b) => a + b, 0) };
}

/**
 * Its temperature (a sample field named like `temp`), else its signal, over the `READING_MS` before its
 * newest sample: up to now while it sends heartbeats, up to when it went silent once it stopped.
 */
export function latestReading(records: readonly DeviceEventRecord[]): DeviceHistory["reading"] {
  const samples = records.filter((r) => r.kind === "sample");
  const newest = samples.at(-1);
  if (!newest) return undefined;
  const end = Date.parse(newest.at);
  const recent = samples.filter((r) => Date.parse(r.at) >= end - READING_MS);
  const name =
    recent
      .flatMap((r) => Object.keys(r.data))
      .find((key) => TEMPERATURE.test(key) && recent.some((r) => typeof r.data[key] === "number")) ?? "rssi";
  const points = recent.flatMap((r) => {
    const value = r.data[name];
    return typeof value === "number" && Number.isFinite(value) ? [{ at: r.at, value }] : [];
  });
  return points.length >= 2 ? { name, points } : undefined;
}
