/**
 * The Boxes board's rules, pure so they are tested without a window: a box's mood and column, where its
 * history strip starts, its reading as a line (stored samples and this window's heartbeats) and the note at
 * the end of its strip.
 */
import type { DeviceEvent, DeviceHistory, DeviceSummary } from "@vidar/protocol";
import { locale, t } from "./i18n.tsx";

/** online and idle · its bot or a firmware update works · a fault is active · offline. */
export type BoxMood = "on" | "work" | "fault" | "off";

/** The board's columns by state: what is in trouble first. */
export type BoxColumn = "fault" | "online" | "offline";

/** The strip's days and its cells: 14 days of 2 hours. */
export const STRIP_DAYS = 14;
export const CELL_MINUTES = 120;
/** How far back a card's line reaches, like the service's reading. */
export const READING_MS = 10 * 60 * 60_000;

/**
 * A box's mood: offline whatever else is true (a box silent for a week is asleep, not in trouble), then a
 * fault (its own, or its STM32 not answering), then work, else awake.
 */
export function boxMood(device: Pick<DeviceSummary, "online" | "info" | "job" | "agent">): BoxMood {
  if (!device.online) return "off";
  if ((device.info?.faults?.length ?? 0) > 0 || device.info?.status?.stmError) return "fault";
  if (
    device.job?.state === "running" ||
    (device.agent.enabled && (device.agent.state === "thinking" || device.agent.state === "acting"))
  )
    return "work";
  return "on";
}

export function columnOf(device: Pick<DeviceSummary, "online" | "info" | "job" | "agent">): BoxColumn {
  const mood = boxMood(device);
  return mood === "fault" ? "fault" : mood === "off" ? "offline" : "online";
}

/** Where the strip starts: local midnight `STRIP_DAYS - 1` days before `now`, so its last day is today. */
export function stripStart(now: number): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (STRIP_DAYS - 1));
  return start;
}

/**
 * The card's line: the stored samples of its last hours, then the heartbeats this window heard since, by
 * time, `READING_MS` back from the newest. Without stored samples it is the window's own heartbeats' signal
 * (or temperature).
 */
export function readingLine(
  reading: DeviceHistory["reading"],
  live: readonly DeviceEvent[],
): { name: string; points: { at: number; value: number }[] } | undefined {
  const name =
    reading?.name ??
    live.flatMap((e) => Object.keys(e.data)).find((key) => /temp/i.test(key) && key !== "rssi") ??
    "rssi";
  const stored = (reading?.points ?? []).map((p) => ({ at: Date.parse(p.at), value: p.value }));
  const last = stored.at(-1)?.at ?? 0;
  const heard = live.flatMap((e) => {
    const value = e.data[name];
    const at = Date.parse(e.at);
    return typeof value === "number" && Number.isFinite(value) && at > last ? [{ at, value }] : [];
  });
  const all = [...stored, ...heard];
  const end = all.at(-1)?.at ?? 0;
  const points = all.filter((p) => p.at >= end - READING_MS);
  return points.length >= 2 ? { name, points } : undefined;
}

/** What the line shows, in a word: the signal, a temperature, or the field's own name. */
export function readingLabel(name: string): string {
  if (name === "rssi") return t("Signal");
  return /temp/i.test(name) ? t("Temperature") : name;
}

export function readingValue(name: string, value: number): string {
  if (name === "rssi") return `${Math.round(value)} dBm`;
  const shown = value.toLocaleString(locale(), { maximumFractionDigits: 1 });
  return /temp/i.test(name) ? `${shown} °C` : shown;
}

/**
 * The note at the end of a box's strip: silent since when for an offline box, its faults now, how often it
 * dropped in the strip's days, else that it never did.
 */
export function historyNote(
  device: Pick<DeviceSummary, "online" | "lastSeen" | "info">,
  history: Pick<DeviceHistory, "drops"> | undefined,
): { text: string; tone: "good" | "bad" | "plain" } {
  if (!device.online)
    return {
      text: device.lastSeen
        ? t("silent since {date}", {
            date: new Date(device.lastSeen).toLocaleDateString(locale(), { day: "numeric", month: "short" }),
          })
        : t("never seen"),
      tone: "plain",
    };
  const faults = device.info?.faults?.length ?? 0;
  if (faults > 0) return { text: t("{count} faults", { count: faults }), tone: "bad" };
  const drops = history?.drops ?? 0;
  if (drops > 0) return { text: t("dropped {count}×", { count: drops }), tone: "plain" };
  return { text: t("never dropped"), tone: "good" };
}
