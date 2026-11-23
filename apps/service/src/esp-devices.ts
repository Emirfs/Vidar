/**
 * ESP devices (ADR 0017): boards anywhere on the internet that cockpit reads and controls through public
 * MQTT brokers, speaking device protocol v1 (field-device's wire protocol, so existing boards need no new
 * firmware). Not the phones and PCs paired for remote access, which are `Devices` in devices.ts.
 *
 * `DeviceManager` keeps the registry (`esp_devices`), each device's 32-byte key in the OS credential store
 * under `device:<id>` (never in the database, a frame or a log), and one `DeviceLink` that connects only
 * while at least one device exists. A device is online while an authenticated message from it arrived
 * within the last 150 s (boards send a heartbeat every 60 s); a watchdog notices the silence.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Broker,
  type BrokerStatus,
  DeviceLink,
  type DeviceMessage,
  isAllowedCommand,
  parseKey,
  SeqClock,
} from "@cockpit/devices";
import type { DeviceAccess, DeviceListing } from "@cockpit/harness";
import type { SecretStore } from "@cockpit/llm";
import type { DeviceEvent, DeviceInfo, DeviceSummary, DevicesView } from "@cockpit/protocol";
import type { EspDeviceRow, ServiceDatabase, TelegramTopic } from "./db.ts";
import { errorText } from "./gateway.ts";
import { RequestError } from "./runs.ts";

/** Name of a device's key in the OS credential store. */
export const keySecret = (deviceId: string) => `device:${deviceId}`;
/** Row in `gateways` that keeps the last outgoing `seq`, so it grows across restarts. */
const SETTINGS_ID = "devices";
/** Silence after which a device is offline: two missed heartbeats and a half, like Hermes' adapter. */
export const OFFLINE_AFTER_MS = 150_000;
const WATCHDOG_MS = 15_000;
/** How often a busy device's last-seen time is written. */
const SEEN_EVERY_MS = 60_000;
/** A command may make the board wait on its STM32 bus for up to 9 s. */
const COMMAND_TIMEOUT_MS = 12_000;
/** MQTT topics are `fieldai/<id>/up|down`: an id must not add levels or wildcards. */
const DEVICE_ID = /^[A-Za-z0-9_-]{1,32}$/;
const LABEL_CHARS = 60;

export interface DeviceManagerOptions {
  /** The public brokers by default; tests use a local fake. */
  brokers?: readonly Broker[];
  offlineAfterMs?: number;
  watchdogMs?: number;
  keepaliveSeconds?: number;
  retryMs?: { min: number; max: number };
}

export interface DeviceListener {
  /** The device list or a device's state changed. */
  changed(): void;
  /** Something a device did, including `offline` from the watchdog. */
  event(deviceId: string, event: DeviceEvent): void;
  added(deviceId: string): void;
  renamed(deviceId: string): void;
  removed(deviceId: string): void;
}

/** A line for the owner about an event worth telling (Telegram topic, the device's chat); none for heartbeats. */
export function deviceEventText(label: string, event: DeviceEvent): string | undefined {
  const { data } = event;
  switch (event.name) {
    case "online":
      return `✅ ${label} is online: Wi-Fi ${String(data.ssid ?? "?")} (RSSI ${String(data.rssi ?? "?")} dBm), firmware ${String(data.fw ?? "?")}, IP ${String(data.ip ?? "?")}.`;
    case "offline":
      return `⚠️ ${label} is offline: nothing from it for ${Math.round(Number(data.silentMs ?? OFFLINE_AFTER_MS) / 1000)} s (power or internet may be down).`;
    case "usb_host":
      return `🔌 ${label}: a computer was ${data.connected === true ? "connected to" : "disconnected from"} its USB port.`;
    default:
      return undefined;
  }
}

function cleanLabel(label: string): string {
  const clean = label
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim()
    .slice(0, LABEL_CHARS);
  if (!clean) throw new RequestError("Give the device a name.");
  return clean;
}

function checkId(id: string): string {
  const clean = id.trim();
  if (!DEVICE_ID.test(clean))
    throw new RequestError("A device id is 1-32 letters, digits, - or _ (field-device boards: fa-xxxxxxxx).");
  return clean;
}

function keyOf(hex: string): Buffer {
  try {
    return parseKey(hex);
  } catch {
    throw new RequestError("A device key is 64 hex characters (32 bytes).");
  }
}

