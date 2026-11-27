/**
 * Infrastructure checks (ADR 0022, phase 4).
 *
 * - **Probes:** cheap and read only. For each MQTT broker, its connection and how long a TCP connection takes.
 *   The data folder's disk, memory, CPU and this service's event loop. TLS certificates (brokers on a TLS
 *   port, and hosts the owner lists). A TCP connection out and a DNS lookup.
 * - **Rules:** pure functions of one reading (and the one before, for CPU).
 * - **The scanner:** opens an incident for each new finding and hands it to the infrastructure bot (the lead
 *   when that one is off). It resolves incidents whose finding is gone. It starts off, like the health checks.
 */
import { lookup } from "node:dns/promises";
import { statfsSync } from "node:fs";
import { connect as tcpConnect } from "node:net";
import { cpus, freemem, totalmem } from "node:os";
import { connect as tlsConnect } from "node:tls";
import {
  type BotRole,
  DEFAULT_INFRA_SETTINGS,
  type DeviceBrokerView,
  INFRA_RULES,
  type IncidentSeverity,
  type InfraReading,
  type InfraRule,
  type InfraSettings,
} from "@cockpit/protocol";
import type { ServiceDatabase } from "./db.ts";
import type { FieldManager } from "./field.ts";
import { BY_SERVICE } from "./field.ts";
import { RequestError } from "./runs.ts";

const PROBE_TIMEOUT_MS = 5_000;
/** Ports where a broker speaks TLS: its certificate is watched too. */
const TLS_PORTS = new Set([8883, 8884, 443]);
const DAY = 24 * 60 * 60_000;
/** An event loop this late behind is a stalled service. */
const LAG_MS = 2_000;
const RULES: ReadonlySet<string> = new Set(INFRA_RULES);

export interface InfraFinding {
  rule: InfraRule;
  severity: IncidentSeverity;
  title: string;
  evidence: string;
}

/** `host:port` as a pair; undefined for something else. */
export function hostPort(text: string, fallbackPort?: number): { host: string; port: number } | undefined {
  const match = /^\[?([^\]\s]+?)\]?(?::(\d{1,5}))?$/.exec(text.trim());
  const port = match?.[2] ? Number(match[2]) : fallbackPort;
  return match?.[1] && port ? { host: match[1], port } : undefined;
}

// Rules.

