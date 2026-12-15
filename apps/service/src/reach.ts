/**
 * Reports and reach (ADR 0022, phase 7).
 *
 * - **Reports:** every morning (the last day) and once a week (the last 7 days) the service counts the facts
 *   itself: incidents, repair times, forecasts that came true, each box's and site's uptime, what each bot
 *   did, work orders, notices and stock. The lead bot, when on, writes the report from them with the `report`
 *   tool; otherwise, or when it has not written it after `LEAD_WAIT_MS`, the service's own text goes out.
 * - **Quiet hours:** inbox items for the phone wait until the quiet ends, then go as one message; only
 *   critical incidents get through. Approvals and questions are not inbox items and always go.
 * - **Escalation:** a critical incident nobody took up climbs a ladder: a voice note to the phone, then the
 *   app rings, then the backup person is told. Taking it up (`incident_ack`, `/ack`, or changing the incident
 *   in the app) stops it, as does the incident being resolved or no longer critical.
 */
import {
  type BoxReliability,
  DEFAULT_REACH_SETTINGS,
  type DeviceEventRecord,
  type Escalation,
  type FieldOpsView,
  type InboxItem,
  type Incident,
  OWNER_USER_ID,
  type ReachSettings,
  type ReachView,
  type Report,
  type ReportFacts,
  type ReportKind,
  type SiteReliability,
} from "@vidar/protocol";
import type { EspDeviceRow, ServiceDatabase } from "./db.ts";
import type { NewInboxItem } from "./inbox.ts";
import { RequestError } from "./runs.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long the lead has to write a report before the service's own text goes out. */
export const LEAD_WAIT_MS = 20 * MINUTE;
/** Reports kept in the view, of each kind. */
const SHOWN_REPORTS = 7;
const FORECAST_RULES = new Set(["signal_trend", "reboot_trend"]);
/** The failures a forecast warns of. */
const FAILURE_RULES = new Set(["offline", "flapping", "crash_reset", "reboot_loop"]);

const ms = (iso: string | undefined) => (iso ? Date.parse(iso) : Number.NaN);

// Pure parts.

/** Minutes after midnight of "HH:MM". */
export function clockMinutes(time: string): number {
  const [h = "0", m = "0"] = time.split(":");
  return Number(h) * 60 + Number(m);
}

