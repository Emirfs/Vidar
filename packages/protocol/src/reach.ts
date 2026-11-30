/**
 * Reports and reach (ADR 0022, phase 7): how the team tells the owner what happened, and how it reaches them
 * when something cannot wait. The service counts the facts itself; the lead bot, when on, writes the words.
 */
import { z } from "zod";

/** "HH:MM", 24-hour, local time of this computer. */
export const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Write the time as HH:MM.");

export const ReachSettings = z.object({
  /** Every morning at `morningAt`: the last day, what is open and who it waits on. */
  morningReport: z.boolean(),
  morningAt: ClockTime,
  /** On `weeklyDay` at `morningAt`: the last 7 days' reliability, with charts in the app. */
  weeklyReport: z.boolean(),
  /** 0 Sunday … 6 Saturday. */
  weeklyDay: z.number().int().min(0).max(6),
  /** Between `quietFrom` and `quietTo` only critical incidents reach the phone; the rest wait for the end. */
  quietHours: z.boolean(),
  quietFrom: ClockTime,
  quietTo: ClockTime,
  /**
   * A critical incident nobody took up: after `escalateMinutes` a voice note to the phone, after twice that
   * the app rings, after three times the backup person is told.
   */
  escalate: z.boolean(),
  escalateMinutes: z.number().int().min(5).max(240),
  /** The team member told last (an inbox item); none (or "" to clear it): the ladder ends with the app ringing. */
  backupUserId: z.string().optional(),
});
export type ReachSettings = z.infer<typeof ReachSettings>;

/** Everything starts off: nothing reaches the phone on its own until the owner turns it on. */
export const DEFAULT_REACH_SETTINGS: ReachSettings = {
  morningReport: false,
  morningAt: "09:00",
  weeklyReport: false,
  weeklyDay: 1,
  quietHours: false,
  quietFrom: "23:00",
  quietTo: "08:00",
  escalate: false,
  escalateMinutes: 30,
};

export const ReportKind = z.enum(["morning", "weekly"]);
export type ReportKind = z.infer<typeof ReportKind>;

/** One box over the report's period. `uptimePercent` is absent without enough history to tell. */
export const BoxReliability = z.object({
  deviceId: z.string(),
  label: z.string(),
  siteId: z.string().optional(),
  uptimePercent: z.number().min(0).max(100).optional(),
  incidents: z.number().int().nonnegative(),
  /** Restarts that were not a box coming back from a quiet spell. */
  restarts: z.number().int().nonnegative(),
});
export type BoxReliability = z.infer<typeof BoxReliability>;

export const SiteReliability = z.object({
  siteId: z.string(),
  name: z.string(),
  uptimePercent: z.number().min(0).max(100).optional(),
  incidents: z.number().int().nonnegative(),
});
export type SiteReliability = z.infer<typeof SiteReliability>;

/** The numbers a report is written from, counted by the service. */
export const ReportFacts = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  incidents: z.object({
    opened: z.number().int().nonnegative(),
    resolved: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
    critical: z.number().int().nonnegative(),
    /** Mean time from opened to resolved, of those resolved in the period. */
    meanRepairMinutes: z.number().nonnegative().optional(),
  }),
  /** Open incidents and who they wait on: a bot's handle, "you", or a technician's name. */
  waiting: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      severity: z.string(),
      status: z.string(),
      waitingOn: z.string(),
    }),
  ),
  /** Forecasts made in the period, and how many were followed by the failure they warned of. */
  forecasts: z.object({ made: z.number().int().nonnegative(), cameTrue: z.number().int().nonnegative() }),
  boxes: z.array(BoxReliability),
  sites: z.array(SiteReliability),
  /** What each bot did in the period. */
  team: z.array(
    z.object({
      botId: z.string(),
      handle: z.string(),
      resolved: z.number().int().nonnegative(),
      openCards: z.number().int().nonnegative(),
      lastWakeAt: z.iso.datetime().optional(),
    }),
  ),
  workOrders: z.object({ open: z.number().int().nonnegative(), done: z.number().int().nonnegative() }),
  noticesWaiting: z.number().int().nonnegative(),
  stockLow: z.array(z.string()),
});
export type ReportFacts = z.infer<typeof ReportFacts>;

export const Report = z.object({
  id: z.string(),
  kind: ReportKind,
  facts: ReportFacts,
  /** Markdown: the lead's words, or the service's own until the lead writes them. */
  text: z.string().max(12_000),
  /** "cockpit", or the bot that wrote it (`@lead`). */
  by: z.string(),
  createdAt: z.iso.datetime(),
  /** When it went to the inbox and the phone; absent while the lead is still writing it. */
  deliveredAt: z.iso.datetime().optional(),
});
export type Report = z.infer<typeof Report>;

/** notified: the inbox and the phone have it · voice: a voice note went · ringing: the app rings · backup: the backup person was told. */
export const EscalationStep = z.enum(["notified", "voice", "ringing", "backup"]);
export type EscalationStep = z.infer<typeof EscalationStep>;

/** A critical incident climbing the ladder until someone takes it up. */
export const Escalation = z.object({
  incidentId: z.string(),
  title: z.string(),
  step: EscalationStep,
  startedAt: z.iso.datetime(),
  steppedAt: z.iso.datetime(),
  /** Set once the owner took it up (`incident_ack`, `/ack`, or a change to the incident); the ladder stops. */
  acknowledgedAt: z.iso.datetime().optional(),
});
export type Escalation = z.infer<typeof Escalation>;

export const ReachView = z.object({
  settings: ReachSettings,
  /** Newest first, the last few of each kind. */
  reports: z.array(Report),
  /** Incidents on the ladder that nobody took up yet. */
  escalations: z.array(Escalation),
  /** Inbox items held back by quiet hours, sent when they end. */
  held: z.number().int().nonnegative(),
  quietNow: z.boolean(),
});
export type ReachView = z.infer<typeof ReachView>;