/** What is wrong in one reading; `previous` lets CPU count only when it stays high. */
export function infraFindings(
  reading: InfraReading,
  previous: InfraReading | undefined,
  settings: InfraSettings,
): InfraFinding[] {
  const out: InfraFinding[] = [];
  const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
  for (const broker of reading.brokers) {
    const name = `${broker.host}:${broker.port}`;
    if (broker.state !== "connected")
      out.push({
        rule: "broker_down",
        severity: "critical",
        title: `Broker ${name} is not connected`,
        evidence: `State ${broker.state}${broker.error ? `: ${broker.error}` : ""}${broker.connectMs === undefined ? "; a TCP connection to it failed too" : `; it answers TCP in ${Math.round(broker.connectMs)} ms`}. The boxes on it cannot be reached.`,
      });
    else if (broker.connectMs !== undefined && broker.connectMs > settings.brokerLatencyMs)
      out.push({
        rule: "broker_slow",
        severity: "warning",
        title: `Broker ${name} is slow`,
        evidence: `A TCP connection took ${Math.round(broker.connectMs)} ms (limit ${settings.brokerLatencyMs}).`,
      });
  }
  if (reading.disk && reading.disk.freePercent < settings.diskFreePercent)
    out.push({
      rule: "disk_low",
      severity: reading.disk.freePercent < settings.diskFreePercent / 2 ? "critical" : "warning",
      title: "Disk space is running out",
      evidence: `${reading.disk.path}: ${mb(reading.disk.freeBytes)} free of ${mb(reading.disk.totalBytes)} (${reading.disk.freePercent.toFixed(1)}%, limit ${settings.diskFreePercent}%).`,
    });
  if (reading.memory.freePercent < settings.memoryFreePercent)
    out.push({
      rule: "memory_low",
      severity: "warning",
      title: "Memory is running out",
      evidence: `${mb(reading.memory.freeBytes)} free of ${mb(reading.memory.totalBytes)} (${reading.memory.freePercent.toFixed(1)}%); this service uses ${mb(reading.service.rssBytes)}.`,
    });
  if (
    reading.cpuPercent !== undefined &&
    previous?.cpuPercent !== undefined &&
    reading.cpuPercent >= settings.cpuPercent &&
    previous.cpuPercent >= settings.cpuPercent
  )
    out.push({
      rule: "cpu_high",
      severity: "warning",
      title: "CPU stays busy",
      evidence: `${Math.round(reading.cpuPercent)}% now and ${Math.round(previous.cpuPercent)}% at the check before (limit ${settings.cpuPercent}%).`,
    });
  for (const cert of reading.certs) {
    const name = `${cert.host}:${cert.port}`;
    if (cert.error)
      out.push({
        rule: "cert_expiring",
        severity: "warning",
        title: `Certificate of ${name} could not be read`,
        evidence: cert.error,
      });
    else if (cert.daysLeft !== undefined && cert.daysLeft < settings.certDays)
      out.push({
        rule: "cert_expiring",
        severity: cert.daysLeft < 3 ? "critical" : "warning",
        title: `Certificate of ${name} ${cert.daysLeft < 0 ? "has expired" : "ends soon"}`,
        evidence: `Valid until ${cert.validTo} (${Math.floor(cert.daysLeft)} days).`,
      });
  }
  if (reading.internet && !reading.internet.ok)
    out.push({
      rule: "internet_down",
      severity: "critical",
      title: "No way out to the internet",
      evidence: `${settings.internetTarget}: ${reading.internet.error ?? "no answer"}.`,
    });
  if (reading.dns && !reading.dns.ok)
    out.push({
      rule: "dns_down",
      severity: "warning",
      title: "DNS does not answer",
      evidence: `Looking up ${settings.dnsName}: ${reading.dns.error ?? "no answer"}.`,
    });
  if (reading.service.eventLoopLagMs > LAG_MS)
    out.push({
      rule: "service_lag",
      severity: "warning",
      title: "This service stalls",
      evidence: `Its event loop ran ${Math.round(reading.service.eventLoopLagMs)} ms late; it uses ${mb(reading.service.rssBytes)} of memory and has run ${Math.round(reading.service.uptimeSeconds / 3600)} h.`,
    });
  return out;
}

// Probes.

function timed<T>(work: (done: (value: T) => void, fail: (error: Error) => void) => () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let cleanup = () => {};
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`no answer within ${PROBE_TIMEOUT_MS / 1000} s`));
    }, PROBE_TIMEOUT_MS);
    cleanup = work(
      (value) => {
        clearTimeout(timer);
        cleanup();
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        cleanup();
        reject(error);
      },
    );
  });
}

/** How long a TCP connection takes. */
export function tcpTime(host: string, port: number): Promise<number> {
  const started = performance.now();
  return timed<number>((done, fail) => {
    const socket = tcpConnect({ host, port });
    socket.once("connect", () => done(performance.now() - started));
    socket.once("error", fail);
    return () => socket.destroy();
  });
}