/** Whether `now` (local time) is inside the quiet window, which may run over midnight. */
export function inQuiet(now: Date, from: string, to: string): boolean {
  const minute = now.getHours() * 60 + now.getMinutes();
  const start = clockMinutes(from);
  const end = clockMinutes(to);
  if (start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/**
 * The share of `from`…`to` a box was online, from its event history (newest first). An `offline` event
 * counts from when the box went silent (`silentMs` before it). Without any connection event in the
 * period, the box was all the time what it is now.
 */
export function uptimePercent(
  history: readonly DeviceEventRecord[],
  from: number,
  to: number,
  onlineNow: boolean,
): number | undefined {
  if (to <= from) return undefined;
  const changes = history
    .filter((r) => r.kind === "event" && (r.name === "online" || r.name === "offline"))
    .map((r) => {
      const silent = typeof r.data.silentMs === "number" ? r.data.silentMs : 0;
      return { online: r.name === "online", at: r.name === "offline" ? ms(r.at) - silent : ms(r.at) };
    })
    .filter((c) => !Number.isNaN(c.at) && c.at < to)
    .sort((a, b) => a.at - b.at);
  const before = changes.filter((c) => c.at <= from).at(-1);
  const inside = changes.filter((c) => c.at > from);
  // The state at `from`: the last change before it, else the opposite of the first change inside it.
  let online = before ? before.online : inside[0] ? !inside[0].online : onlineNow;
  let since = from;
  let up = 0;
  for (const change of inside) {
    if (online) up += change.at - since;
    online = change.online;
    since = change.at;
  }
  if (online) up += to - since;
  return Math.round((up / (to - from)) * 1000) / 10;
}

export interface FactsInput {
  from: number;
  to: number;
  /** Incidents open now or changed since `from`. */
  incidents: readonly Incident[];
  boxes: readonly {
    device: Pick<EspDeviceRow, "id" | "label" | "online">;
    siteId?: string | undefined;
    history: readonly DeviceEventRecord[];
  }[];
  sites: readonly { id: string; name: string }[];
  bots: readonly { id: string; handle: string; cards: number; lastWakeAt?: string | undefined }[];
  ops: FieldOpsView;
  users: readonly { id: string; name: string }[];
}

/** The numbers of a report, counted from the records. */
export function reportFacts(input: FactsInput): ReportFacts {
  const { from, to, incidents } = input;
  const within = (iso: string | undefined) => {
    const at = ms(iso);
    return at >= from && at <= to;
  };
  const opened = incidents.filter((i) => within(i.openedAt));
  const resolved = incidents.filter((i) => i.status === "resolved" && within(i.resolvedAt));
  const open = incidents.filter((i) => i.status !== "resolved");
  const repairs = resolved.map((i) => (ms(i.resolvedAt) - ms(i.openedAt)) / MINUTE).filter((m) => m >= 0);
  const handles = new Map(input.bots.map((b) => [b.id, `@${b.handle}`]));
  const liveOrders = input.ops.workOrders.filter((o) => o.status === "open" || o.status === "scheduled");
  const waitingOn = (incident: Incident) => {
    if (incident.status === "escalated") return "you";
    const order = liveOrders.find((o) => o.incidentId === incident.id);
    if (order) return input.users.find((u) => u.id === order.technicianId)?.name ?? "a technician";
    if (incident.status === "waiting") return "something outside";
    return (incident.botId && handles.get(incident.botId)) ?? "nobody";
  };
  const forecasts = opened.filter((i) => FORECAST_RULES.has(i.rule));
  const cameTrue = forecasts.filter((forecast) =>
    incidents.some(
      (i) =>
        FAILURE_RULES.has(i.rule) &&
        i.deviceId === forecast.deviceId &&
        ms(i.openedAt) > ms(forecast.openedAt),
    ),
  );
  const boxes: BoxReliability[] = input.boxes.map(({ device, siteId, history }) => {
    const uptime = uptimePercent(history, from, to, device.online);
    return {
      deviceId: device.id,
      label: device.label,
      ...(siteId ? { siteId } : {}),
      ...(uptime === undefined ? {} : { uptimePercent: uptime }),
      incidents: opened.filter((i) => i.deviceId === device.id).length,
      restarts: history.filter(
        (r) => r.kind === "event" && r.name === "online" && r.data.returned !== true && within(r.at),
      ).length,
    };
  });
  const sites: SiteReliability[] = input.sites.map((site) => {
    const own = boxes.filter((b) => b.siteId === site.id);
    const known = own.flatMap((b) => (b.uptimePercent === undefined ? [] : [b.uptimePercent]));
    return {
      siteId: site.id,
      name: site.name,
      ...(known.length > 0
        ? { uptimePercent: Math.round((known.reduce((a, b) => a + b, 0) / known.length) * 10) / 10 }
        : {}),
      incidents: opened.filter(
        (i) =>
          i.siteId === site.id || (i.deviceId !== undefined && own.some((b) => b.deviceId === i.deviceId)),
      ).length,
    };
  });
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    incidents: {
      opened: opened.length,
      resolved: resolved.length,
      open: open.length,
      critical: open.filter((i) => i.severity === "critical").length,
      ...(repairs.length > 0
        ? { meanRepairMinutes: Math.round(repairs.reduce((a, b) => a + b, 0) / repairs.length) }
        : {}),
    },
    waiting: open.map((i) => ({
      id: i.id,
      title: i.title,
      severity: i.severity,
      status: i.status,
      waitingOn: waitingOn(i),
    })),
    forecasts: { made: forecasts.length, cameTrue: cameTrue.length },
    boxes,
    sites,
    team: input.bots.map((bot) => ({
      botId: bot.id,
      handle: bot.handle,
      resolved: resolved.filter((i) => i.botId === bot.id).length,
      openCards: bot.cards,
      ...(bot.lastWakeAt ? { lastWakeAt: bot.lastWakeAt } : {}),
    })),
    workOrders: {
      open: liveOrders.length,
      done: input.ops.workOrders.filter((o) => o.status === "done" && within(o.updatedAt)).length,
    },
    noticesWaiting: input.ops.notices.filter((n) => n.status === "draft").length,
    stockLow: input.ops.stock.filter((s) => s.quantity < s.minimum).map((s) => s.name),
  };
}

const minutesText = (minutes: number) =>
  minutes < 120
    ? `${minutes} min`
    : minutes < 2 * 24 * 60
      ? `${Math.round(minutes / 60)} h`
      : `${Math.round(minutes / 1440)} days`;

/** The service's own words for a report: one line when nothing happened and nothing waits. */
export function reportText(kind: ReportKind, facts: ReportFacts): string {
  const { incidents } = facts;
  const quiet =
    incidents.opened === 0 &&
    incidents.open === 0 &&
    facts.workOrders.open === 0 &&
    facts.noticesWaiting === 0 &&
    facts.stockLow.length === 0;
  if (kind === "morning" && quiet) return "All quiet: no incidents in the last day and nothing waits.";
  const lines = [
    `**${kind === "morning" ? "Last day" : "Last 7 days"}:** ${incidents.opened} incident${incidents.opened === 1 ? "" : "s"} opened, ${incidents.resolved} resolved${incidents.meanRepairMinutes === undefined ? "" : ` (mean repair ${minutesText(incidents.meanRepairMinutes)})`}; ${incidents.open} open${incidents.critical > 0 ? `, ${incidents.critical} critical` : ""}.`,
  ];
  if (facts.waiting.length > 0)
    lines.push(
      "**Waiting:**",
      ...facts.waiting.map((w) => `- ${w.title} (${w.severity}, ${w.status}): waits on ${w.waitingOn}`),
    );
  if (kind === "weekly") {
    const measured = facts.boxes.filter((b) => b.uptimePercent !== undefined);
    if (measured.length > 0)
      lines.push(
        "**Uptime:**",
        ...[...measured]
          .sort((a, b) => (a.uptimePercent ?? 0) - (b.uptimePercent ?? 0))
          .map(
            (b) =>
              `- ${b.label}: ${b.uptimePercent}%${b.incidents > 0 ? `, ${b.incidents} incident${b.incidents === 1 ? "" : "s"}` : ""}${b.restarts > 0 ? `, ${b.restarts} restart${b.restarts === 1 ? "" : "s"}` : ""}`,
          ),
      );
    if (facts.forecasts.made > 0)
      lines.push(
        `**Forecasts:** ${facts.forecasts.cameTrue} of ${facts.forecasts.made} were followed by the failure.`,
      );
    const busy = facts.team.filter((t) => t.resolved > 0);
    if (busy.length > 0)
      lines.push(`**Team:** ${busy.map((t) => `@${t.handle} resolved ${t.resolved}`).join(", ")}.`);
  }
  const rest = [
    facts.workOrders.open > 0
      ? `${facts.workOrders.open} work order${facts.workOrders.open === 1 ? "" : "s"} open`
      : "",
    facts.workOrders.done > 0 ? `${facts.workOrders.done} done` : "",
    facts.noticesWaiting > 0
      ? `${facts.noticesWaiting} customer notice${facts.noticesWaiting === 1 ? "" : "s"} wait for you`
      : "",
    facts.stockLow.length > 0 ? `low stock: ${facts.stockLow.join(", ")}` : "",
  ].filter(Boolean);
  if (rest.length > 0) lines.push(`**Field operations:** ${rest.join("; ")}.`);
  return lines.join("\n");
}

// The manager.

/** What the phone needs: text, and a voice note of it when the gateway can. */
export interface ReachGateway {
  send(text: string): Promise<unknown>;
  alert(text: string): Promise<void>;
}

export interface ReachDeps {
  db: ServiceDatabase;
  field: {
    history(deviceId: string, limit: number, since?: string): DeviceEventRecord[];
    openIncidents(): Incident[];
  };
  devices: { list(): EspDeviceRow[] };
  bots: {
    list(): readonly {
      id: string;
      handle: string;
      role: string;
      enabled: boolean;
      paused: boolean;
      cards: number;
      lastWakeAt?: string | undefined;
    }[];
    /** Wakes a bot with a scheduled job. */
    wake(botId: string, text: string): void;
  };
  ops: { view(): FieldOpsView };
  users(): readonly { id: string; name: string }[];
  inbox: { add(item: NewInboxItem, userId: string): unknown };
  /** The owner's paired gateways. */
  gateways(): readonly ReachGateway[];
  /** What the morning report carries besides its facts: the previous day's summary when the owner wants it. */
  morningExtra?(): string | undefined;
  changed(): void;
  now?: () => number;
}

export class Reach {
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | undefined;
  /** Inbox items held by quiet hours (in memory: a restart sends none of them; the inbox still has them). */
  #held: InboxItem[] = [];

  constructor(private readonly deps: ReachDeps) {
    this.#now = deps.now ?? Date.now;
  }

  start(): void {
    this.#timer ??= setInterval(() => this.tick(), MINUTE);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  settings(): ReachSettings {
    return { ...DEFAULT_REACH_SETTINGS, ...this.deps.db.getReachSettings() };
  }

  setSettings(change: Partial<ReachSettings>): void {
    const next = { ...this.settings(), ...change };
    if (!next.backupUserId) delete next.backupUserId;
    if (next.backupUserId && !this.deps.users().some((u) => u.id === next.backupUserId))
      throw new RequestError("That backup person is not on the team.");
    this.deps.db.saveReachSettings(next);
    this.deps.changed();
  }

  view(): ReachView {
    return {
      settings: this.settings(),
      reports: this.deps.db.listReports(SHOWN_REPORTS * 2),
      escalations: this.deps.db.listEscalations().filter((e) => !e.acknowledgedAt),
      held: this.#held.length,
      quietNow: this.#quiet(),
    };
  }

  #quiet(): boolean {
    const settings = this.settings();
    return settings.quietHours && inQuiet(new Date(this.#now()), settings.quietFrom, settings.quietTo);
  }

  /**
   * Whether a new owner's inbox item goes to the phone now. In quiet hours only critical incidents do; the
   * rest are held and sent as one message when the quiet ends.
   */
  pass(item: InboxItem): boolean {
    if (!this.#quiet()) return true;
    if (item.kind === "incident" && item.tone === "failed") return true;
    this.#held.push(item);
    this.deps.changed();
    return false;
  }

  /** Runs every minute: ends the quiet, makes the reports that are due, climbs the escalation ladder. */
  tick(): void {
    try {
      this.#endQuiet();
      this.#dueReports();
      this.#escalate();
    } catch (error) {
      console.error("Reports and escalation failed:", error);
    }
  }

  #endQuiet(): void {
    if (this.#held.length === 0 || this.#quiet()) return;
    const held = this.#held;
    this.#held = [];
    const text = [
      `While it was quiet (${held.length}):`,
      ...held.slice(0, 20).map((item) => `- ${item.title}`),
      ...(held.length > 20 ? [`… and ${held.length - 20} more in the inbox.`] : []),
    ].join("\n");
    for (const gateway of this.deps.gateways()) void gateway.send(text);
    this.deps.changed();
  }

  // Reports.

  #dueReports(): void {
    const settings = this.settings();
    const now = new Date(this.#now());
    // Due from the report time on, once a local day.
    if (now.getHours() * 60 + now.getMinutes() < clockMinutes(settings.morningAt)) return;
    const today = now.toDateString();
    const madeToday = (kind: ReportKind) => {
      const last = this.deps.db.latestReport(kind);
      return last !== undefined && new Date(last.createdAt).toDateString() === today;
    };
    if (settings.morningReport && !madeToday("morning")) this.make("morning");
    if (settings.weeklyReport && now.getDay() === settings.weeklyDay && !madeToday("weekly"))
      this.make("weekly");
    // A report the lead has not written in time goes out with the service's words.
    for (const report of this.deps.db.listReports(SHOWN_REPORTS * 2))
      if (!report.deliveredAt && this.#now() - ms(report.createdAt) >= LEAD_WAIT_MS) this.#deliver(report);
  }

  /** The facts of the last `days`. */
  facts(days: number): ReportFacts {
    const to = this.#now();
    const from = to - days * DAY;
    const since = new Date(from).toISOString();
    const profiles = new Map(this.deps.db.listBoxProfiles().map((p) => [p.deviceId, p.siteId]));
    return reportFacts({
      from,
      to,
      incidents: this.deps.db.listIncidents(since),
      boxes: this.deps.devices.list().map((device) => ({
        device,
        siteId: profiles.get(device.id),
        history: this.deps.field.history(device.id, 2_000, new Date(from - DAY).toISOString()),
      })),
      sites: this.deps.db.listSites(),
      bots: this.deps.bots.list(),
      ops: this.deps.ops.view(),
      users: this.deps.users(),
    });
  }

  #lead() {
    return this.deps.bots.list().find((b) => b.role === "lead" && b.enabled && !b.paused);
  }

  /** Makes a report now: the lead writes it when it is on, else it goes out at once. */
  make(kind: ReportKind): string {
    const facts = this.facts(kind === "morning" ? 1 : 7);
    const extra = kind === "morning" ? this.deps.morningExtra?.() : undefined;
    const report: Report = {
      id: crypto.randomUUID().slice(0, 8),
      kind,
      facts,
      text: `${reportText(kind, facts)}${extra ? `\n\n${extra}` : ""}`.slice(0, 12_000),
      by: "vidar",
      createdAt: new Date(this.#now()).toISOString(),
    };
    this.deps.db.saveReport(report);
    const lead = this.#lead();
    if (lead)
      this.deps.bots.wake(
        lead.id,
        [
          `Time for the ${kind === "morning" ? "morning report (the last day)" : "weekly reliability report (the last 7 days)"}, report ${report.id}.`,
          "Write it for the user from the facts below and what you know from your team: what happened, what was fixed, what waits and on whom, and what you will do next. Plain and short; when nothing happened and nothing waits, one line.",
          `Publish it with the report tool: op publish, id ${report.id}. If you do not within ${LEAD_WAIT_MS / MINUTE} minutes, the counted facts go out on their own.`,
          "",
          "Facts:",
          JSON.stringify(facts),
          ...(extra
            ? ["", "The user wants the day summary below in the report as well; keep its words:", extra]
            : []),
        ].join("\n"),
      );
    else this.#deliver(report);
    this.deps.changed();
    return report.id;
  }

  /** The lead's words for a report; it goes out if it has not yet. */
  publish(reportId: string, text: string, by: string): Report {
    const report = this.deps.db.getReport(reportId);
    if (!report) throw new RequestError(`No report ${reportId}.`);
    const next: Report = { ...report, text: text.trim().slice(0, 12_000), by };
    this.deps.db.saveReport(next);
    if (!next.deliveredAt) return this.#deliver(next);
    this.deps.changed();
    return next;
  }

  #deliver(report: Report): Report {
    const delivered: Report = { ...report, deliveredAt: new Date(this.#now()).toISOString() };
    this.deps.db.saveReport(delivered);
    this.deps.inbox.add(
      {
        kind: "report",
        tone: delivered.facts.incidents.critical > 0 ? "warning" : "ok",
        title: delivered.kind === "morning" ? "Morning report" : "Weekly reliability report",
        detail: delivered.text,
        reportId: delivered.id,
      },
      OWNER_USER_ID,
    );
    this.deps.changed();
    return delivered;
  }

  // Escalation.

  /** The owner took up an incident: its ladder stops. */
  ack(incidentId: string): void {
    const escalation = this.deps.db.listEscalations().find((e) => e.incidentId === incidentId);
    if (!escalation || escalation.acknowledgedAt) return;
    this.deps.db.saveEscalation({ ...escalation, acknowledgedAt: new Date(this.#now()).toISOString() });
    this.deps.changed();
  }

  #escalate(): void {
    const settings = this.settings();
    const now = this.#now();
    const critical = new Map(
      this.deps.field
        .openIncidents()
        .filter((i) => i.severity === "critical")
        .map((i) => [i.id, i]),
    );
    let changed = false;
    // Incidents resolved or no longer critical leave the ladder.
    for (const escalation of this.deps.db.listEscalations())
      if (!critical.has(escalation.incidentId)) {
        this.deps.db.removeEscalation(escalation.incidentId);
        changed = true;
      }
    if (!settings.escalate) {
      if (changed) this.deps.changed();
      return;
    }
    const known = new Map(this.deps.db.listEscalations().map((e) => [e.incidentId, e]));
    const step = settings.escalateMinutes * MINUTE;
    for (const incident of critical.values()) {
      const escalation = known.get(incident.id);
      if (!escalation) {
        // It reached the inbox and the phone when it opened: the ladder starts there.
        this.deps.db.saveEscalation({
          incidentId: incident.id,
          title: incident.title,
          step: "notified",
          startedAt: new Date(now).toISOString(),
          steppedAt: new Date(now).toISOString(),
        });
        changed = true;
        continue;
      }
      if (escalation.acknowledgedAt) continue;
      const waited = now - ms(escalation.startedAt);
      const next =
        escalation.step === "notified" && waited >= step
          ? "voice"
          : escalation.step === "voice" && waited >= 2 * step
            ? "ringing"
            : escalation.step === "ringing" && waited >= 3 * step && settings.backupUserId
              ? "backup"
              : undefined;
      if (!next) continue;
      this.deps.db.saveEscalation({ ...escalation, step: next, steppedAt: new Date(now).toISOString() });
      changed = true;
      const minutes = Math.round(waited / MINUTE);
      if (next === "voice")
        for (const gateway of this.deps.gateways())
          void gateway.alert(
            `Critical incident for ${minutes} minutes and nobody took it up: ${incident.title}. Reply /ack ${incident.id} to take it.`,
          );
      if (next === "backup" && settings.backupUserId) {
        this.deps.inbox.add(
          {
            kind: "incident",
            tone: "failed",
            title: `Critical incident nobody took up: ${incident.title}`,
            detail: `Open for ${minutes} minutes. The owner did not answer; please look at it.`,
            incidentId: incident.id,
          },
          settings.backupUserId,
        );
        const name =
          this.deps.users().find((u) => u.id === settings.backupUserId)?.name ?? "the backup person";
        for (const gateway of this.deps.gateways())
          void gateway.send(`Nobody took up "${incident.title}" in ${minutes} minutes: ${name} is told now.`);
      }
    }
    if (changed) this.deps.changed();
  }
}

export type { Escalation };
