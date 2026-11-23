/// <reference lib="esnext.temporal" />
/**
 * Schedule timing: parses a schedule's `spec` and finds its next fire time in the service's local time.
 *
 * Accepted forms (case does not matter):
 * - `every 15 minutes`, `every minute`, `every 2 hours`, `every hour`: a fixed interval from the last fire;
 * - `daily 09:00` (also `every day at 09:00`, or just `09:00`);
 * - `weekdays 09:00`, `weekends 10:00`, `mon,wed,fri 18:30`, `mon-fri at 07:45`;
 * - a five-field cron line: minute hour day-of-month month day-of-week, with `*`, lists, ranges, steps and
 *   month and day names (`0 9 * * 1-5`, `*\/10 8-18 * * mon-fri`). As in classic cron, a line that limits
 *   both the day of the month and the day of the week fires on days that match either.
 *
 * Daylight saving: a time the clock skips (02:30 when it jumps from 02:00 to 03:00) fires when the clock
 * jumps, and a time it passes twice (01:30 when it goes back) fires only the first time.
 */

export class SpecError extends Error {}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The longest a calendar spec may take to fire again before it is called impossible (Feb 29 on a Monday). */
const SEARCH_YEARS = 30;

interface CronFields {
  minute: boolean[];
  hour: boolean[];
  /** Index 1–31. */
  day: boolean[];
  /** Index 1–12. */
  month: boolean[];
  /** Index 0–6, Sunday 0. */
  weekday: boolean[];
  /** Whether day-of-month and day-of-week were both limited: then either may match. */
  either: boolean;
}

export type ScheduleSpec =
  | { kind: "interval"; everyMs: number; description: string }
  | { kind: "workdays"; start: number; end: number; zone: string; description: string }
  | { kind: "calendar"; fields: CronFields; description: string };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface FieldRange {
  name: string;
  min: number;
  max: number;
  names?: readonly string[];
  /** Value names count from here (months from 1, days from 0). */
  nameBase?: number;
}

const FIELDS: readonly FieldRange[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTHS, nameBase: 1 },
  // 7 is Sunday too, as in most crons.
  { name: "day of week", min: 0, max: 7, names: DAYS, nameBase: 0 },
];

function value(text: string, range: FieldRange): number {
  const named = range.names?.indexOf(text.slice(0, 3));
  if (named !== undefined && named >= 0 && /^[a-z]+$/.test(text)) return named + (range.nameBase ?? 0);
  if (!/^\d+$/.test(text)) throw new SpecError(`"${text}" is not a valid ${range.name}.`);
  const number = Number(text);
  if (number < range.min || number > range.max) {
    throw new SpecError(`${range.name} ${number} is outside ${range.min}–${range.max}.`);
  }
  return number;
}

/** One cron field (`*`, `5`, `1-5`, `*\/15`, `mon-fri`, `1,15`) as a set of allowed values. */
function parseField(text: string, range: FieldRange): boolean[] {
  const allowed: boolean[] = new Array(range.max + 1).fill(false);
  for (const item of text.split(",")) {
    const [base = "", stepText, extra] = item.split("/");
    if (extra !== undefined || base === "") throw new SpecError(`"${item}" is not a valid ${range.name}.`);
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new SpecError(`"${item}" has an invalid step.`);
    let from: number;
    let to: number;
    if (base === "*") {
      from = range.min;
      to = range.max;
    } else if (base.includes("-")) {
      const [a = "", b = ""] = base.split("-");
      from = value(a, range);
      to = value(b, range);
      if (to < from) throw new SpecError(`The range "${base}" runs backwards.`);
    } else {
      from = value(base, range);
      to = stepText === undefined ? from : range.max;
    }
    for (let v = from; v <= to; v += step) allowed[v] = true;
  }
  return allowed;
}

function cron(minute: string, hour: string, day: string, month: string, weekday: string): CronFields {
  const ranges = FIELDS as [FieldRange, FieldRange, FieldRange, FieldRange, FieldRange];
  const days = parseField(weekday, ranges[4]);
  if (days[7]) days[0] = true;
  return {
    minute: parseField(minute, ranges[0]),
    hour: parseField(hour, ranges[1]),
    day: parseField(day, ranges[2]),
    month: parseField(month, ranges[3]),
    weekday: days.slice(0, 7),
    either: !day.startsWith("*") && !weekday.startsWith("*"),
  };
}

