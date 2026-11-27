/**
 * The infrastructure the field depends on (ADR 0022, phase 4): the MQTT brokers the boxes talk through,
 * this service, this computer's disk, memory and CPU, TLS certificates, and the way out to the internet.
 * Cheap probes every few minutes; a rule that finds something opens an incident for the infrastructure bot.
 */
import { z } from "zod";

/**
 * broker_down: a broker is not connected · broker_slow: connecting to it takes long · disk_low · memory_low ·
 * cpu_high: this computer runs out · cert_expiring: a TLS certificate ends soon (or is invalid) ·
 * internet_down · dns_down: the way out does not work · service_lag: this service's event loop stalls.
 */
export const INFRA_RULES = [
  "broker_down",
  "broker_slow",
  "disk_low",
  "memory_low",
  "cpu_high",
  "cert_expiring",
  "internet_down",
  "dns_down",
  "service_lag",
] as const;
export type InfraRule = (typeof INFRA_RULES)[number];

export const InfraSettings = z.object({
  /** Run the checks at all; off until the owner turns them on, like the health checks. */
  enabled: z.boolean(),
  scanMinutes: z.number().int().min(1).max(120),
  /** Free disk below this share of the data folder's drive. */
  diskFreePercent: z.number().min(1).max(50),
  memoryFreePercent: z.number().min(1).max(50),
  /** CPU above this share in two checks in a row. */
  cpuPercent: z.number().min(50).max(100),
  /** A TCP connection to a broker slower than this. */
  brokerLatencyMs: z.number().int().min(50).max(30_000),
  /** A certificate ending within this many days. */
  certDays: z.number().int().min(1).max(365),
  /** host:port reached to tell whether the internet is there; empty: not checked. */
  internetTarget: z.string().max(200),
  /** A name looked up to tell whether DNS works; empty: not checked. */
  dnsName: z.string().max(200),
  /** host:port of TLS services whose certificates are watched besides the brokers'. */
  certHosts: z.array(z.string().min(1).max(200)).max(20),
});
export type InfraSettings = z.infer<typeof InfraSettings>;

export const DEFAULT_INFRA_SETTINGS: InfraSettings = {
  enabled: false,
  scanMinutes: 10,
  diskFreePercent: 10,
  memoryFreePercent: 5,
  cpuPercent: 95,
  brokerLatencyMs: 2_000,
  certDays: 14,
  internetTarget: "1.1.1.1:443",
  dnsName: "example.com",
  certHosts: [],
};

/** What one probe found; `error` when it could not be read. */
const Probe = z.object({ ok: z.boolean(), ms: z.number().optional(), error: z.string().optional() });

/** One round of probes. */
export const InfraReading = z.object({
  at: z.iso.datetime(),
  brokers: z.array(
    z.object({
      host: z.string(),
      port: z.number().int(),
      state: z.enum(["connecting", "connected", "closed"]),
      /** How long a TCP connection to it took; undefined when it failed. */
      connectMs: z.number().optional(),
      error: z.string().optional(),
    }),
  ),
  disk: z
    .object({ path: z.string(), freeBytes: z.number(), totalBytes: z.number(), freePercent: z.number() })
    .optional(),
  memory: z.object({ freeBytes: z.number(), totalBytes: z.number(), freePercent: z.number() }),
  /** Busy share of all cores since the last reading; undefined on the first one. */
  cpuPercent: z.number().optional(),
  internet: Probe.optional(),
  dns: Probe.optional(),
  certs: z.array(
    z.object({
      host: z.string(),
      port: z.number().int(),
      validTo: z.iso.datetime().optional(),
      daysLeft: z.number().optional(),
      error: z.string().optional(),
    }),
  ),
  service: z.object({ uptimeSeconds: z.number(), rssBytes: z.number(), eventLoopLagMs: z.number() }),
});
export type InfraReading = z.infer<typeof InfraReading>;

export const InfraView = z.object({
  settings: InfraSettings,
  reading: InfraReading.optional(),
});
export type InfraView = z.infer<typeof InfraView>;