/** When a TLS service's certificate ends. */
export function certificateEnd(host: string, port: number): Promise<string> {
  return timed<string>((done, fail) => {
    // Read even when invalid: an expired certificate is what this is for.
    const socket = tlsConnect({ host, port, servername: host, rejectUnauthorized: false });
    socket.once("secureConnect", () => {
      const validTo = socket.getPeerCertificate()?.valid_to;
      if (validTo) done(new Date(validTo).toISOString());
      else fail(new Error("it sent no certificate"));
    });
    socket.once("error", fail);
    return () => socket.destroy();
  });
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface InfraProbes {
  brokers(): readonly DeviceBrokerView[];
  /** The folder whose drive is watched (the service's data). */
  dataDir: string;
  tcp?: typeof tcpTime;
  certificate?: typeof certificateEnd;
  resolve?: (name: string) => Promise<unknown>;
  now?: () => number;
}

export class InfraScanner {
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #reading: InfraReading | undefined;
  #cpu: { idle: number; total: number } | undefined;
  #lag = 0;
  #lagTimer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<InfraFinding[]> | undefined;

  constructor(
    private readonly deps: {
      db: ServiceDatabase;
      field: Pick<FieldManager, "open" | "update" | "openIncidents">;
      probes: InfraProbes;
      bots: { list(): readonly { id: string; role: BotRole; enabled: boolean; paused: boolean }[] };
      changed(): void;
    },
  ) {
    this.#now = deps.probes.now ?? Date.now;
  }

  get reading(): InfraReading | undefined {
    return this.#reading;
  }

  settings(): InfraSettings {
    return { ...DEFAULT_INFRA_SETTINGS, ...this.deps.db.getInfraSettings() };
  }

  setSettings(change: Partial<InfraSettings>): void {
    const before = this.settings();
    const next = { ...before, ...change };
    for (const target of [next.internetTarget, ...next.certHosts].filter(Boolean))
      if (!hostPort(target, 443)) throw new RequestError(`"${target}" is not host:port.`);
    this.deps.db.saveInfraSettings(next);
    this.#arm();
    this.deps.changed();
    if (next.enabled && !before.enabled) void this.scan();
  }

  start(): void {
    this.#arm();
    // How late the event loop runs: a 1 s timer that should fire on time.
    let expected = performance.now() + 1_000;
    this.#lagTimer = setInterval(() => {
      const now = performance.now();
      this.#lag = Math.max(0, now - expected);
      expected = now + 1_000;
    }, 1_000);
    this.#lagTimer.unref?.();
  }

  stop(): void {
    clearInterval(this.#timer);
    clearInterval(this.#lagTimer);
  }

  #arm(): void {
    clearInterval(this.#timer);
    const settings = this.settings();
    this.#timer = settings.enabled
      ? setInterval(() => void this.scan(), settings.scanMinutes * 60_000)
      : undefined;
    this.#timer?.unref?.();
  }

  #cpuPercent(): number | undefined {
    const totals = cpus().reduce(
      (sum, cpu) => {
        const t = cpu.times;
        return { idle: sum.idle + t.idle, total: sum.total + t.user + t.nice + t.sys + t.idle + t.irq };
      },
      { idle: 0, total: 0 },
    );
    const before = this.#cpu;
    this.#cpu = totals;
    if (!before || totals.total <= before.total) return undefined;
    return 100 * (1 - (totals.idle - before.idle) / (totals.total - before.total));
  }

  /** One round of probes. */
  async probe(settings = this.settings()): Promise<InfraReading> {
    const { probes } = this.deps;
    const tcp = probes.tcp ?? tcpTime;
    const certificate = probes.certificate ?? certificateEnd;
    const resolve = probes.resolve ?? ((name: string) => lookup(name));
    const brokers = await Promise.all(
      probes.brokers().map(async (broker) => {
        try {
          return { ...broker, connectMs: await tcp(broker.host, broker.port) };
        } catch (error) {
          return { ...broker, error: broker.error ?? errorText(error) };
        }
      }),
    );
    let disk: InfraReading["disk"];
    try {
      const stats = statfsSync(probes.dataDir);
      const total = stats.blocks * stats.bsize;
      const free = stats.bavail * stats.bsize;
      disk = {
        path: probes.dataDir,
        freeBytes: free,
        totalBytes: total,
        freePercent: total > 0 ? (100 * free) / total : 100,
      };
    } catch {
      disk = undefined;
    }
    const memoryTotal = totalmem();
    const certTargets = [
      ...probes
        .brokers()
        .filter((b) => TLS_PORTS.has(b.port))
        .map((b) => ({ host: b.host, port: b.port })),
      ...settings.certHosts.flatMap((text) => hostPort(text, 443) ?? []),
    ];
    const certs = await Promise.all(
      certTargets.map(async ({ host, port }) => {
        try {
          const validTo = await certificate(host, port);
          return { host, port, validTo, daysLeft: (Date.parse(validTo) - this.#now()) / DAY };
        } catch (error) {
          return { host, port, error: errorText(error) };
        }
      }),
    );
    const probeOf = async (work: () => Promise<unknown>) => {
      const started = performance.now();
      try {
        await work();
        return { ok: true, ms: performance.now() - started };
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    };
    const target = settings.internetTarget ? hostPort(settings.internetTarget, 443) : undefined;
    const cpuPercent = this.#cpuPercent();
    return {
      at: new Date(this.#now()).toISOString(),
      brokers,
      ...(disk ? { disk } : {}),
      memory: { freeBytes: freemem(), totalBytes: memoryTotal, freePercent: (100 * freemem()) / memoryTotal },
      ...(cpuPercent === undefined ? {} : { cpuPercent }),
      ...(target ? { internet: await probeOf(() => tcp(target.host, target.port)) } : {}),
      ...(settings.dnsName ? { dns: await probeOf(() => resolve(settings.dnsName)) } : {}),
      certs,
      service: {
        uptimeSeconds: process.uptime(),
        rssBytes: process.memoryUsage().rss,
        eventLoopLagMs: this.#lag,
      },
    };
  }

  /** The enabled bot whose job the infrastructure is, else the lead. */
  #bot(): string | undefined {
    const bots = this.deps.bots.list().filter((b) => b.enabled && !b.paused);
    return (bots.find((b) => b.role === "infra") ?? bots.find((b) => b.role === "lead"))?.id;
  }

  /**
   * Probes, then opens incidents for new findings and resolves those that are gone. A scan asked for while
   * one runs gets that one's findings. `force` probes even while the checks are off (raising nothing).
   */
  scan(force = false): Promise<InfraFinding[]> {
    if (this.#running) return this.#running;
    const settings = this.settings();
    if (!settings.enabled && !force) return Promise.resolve([]);
    this.#running = this.#scan(settings).finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #scan(settings: InfraSettings): Promise<InfraFinding[]> {
    const previous = this.#reading;
    const reading = await this.probe(settings);
    this.#reading = reading;
    const findings = settings.enabled ? infraFindings(reading, previous, settings) : [];
    const open = this.deps.field.openIncidents().filter((i) => RULES.has(i.rule));
    // One incident per rule and title: two brokers down are two incidents.
    const key = (f: { rule: string; title: string }) => `${f.rule}|${f.title}`;
    const byKey = new Map(open.map((i) => [key(i), i]));
    const rank = { info: 0, warning: 1, critical: 2 } as const;
    for (const finding of findings) {
      const existing = byKey.get(key(finding));
      if (existing && rank[finding.severity] <= rank[existing.severity]) continue;
      const { incident, created } = this.deps.field.open({ ...finding, by: BY_SERVICE });
      if (created) {
        const botId = this.#bot();
        if (botId) this.deps.field.update(incident.id, { botId, by: BY_SERVICE });
      }
    }
    if (settings.enabled) {
      const seen = new Set(findings.map(key));
      for (const incident of open)
        if (!seen.has(key(incident)) && incident.status !== "escalated")
          this.deps.field.update(incident.id, {
            status: "resolved",
            note: "The infrastructure check no longer sees it.",
            by: BY_SERVICE,
          });
    }
    this.deps.changed();
    return findings;
  }

  /** For a field outage: what of the infrastructure is down right now, if anything. */
  cause(): string | undefined {
    const down = this.deps.field
      .openIncidents()
      .filter((i) => ["broker_down", "internet_down", "dns_down"].includes(i.rule));
    return down.length > 0
      ? `Infrastructure is down at the same time: ${down.map((i) => `${i.title} (incident ${i.id})`).join("; ")}.`
      : undefined;
  }
}