/** What the board reported about itself, from an event body. */
function infoOf(body: Record<string, unknown>, previous: DeviceInfo | undefined): DeviceInfo {
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const number = (value: unknown) => (typeof value === "number" ? value : undefined);
  const info: DeviceInfo = { ...previous };
  const fields: [keyof DeviceInfo, unknown][] = [
    ["firmware", text(body.fw)],
    ["ssid", text(body.ssid)],
    ["rssi", number(body.rssi)],
    ["ip", text(body.ip)],
    ["uptimeMs", number(body.uptime_ms)],
  ];
  for (const [key, value] of fields) if (value !== undefined) Object.assign(info, { [key]: value });
  return info;
}

export class DeviceManager {
  readonly #db: ServiceDatabase;
  readonly #secrets: SecretStore;
  readonly #listener: DeviceListener;
  readonly #options: DeviceManagerOptions;
  readonly #link: DeviceLink;
  readonly #rows = new Map<string, EspDeviceRow>();
  readonly #keys = new Map<string, Buffer>();
  /** When each device was last heard from, in ms; written to its row at most once a minute. */
  readonly #heard = new Map<string, number>();
  #brokers: BrokerStatus[] = [];
  #watchdog: ReturnType<typeof setInterval> | undefined;

  constructor(deps: {
    db: ServiceDatabase;
    secrets: SecretStore;
    listener: DeviceListener;
    options?: DeviceManagerOptions;
  }) {
    this.#db = deps.db;
    this.#secrets = deps.secrets;
    this.#listener = deps.listener;
    this.#options = deps.options ?? {};
    for (const row of this.#db.listEspDevices()) {
      this.#rows.set(row.id, row);
      if (row.lastSeenAt) this.#heard.set(row.id, Date.parse(row.lastSeenAt));
    }
    const stored = (this.#db.getGatewayConfig(SETTINGS_ID) ?? {}) as { lastSeq?: unknown };
    const clock = new SeqClock(typeof stored.lastSeq === "number" ? stored.lastSeq : 0, (lastSeq) =>
      this.#db.setGatewayConfig(SETTINGS_ID, { lastSeq }),
    );
    this.#link = new DeviceLink({
      clock,
      ...(this.#options.brokers ? { brokers: this.#options.brokers } : {}),
      ...(this.#options.keepaliveSeconds === undefined
        ? {}
        : { keepaliveSeconds: this.#options.keepaliveSeconds }),
      ...(this.#options.retryMs ? { retryMs: this.#options.retryMs } : {}),
      seen: (id, body) => this.#seen(id, body),
      event: (id, body) => this.#event(id, body),
      brokerStatus: (status) => {
        this.#brokers = status;
        this.#listener.changed();
      },
    });
  }

  /** Reads the keys and connects if there is a device; the watchdog starts either way. */
  async start(): Promise<void> {
    for (const id of this.#rows.keys()) {
      try {
        const hex = await this.#secrets.get(keySecret(id));
        if (hex) this.#keys.set(id, parseKey(hex));
        else
          console.error(
            `The key of device ${id} is missing from the credential store; add the device again.`,
          );
      } catch (error) {
        console.error(`Reading the key of device ${id} failed:`, errorText(error));
      }
    }
    this.#link.setDevices(this.#keys);
    const every = this.#options.watchdogMs ?? WATCHDOG_MS;
    this.#watchdog = setInterval(() => this.#check(), every);
  }

  stop(): void {
    clearInterval(this.#watchdog);
    this.#link.close();
  }

  get(deviceId: string): EspDeviceRow | undefined {
    return this.#rows.get(deviceId);
  }

  list(): EspDeviceRow[] {
    return [...this.#rows.values()];
  }

  get count(): number {
    return this.#rows.size;
  }

  view(): DevicesView {
    return {
      list: [...this.#rows.values()]
        .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
        .map(
          (row): DeviceSummary => ({
            id: row.id,
            label: row.label,
            aliases: row.aliases,
            createdAt: row.createdAt,
            online: row.online,
            ...(row.lastSeenAt ? { lastSeen: row.lastSeenAt } : {}),
            ...(row.info ? { info: row.info } : {}),
            ...(row.chatId ? { chatId: row.chatId } : {}),
            telegramTopic: row.topics.telegram !== undefined,
          }),
        ),
      brokers: this.#brokers.map(({ host, port, state, error }) => ({
        host,
        port,
        state,
        ...(error === undefined ? {} : { error }),
      })),
    };
  }

  // Requests.

  async add(params: { deviceId: string; label: string; keyHex: string }): Promise<void> {
    const id = checkId(params.deviceId);
    if (this.#rows.has(id))
      throw new RequestError(`${id} is already added; remove it first to change its key.`);
    await this.#store(id, cleanLabel(params.label), [], keyOf(params.keyHex));
  }

  /** A new device with a random key, returned this once for flashing. */
  async generate(params: { deviceId?: string; label: string }): Promise<{ id: string; key: string }> {
    let id = params.deviceId === undefined ? undefined : checkId(params.deviceId);
    if (id !== undefined && this.#rows.has(id)) throw new RequestError(`${id} is already added.`);
    while (id === undefined || this.#rows.has(id)) id = `fa-${randomBytes(4).toString("hex")}`;
    const key = randomBytes(32);
    await this.#store(id, cleanLabel(params.label), [], key);
    return { id, key: key.toString("hex") };
  }

  /**
   * Adds or updates every device of a field-device `devices.json` (`{ "<id>": { "key", "label", "name",
   * "alias", "aliases" } }`). Everything is checked before anything is stored; errors name devices, never
   * keys. Returns the ids.
   */
  async import(path: string, homeDir: string): Promise<string[]> {
    const file = /^~(?=$|[\\/])/.test(path) ? join(homeDir, path.slice(1)) : path;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      throw new RequestError(
        missing ? `There is no file at ${file}.` : "This file is not a devices.json (JSON).",
      );
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new RequestError('A devices.json maps each device id to { "key": …, "label": … }.');
    const devices: { id: string; label: string; aliases: string[]; key: Buffer }[] = [];
    for (const [rawId, value] of Object.entries(parsed)) {
      const entry = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
      const id = checkId(rawId);
      if (typeof entry.key !== "string") throw new RequestError(`${id} has no key.`);
      let key: Buffer;
      try {
        key = parseKey(entry.key);
      } catch {
        throw new RequestError(`The key of ${id} is not 64 hex characters.`);
      }
      const names = [
        entry.name,
        entry.label,
        entry.alias,
        ...(Array.isArray(entry.aliases) ? entry.aliases : []),
      ]
        .filter((name): name is string => typeof name === "string" && name.trim() !== "")
        .map((name) => name.trim());
      const label = cleanLabel(names[0] ?? id);
      devices.push({
        id,
        label,
        aliases: [...new Set(names.slice(1))].filter((name) => name !== label),
        key,
      });
    }
    if (devices.length === 0) throw new RequestError("This devices.json has no devices.");
    for (const device of devices) await this.#store(device.id, device.label, device.aliases, device.key);
    return devices.map((device) => device.id);
  }

  async remove(deviceId: string): Promise<void> {
    if (!this.#rows.has(deviceId)) throw new RequestError("This device was already removed.");
    this.#rows.delete(deviceId);
    this.#keys.delete(deviceId);
    this.#heard.delete(deviceId);
    this.#db.removeEspDevice(deviceId);
    this.#link.setDevices(this.#keys);
    await this.#secrets.delete(keySecret(deviceId));
    this.#listener.removed(deviceId);
    this.#listener.changed();
  }

  rename(params: { deviceId: string; label: string; aliases?: string[] }): void {
    const row = this.#require(params.deviceId);
    row.label = cleanLabel(params.label);
    if (params.aliases !== undefined) row.aliases = [...new Set(params.aliases.map((alias) => alias.trim()))];
    this.#db.saveEspDevice(row);
    this.#listener.renamed(row.id);
    this.#listener.changed();
  }

  /** One command from the app: the owner asked for it directly, so no approval; the firmware's list still applies. */
  async command(deviceId: string, cmd: string): Promise<Record<string, unknown>> {
    this.#require(deviceId);
    const line = cmd.trim();
    if (!isAllowedCommand(line)) throw new RequestError(`The device does not accept "${line}".`);
    try {
      return await this.#link.request(deviceId, { type: "cmd", cmd: line }, COMMAND_TIMEOUT_MS);
    } catch (error) {
      throw new RequestError(errorText(error));
    }
  }

  // Agents and channels.

  /** The devices for an agent's device_* tools. */
  access(): DeviceAccess {
    return {
      list: () =>
        [...this.#rows.values()].map(
          (row): DeviceListing => ({
            id: row.id,
            label: row.label,
            aliases: row.aliases,
            online: row.online,
            ...(row.lastSeenAt ? { lastSeen: row.lastSeenAt } : {}),
            ...(row.info?.firmware ? { firmware: row.info.firmware } : {}),
          }),
        ),
      request: (deviceId: string, message: DeviceMessage, timeoutMs?: number) =>
        this.#link.request(deviceId, message, timeoutMs),
    };
  }

  /** The device a chat is about, if it is a device's chat. */
  deviceOfChat(chatId: string): EspDeviceRow | undefined {
    for (const row of this.#rows.values()) if (row.chatId === chatId) return row;
    return undefined;
  }

  setChat(deviceId: string, chatId: string): void {
    const row = this.#require(deviceId);
    row.chatId = chatId;
    this.#db.saveEspDevice(row);
    this.#listener.changed();
  }

  /** What a device's chat tells its agent about the device. */
  chatContext(deviceId: string): string {
    const row = this.#require(deviceId);
    const names = row.aliases.length > 0 ? `, also called ${row.aliases.join(", ")}` : "";
    return [
      `This chat belongs to the ESP device "${row.label}" (id ${row.id}${names}). The user writes here, often from the device's Telegram topic, about this device.`,
      "Use the device_* tools with this device unless the user names another one. What the device did meanwhile (online, offline, USB) arrives as notes in front of the user's messages.",
    ].join("\n");
  }

  telegramTopic(deviceId: string): TelegramTopic | undefined {
    return this.#rows.get(deviceId)?.topics.telegram;
  }

  setTelegramTopic(deviceId: string, topic: TelegramTopic | undefined): void {
    const row = this.#rows.get(deviceId);
    if (!row) return;
    if (topic) row.topics = { ...row.topics, telegram: topic };
    else delete row.topics.telegram;
    this.#db.saveEspDevice(row);
    this.#listener.changed();
  }

  // Inside.

  #require(deviceId: string): EspDeviceRow {
    const row = this.#rows.get(deviceId);
    if (!row) throw new RequestError("This device no longer exists.");
    return row;
  }

  /** Puts the key in the credential store first: a row without a key could not be reached anyway. */
  async #store(id: string, label: string, aliases: string[], key: Buffer): Promise<void> {
    try {
      await this.#secrets.set(keySecret(id), key.toString("hex"));
    } catch (error) {
      throw new RequestError(`The credential store refused the key of ${id}: ${errorText(error)}`);
    }
    const existing = this.#rows.get(id);
    const row: EspDeviceRow = existing
      ? { ...existing, label, aliases }
      : { id, label, aliases, createdAt: new Date().toISOString(), online: false, topics: {} };
    this.#rows.set(id, row);
    this.#keys.set(id, key);
    this.#db.saveEspDevice(row);
    this.#link.setDevices(this.#keys);
    if (existing) this.#listener.renamed(id);
    else this.#listener.added(id);
    this.#listener.changed();
  }

  /** Any authenticated message: the device is alive. Coming back is told as `online` unless the board says so itself. */
  #seen(deviceId: string, body: Record<string, unknown>): void {
    const row = this.#rows.get(deviceId);
    if (!row) return;
    const now = Date.now();
    const wasOnline = row.online;
    const last = row.lastSeenAt === undefined ? 0 : Date.parse(row.lastSeenAt);
    this.#heard.set(deviceId, now);
    row.online = true;
    if (body.type === "event") row.info = infoOf(body, row.info);
    if (!wasOnline || body.type === "event" || now - last >= SEEN_EVERY_MS) {
      row.lastSeenAt = new Date(now).toISOString();
      this.#db.saveEspDevice(row);
    }
    if (wasOnline) return;
    this.#listener.changed();
    if (body.type === "event" && body.event === "online") return;
    const { firmware: fw, ssid, rssi, ip } = row.info ?? {};
    const data = Object.fromEntries(
      Object.entries({ fw, ssid, rssi, ip }).filter(([, value]) => value !== undefined),
    );
    this.#listener.event(deviceId, {
      name: "online",
      at: new Date(now).toISOString(),
      data: { ...data, returned: true },
    });
  }

  #event(deviceId: string, body: Record<string, unknown>): void {
    if (!this.#rows.has(deviceId)) return;
    const { type: _type, seq: _seq, t: _t, event, ...data } = body;
    this.#listener.event(deviceId, { name: String(event ?? "event"), at: new Date().toISOString(), data });
    if (event === "online" || event === "heartbeat") this.#listener.changed();
  }

  /** The watchdog: a device silent for too long goes offline, once. */
  #check(now = Date.now()): void {
    const limit = this.#options.offlineAfterMs ?? OFFLINE_AFTER_MS;
    for (const row of this.#rows.values()) {
      if (!row.online) continue;
      const silentMs = now - (this.#heard.get(row.id) ?? 0);
      if (silentMs <= limit) continue;
      row.online = false;
      this.#db.saveEspDevice(row);
      this.#listener.event(row.id, { name: "offline", at: new Date(now).toISOString(), data: { silentMs } });
      this.#listener.changed();
    }
  }
}
