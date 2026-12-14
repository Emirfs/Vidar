/**
 * The Today page: what happened on one local day (prompts and answers of runs and chats, agents' messages,
 * commits in the folders worked in, boxes, Jira, the owner's pull requests, reports) as a timeline, and the
 * day's summary on top. The lead bot writes the summary (as it writes reports); without a lead, or when it
 * does not answer in time, the service stores a counted list instead.
 */
import { z } from "zod";
import { ClockTime } from "./reach.ts";
import { request } from "./request.ts";

/** A local day of the service computer, `YYYY-MM-DD`. */
export const DayKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Write the day as YYYY-MM-DD.");

/**
 * prompt: the owner's words to a run or chat · answer: the agent's answer · message: one agent wrote to
 * another · commit: a commit in a folder worked in that day · box: a box's event (heartbeats left out) ·
 * incident: opened or resolved · journal: a device home's journal of that day · jira: an issue that
 * changed, a comment or move posted · github: the owner's pull request · report: a report made.
 */
export const DayItemKind = z.enum([
  "prompt",
  "answer",
  "message",
  "commit",
  "box",
  "incident",
  "journal",
  "jira",
  "github",
  "report",
]);
export type DayItemKind = z.infer<typeof DayItemKind>;

export const DayItem = z.object({
  at: z.iso.datetime(),
  kind: DayItemKind,
  /**
   * What happened, for the window to put in words: incident opened|resolved, jira changed|comment|move,
   * github opened|updated|merged|closed, report morning|weekly.
   */
  action: z.string().optional(),
  /** One line. */
  title: z.string(),
  /** The whole text when the line is cut, or what goes with it (a hash and author, a status). */
  detail: z.string().optional(),
  /** The folder it happened in (runs, chats, commits). */
  folder: z.string().optional(),
  /** The box's label (box events, incidents, journals). */
  box: z.string().optional(),
  /** Who: the conversation's title, an author, a bot. */
  who: z.string().optional(),
  url: z.string().optional(),
  /** The conversation it came from, to open it. */
  chatId: z.string().optional(),
  runId: z.string().optional(),
});
export type DayItem = z.infer<typeof DayItem>;

export const DaySummary = z.object({
  day: DayKey,
  /** Markdown. */
  text: z.string(),
  madeAt: z.iso.datetime(),
  /** The bot that wrote it (`@lead`), or `vidar` for the counted list. */
  by: z.string(),
});
export type DaySummary = z.infer<typeof DaySummary>;

export const TodaySettings = z.object({
  /** Today's summary is made by itself once a day at `autoTime`. */
  autoOn: z.boolean(),
  autoTime: ClockTime,
  /** The morning report (Reach) carries the previous day's summary. */
  morningInclude: z.boolean(),
});
export type TodaySettings = z.infer<typeof TodaySettings>;

export const DEFAULT_TODAY_SETTINGS: TodaySettings = {
  autoOn: true,
  autoTime: "18:00",
  morningInclude: false,
};

export const TodayView = z.object({
  day: DayKey,
  summary: DaySummary.optional(),
  /** Oldest first. */
  items: z.array(DayItem),
  /** The day's summary is being written. */
  making: z.boolean(),
  /** Why the last attempt wrote nothing (e.g. nothing happened that day). */
  error: z.string().optional(),
  autoOn: z.boolean(),
  autoTime: ClockTime,
  morningInclude: z.boolean(),
  /** Days that have a summary, newest first. */
  days: z.array(DayKey),
});
export type TodayView = z.infer<typeof TodayView>;

/** Asks for a day's page; answered with `today` to this window. */
export const TodayGet = request("today_get", { day: DayKey });
/** Makes (or makes again) a day's summary; every owner window gets `today` while it is made and after. */
export const TodayMake = request("today_make", { day: DayKey });
export const TodaySettingsSet = request("today_settings_set", { settings: TodaySettings.partial() });

/** A day's page, to the window that asked or to every owner window while its summary is made. */
export const TodayMessage = z.object({ type: z.literal("today"), view: TodayView });