function clock(text: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  const hour = Number(match?.[1]);
  const minute = Number(match?.[2]);
  if (!match || hour > 23 || minute > 59) throw new SpecError(`"${text}" is not a time like 09:00.`);
  return { hour, minute };
}

const pad = (n: number) => String(n).padStart(2, "0");

function daysWords(weekday: boolean[]): string {
  const on = weekday.flatMap((v, i) => (v ? [i] : []));
  if (on.length === 7) return "Every day";
  if (on.join() === "1,2,3,4,5") return "Weekdays";
  if (on.join() === "0,6") return "Weekends";
  return on.map((d) => DAY_NAMES[d]).join(", ");
}

export function parseSpec(spec: string): ScheduleSpec {
  const text = spec.trim().toLowerCase().replace(/\s+/g, " ");
  if (text === "") throw new SpecError("Say when it fires, e.g. daily 09:00.");
  if (text.startsWith("workdays ")) {
    const match = /^workdays\s+(\d{1,2}:\d{2})-(\d{1,2}:\d{2})\s+(\S+)$/i.exec(spec.trim());
    if (!match?.[1] || !match[2] || !match[3])
      throw new SpecError("Use workdays 09:00-18:00 Europe/Istanbul.");
    const from = clock(match[1]),
      until = clock(match[2]);
    const start = from.hour * 60 + from.minute,
      end = until.hour * 60 + until.minute;
    if (start >= end) throw new SpecError("Working hours must end after they start on the same day.");
    if (typeof Temporal === "undefined")
      throw new SpecError("Work slots require a service runtime with Temporal support.");
    let zone: string;
    try {
      zone = new Intl.DateTimeFormat("en", { timeZone: match[3] }).resolvedOptions().timeZone;
    } catch {
      throw new SpecError("Choose a valid time zone, such as Europe/Istanbul.");
    }
    return {
      kind: "workdays",
      start,
      end,
      zone,
      description: `Weekdays ${match[1]}–${match[2]} (${zone}), every five hours`,
    };
  }

  const every = /^every (\d+ )?(minutes?|mins?|m|hours?|h)$/.exec(text);
  if (every) {
    const count = every[1] === undefined ? 1 : Number(every[1]);
    const hours = every[2]?.startsWith("h");
    const everyMs = count * (hours ? HOUR : MINUTE);
    if (count < 1 || everyMs > 31 * 24 * HOUR) {
      throw new SpecError("An interval must be between 1 minute and 31 days.");
    }
    const unit = hours ? "hour" : "minute";
    return {
      kind: "interval",
      everyMs,
      description: count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`,
    };
  }

  const fields = text.split(" ");
  if (fields.length === 5 && !text.includes(":")) {
    const [minute, hour, day, month, weekday] = fields as [string, string, string, string, string];
    return { kind: "calendar", fields: cron(minute, hour, day, month, weekday), description: `Cron ${text}` };
  }
  // `[days] [at] HH:MM`
  const words = fields.filter((w) => w !== "at");
  const last = words.at(-1) ?? "";
  const days = words.slice(0, -1).join(" ");
  const weekday = !last.includes(":")
    ? undefined
    : days === "" || days === "daily" || days === "every day"
      ? "*"
      : days === "weekdays"
        ? "1-5"
        : days === "weekends"
          ? "0,6"
          : /^[a-z0-9, -]+$/.test(days)
            ? days.replace(/[ ,]+/g, ",")
            : undefined;
  if (weekday === undefined) {
    throw new SpecError(
      `"${spec.trim()}" is not a schedule. Try "every 15 minutes", "daily 09:00", "weekdays 09:00" or a cron line.`,
    );
  }
  const time = clock(last);
  const calendar = cron(String(time.minute), String(time.hour), "*", "*", weekday);
  return {
    kind: "calendar",
    fields: calendar,
    description: `${daysWords(calendar.weekday)} at ${pad(time.hour)}:${pad(time.minute)}`,
  };
}

/** A local wall-clock time as a number: its fields read as if it were UTC, so arithmetic skips no hour. */
function wallOf(instant: number): number {
  const d = new Date(instant);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
}

/**
 * The instant a wall-clock time happens. A time the clock passes twice is its first occurrence; a time the
 * clock skips is the moment it jumps (the first instant after the gap).
 */
function instantOf(wall: number): number {
  const w = new Date(wall);
  let at = new Date(
    w.getUTCFullYear(),
    w.getUTCMonth(),
    w.getUTCDate(),
    w.getUTCHours(),
    w.getUTCMinutes(),
  ).getTime();
  if (wallOf(at) === wall) {
    // Clocks go back by at most a few hours; take the earliest instant that shows this time.
    for (let back = 3 * HOUR; back > 0; back -= 15 * MINUTE) {
      if (wallOf(at - back) === wall) return at - back;
    }
    return at;
  }
  if (wallOf(at) < wall) {
    while (wallOf(at) < wall) at += MINUTE;
  } else {
    while (wallOf(at - MINUTE) > wall) at -= MINUTE;
  }
  return at;
}

function dayMatches(fields: CronFields, d: Date): boolean {
  const day = fields.day[d.getUTCDate()] === true;
  const weekday = fields.weekday[d.getUTCDay()] === true;
  return fields.either ? day || weekday : day && weekday;
}

function nextCalendar(fields: CronFields, after: number): number | undefined {
  let wall = wallOf(after) + MINUTE;
  const limit = wall + SEARCH_YEARS * 366 * 24 * HOUR;
  while (wall < limit) {
    const d = new Date(wall);
    const [year, month, date, hour] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()];
    if (!fields.month[month + 1]) {
      wall = Date.UTC(year, month + 1, 1);
    } else if (!dayMatches(fields, d)) {
      wall = Date.UTC(year, month, date + 1);
    } else if (!fields.hour[hour]) {
      wall = Date.UTC(year, month, date, hour + 1);
    } else if (!fields.minute[d.getUTCMinutes()]) {
      wall += MINUTE;
    } else {
      const at = instantOf(wall);
      if (at > after) return at;
      wall += MINUTE;
    }
  }
  return undefined;
}

/** The first fire time strictly after `after`; undefined when a calendar spec never fires. */
export function nextFire(spec: ScheduleSpec, after: Date): Date | undefined {
  if (spec.kind === "interval") return new Date(after.getTime() + spec.everyMs);
  if (spec.kind === "workdays") {
    let day = Temporal.Instant.fromEpochMilliseconds(after.getTime())
      .toZonedDateTimeISO(spec.zone)
      .toPlainDate();
    for (let i = 0; i < 8; i++, day = day.add({ days: 1 })) {
      if (day.dayOfWeek > 5) continue;
      for (let minute = spec.start; minute < spec.end; minute += 300) {
        const time = Temporal.PlainTime.from({ hour: Math.floor(minute / 60), minute: minute % 60 });
        const at = day.toZonedDateTime({ timeZone: spec.zone, plainTime: time });
        if (!at.toPlainTime().equals(time) || !at.toPlainDate().equals(day)) continue;
        if (at.epochMilliseconds > after.getTime()) return new Date(at.epochMilliseconds);
      }
    }
    return undefined;
  }
  const at = nextCalendar(spec.fields, after.getTime());
  return at === undefined ? undefined : new Date(at);
}

/** Whether `at` falls on a weekday inside the working hours of a `workdays` spec, in its time zone. */
export function withinWorkHours(spec: Extract<ScheduleSpec, { kind: "workdays" }>, at: Date): boolean {
  const local = Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(spec.zone);
  const minute = local.hour * 60 + local.minute;
  return local.dayOfWeek <= 5 && minute >= spec.start && minute < spec.end;
}

/** Parses a spec and checks that it ever fires; throws `SpecError` with a reason the user can act on. */
export function checkSpec(spec: string, now: Date = new Date()): ScheduleSpec {
  const parsed = parseSpec(spec);
  if (nextFire(parsed, now) === undefined) throw new SpecError(`"${spec.trim()}" never fires.`);
  return parsed;
}
