import { locale, t } from "./i18n.tsx";

/** "<1 min", "4 min", "2 h 5 min", "3 d 4 h": a running duration, precise to the minute. */
export function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return t("<1 min");
  if (minutes < 60) return t("{minutes} min", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("{hours} h {minutes} min", { hours, minutes: minutes % 60 });
  return t("{days} d {hours} h", { days: Math.floor(hours / 24), hours: hours % 24 });
}

export function formatClock(time: Date | string): string {
  return new Date(time).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
}
