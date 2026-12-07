/**
 * ESP devices (ADR 0017): boards anywhere on the internet that Vidar reads and controls through public
 * MQTT brokers, speaking device protocol v1 (the device firmware's wire protocol, so existing boards need no new
 * firmware). Not the phones and PCs paired for remote access, which are `Devices` in devices.ts.
 *
 * `DeviceManager` keeps the registry (`esp_devices`), each device's 32-byte key in the OS credential store
 * under `device:<id>` (never in the database, a frame or a log), and one `DeviceLink` that connects only
 * while at least one device exists. A device is online while an authenticated message from it arrived
 * within the last 150 s (boards send a heartbeat every 60 s); a watchdog notices the silence.
 *
 * Beyond command lines the owner reaches everything the firmware's own host tools do: a full status read,
 * the OLED, Wi-Fi, the arm, camera photos (saved under `<data>/devices/<id>/camera`) and firmware updates
 * of the ESP, the STM app and the STM bootloader (`@vidar/devices` updates), one at a time per device,
 * from signed releases or images signed with the imported firmware signing key (credential store
 * `firmware:signing`, never returned).
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  BOARDS,
  type BoardKind,
  type BoardProfile,
  type Broker,
  type BrokerStatus,
  boardOf,
  CAMERA_RESOLUTIONS,
  checkStmAppImage,
  DeviceLink,
  type DeviceMessage,
  displayLine,
  FAULTS,
  type FirmwareManifest,
  faultTitle,
  isAllowedCommand,
  parseKey,
  parseManifest,
  pushEspFirmware,
  pushStmApp,
  SeqClock,
  type SnapshotOptions,
  type StmImage,
  signingKey,
  signManifest,
  snapshot,
  UpdateError,
  type UpdateProgress,
  updateStmBootloader,
} from "@vidar/devices";
import type { DeviceAccess, DeviceListing } from "@vidar/harness";
import type { SecretStore } from "@vidar/llm";
import type {
  DeviceEvent,
  DeviceFault,
  DeviceInfo,
  DeviceJob,
  DevicePhoto,
  DeviceRequestMessage,
  DeviceSummary,
  DevicesView,
  FirmwareKind,
  FirmwareRelease,
  UsbView,
} from "@vidar/protocol";
import type { EspDeviceRow, ServiceDatabase, TelegramTopic } from "./db.ts";
import { errorText } from "./gateway.ts";
import { RequestError } from "./runs.ts";

/** Name of a device's key in the OS credential store. */
export const keySecret = (deviceId: string) => `device:${deviceId}`;
/** The firmware signing key (ECDSA P-256 PEM) in the credential store; a device id cannot contain ":". */
export const SIGNING_SECRET = "firmware:signing";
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
  /** Firmware update pacing; tests make it fast. */
  updateTiming?: Partial<import("@vidar/devices").UpdateTiming>;
  cameraQuietMs?: number;
}

/** Each kind of firmware as the owner reads it. */
const KIND_TITLE: Record<FirmwareKind, string> = {
  esp: "ESP firmware",
  stm: "STM app",
  "stm-boot": "STM bootloader",
};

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
    case "firmware": {
      const what = `${KIND_TITLE[data.kind as FirmwareKind] ?? "Firmware"} ${String(data.version ?? "")}`;
      if (data.ok === true) return `✅ ${label}: ${what} is installed and confirmed.`;
      const restored = data.restored ? ` The last good one (${String(data.restored)}) went back.` : "";
      const swd = data.manualSwdRequired ? " It needs a cable (SWD) to recover." : "";
      return `❌ ${label}: ${what} failed at ${String(data.stage ?? "?")}: ${String(data.error ?? "")}${restored}${swd}`;
    }
    case "fault": {
      const fault = record(data.fault);
      const code = String(fault.code ?? "?");
      const title = faultTitle(code, text(fault.name));
      if (fault.active === false) return `✅ ${label}: ${code} cleared (${title}).`;
      const detail = text(fault.detail) ? ` (${String(fault.detail)})` : "";
      const hint = FAULTS[code]?.hint;
      return `⚠️ ${label}: ${code} ${title}${detail}.${hint ? ` ${hint}` : ""}`;
    }
    case "stm_recovery": {
      const result = record(data.result);
      const seconds = Math.round(Number(result.ms ?? 0) / 1000);
      if (result.ok === true)
        return `🔧 ${label}: the ESP put the last good STM app ${String(result.version ?? "")} back by itself (${seconds} s).`;
      return `❌ ${label}: the ESP could not put the last good STM app back, at ${String(result.step ?? "?")}: ${String(result.error ?? "")}.`;
    }
    case "stm_restarted": {
      const by = data.by === "esp_nrst" ? ", the ESP reset it" : "";
      return `↻ ${label}: the STM app ${String(data.version ?? "")} restarted (${String(data.cause ?? "unknown")}${by}).`;
    }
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
    throw new RequestError("A device id is 1-32 letters, digits, - or _ (e.g. fa-xxxxxxxx).");
  return clean;
}

function keyOf(hex: string): Buffer {
  try {
    return parseKey(hex);
  } catch {
    throw new RequestError("A device key is 64 hex characters (32 bytes).");
  }
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** One fault as the box sent it (a `fault` event's object, or STATUS's full list), with its `since` as a time. */
function faultOf(raw: Record<string, unknown>, now: number, previous?: DeviceFault): DeviceFault {
  const code = String(raw.code ?? "");
  // The box's own age of the fault wins; a bare code (heartbeat) keeps what was known.
  const sinceS = number(raw.since_s);
  const since =
    sinceS !== undefined
      ? new Date(now - sinceS * 1000).toISOString()
      : (previous?.since ?? new Date(now).toISOString());
  const count = number(raw.count) ?? previous?.count;
  const detail = text(raw.detail) ?? previous?.detail;
  return {
    code,
    name: text(raw.name) ?? previous?.name ?? FAULTS[code]?.name ?? code,
    since,
    ...(count === undefined ? {} : { count }),
    ...(detail === undefined ? {} : { detail }),
  };
}

/**
 * The active faults after a message: `online`/`heartbeat` carry just the codes (details are kept from the
 * `fault` events), a `fault` event raises or clears one, STATUS carries them in full.
 */
function faultsOf(
  body: Record<string, unknown>,
  previous: DeviceFault[] | undefined,
  now: number,
): DeviceFault[] | undefined {
  const known = new Map((previous ?? []).map((f) => [f.code, f]));
  if (body.event === "fault") {
    const raw = record(body.fault);
    const code = text(raw.code);
    if (!code) return previous;
    if (raw.active === false) known.delete(code);
    else known.set(code, faultOf(raw, now, known.get(code)));
    return [...known.values()].sort((a, b) => a.code.localeCompare(b.code));
  }
  if (!Array.isArray(body.faults)) return previous;
  return body.faults
    .map((item) => (typeof item === "string" ? { code: item } : record(item)))
    .filter((raw) => typeof raw.code === "string")
    .map((raw) => faultOf(raw, now, known.get(String(raw.code))))
    .sort((a, b) => a.code.localeCompare(b.code));
}
const number = (value: unknown) => (typeof value === "number" ? value : undefined);
const bool = (value: unknown) => (typeof value === "boolean" ? value : undefined);

/** What the board reported about itself, from an event body. */
function infoOf(body: Record<string, unknown>, previous: DeviceInfo | undefined): DeviceInfo {
  const info: DeviceInfo = { ...previous };
  const fields: [keyof DeviceInfo, unknown][] = [
    ["firmware", text(body.fw)],
    ["ssid", text(body.ssid)],
    ["rssi", number(body.rssi)],
    ["ip", text(body.ip)],
    ["uptimeMs", number(body.uptime_ms)],
    ["bootCount", number(body.boot_count)],
    ["romReset", number(body.rom_reset)],
    ["idfReset", number(body.idf_reset)],
    ["usbHost", bool(body.usb_host)],
    ["pendingVerify", bool(body.pending_verify)],
  ];
  for (const [key, value] of fields) if (value !== undefined) Object.assign(info, { [key]: value });
  if (body.event === "usb_host" && typeof body.connected === "boolean") info.usbHost = body.connected;
  const faults = faultsOf(body, previous?.faults, Date.now());
  if (faults) info.faults = faults;
  if (typeof body.stm === "object" && body.stm !== null) info.stm = record(body.stm);
  // `rolled_back` is in an online event only while there is one to tell.
  if (body.event === "online") {
    if (typeof body.rolled_back === "string" && body.rolled_back) info.rolledBack = body.rolled_back;
    else delete info.rolledBack;
  }
  return info;
}

/** The facts a status read adds to what the events said. */
function infoOfStatus(esp: Record<string, unknown>, previous: DeviceInfo | undefined): DeviceInfo {
  const info: DeviceInfo = { ...previous };
  const ota = (typeof esp.ota === "object" && esp.ota !== null ? esp.ota : {}) as Record<string, unknown>;
  const fields: [keyof DeviceInfo, unknown][] = [
    ["firmware", text(esp.version)],
    ["ssid", esp.ssid === "" ? undefined : text(esp.ssid)],
    ["rssi", esp.rssi === 0 ? undefined : number(esp.rssi)],
    ["uptimeMs", number(esp.uptime_ms)],
    ["pendingVerify", bool(ota.pending_verify)],
  ];
  for (const [key, value] of fields) if (value !== undefined) Object.assign(info, { [key]: value });
  if (!info.board && esp.role === "arm") info.board = "arm";
  const faults = faultsOf(esp, previous?.faults, Date.now());
  if (faults) info.faults = faults;
  if (typeof esp.stm === "object" && esp.stm !== null) info.stm = record(esp.stm);
  return info;
}

/** How long a request may take on the board (an arm scan pings up to 253 ids, a Wi-Fi scan takes seconds). */
function requestTimeout(message: DeviceRequestMessage): number {
  if (message.type === "arm" && message.op === "scan") return 30_000;
  if (message.type === "wifi" && message.op === "scan") return 20_000;
  if (message.type === "stm_watch" && message.op === "restore") return 120_000;
  // A press reads up to 16 pages of the STM's frame ring before it answers.
  if (message.type === "label" && message.op === "press") return 20_000;
  return COMMAND_TIMEOUT_MS;
}

/** The firmware target a kind of update needs on this board. */
function targetOf(board: BoardProfile, kind: FirmwareKind): string | undefined {
  if (kind === "esp") return board.espTarget;
  return kind === "stm" ? board.appTarget : board.bootTarget;
}

const kindOfTarget = (target: string): FirmwareKind =>
  target.startsWith("stm-boot-") ? "stm-boot" : target.startsWith("stm-") ? "stm" : "esp";

const stamp = (at = new Date()) => at.toISOString().replace(/[:.]/g, "-");

interface Settings {
  lastSeq?: number;
  releasesDir?: string;
}

interface RunningJob {
  job: DeviceJob;
  controller: AbortController;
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
  /** When Vidar last told a box its STM board (#ensureBoard). */
  readonly #boardTold = new Map<string, number>();
  readonly #jobs = new Map<string, RunningJob>();
  readonly #dataDir: string;
  #settings: Settings;
  #signingKey = false;
  #brokers: BrokerStatus[] = [];
  #watchdog: ReturnType<typeof setInterval> | undefined;

  constructor(deps: {
    db: ServiceDatabase;
    secrets: SecretStore;
    listener: DeviceListener;
    /** Vidar's data folder: photos, backups and the last good STM app go under `devices/<id>`. */
    dataDir: string;
    options?: DeviceManagerOptions;
  }) {
    this.#db = deps.db;
    this.#secrets = deps.secrets;
    this.#listener = deps.listener;
    this.#dataDir = deps.dataDir;
    this.#options = deps.options ?? {};
    for (const row of this.#db.listEspDevices()) {
      this.#rows.set(row.id, row);
      if (row.lastSeenAt) this.#heard.set(row.id, Date.parse(row.lastSeenAt));
    }
    const stored = (this.#db.getGatewayConfig(SETTINGS_ID) ?? {}) as Record<string, unknown>;
    this.#settings = {
      ...(typeof stored.lastSeq === "number" ? { lastSeq: stored.lastSeq } : {}),
      ...(typeof stored.releasesDir === "string" ? { releasesDir: stored.releasesDir } : {}),
    };
    const clock = new SeqClock(this.#settings.lastSeq ?? 0, (lastSeq) => this.#saveSettings({ lastSeq }));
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
    try {
      this.#signingKey = (await this.#secrets.get(SIGNING_SECRET)) !== null;
    } catch {
      this.#signingKey = false;
    }
    const every = this.#options.watchdogMs ?? WATCHDOG_MS;
    this.#watchdog = setInterval(() => this.#check(), every);
  }

  stop(): void {
    clearInterval(this.#watchdog);
    for (const running of this.#jobs.values()) running.controller.abort();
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

  /** Where a device's photos go: its home's `camera` (ADR 0035, set in server.ts), else the data folder. */
  cameraFolder: (deviceId: string) => string | undefined = () => undefined;

  /** The serial ports of this computer (ADR 0035 phase 3, set in server.ts). */
  usbView: () => UsbView | undefined = () => undefined;

  /**
   * The agent, notebook, card and home fields of a device summary; the device agents fill them in
   * (server.ts). Until then each device's agent is off with nothing written.
   */
  agentFields: (
    deviceId: string,
  ) => Pick<
    DeviceSummary,
    "agent" | "notesRevision" | "protocolCards" | "cardsRevision" | "home" | "port" | "serialOpen" | "cameras"
  > = () => ({
    agent: { enabled: false, paused: false, state: "off", pending: 0 },
    notesRevision: 0,
    protocolCards: 0,
    cardsRevision: 0,
  });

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
            ...(this.#jobs.has(row.id) ? { job: { ...(this.#jobs.get(row.id) as RunningJob).job } } : {}),
            ...this.agentFields(row.id),
          }),
        ),
      brokers: this.#brokers.map(({ host, port, state, error }) => ({
        host,
        port,
        state,
        ...(error === undefined ? {} : { error }),
      })),
      signingKey: this.#signingKey,
      ...((usb) => (usb ? { usb } : {}))(this.usbView()),
      ...(this.#settings.releasesDir ? { releasesDir: this.#settings.releasesDir } : {}),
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
   * Adds or updates every device of a `devices.json` (`{ "<id>": { "key", "label", "name",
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
    const devices: { id: string; label: string; aliases: string[]; key: Buffer; board?: BoardKind }[] = [];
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
      const board = boardOf(entry);
      devices.push({
        id,
        label,
        aliases: [...new Set(names.slice(1))].filter((name) => name !== label),
        key,
        ...(board ? { board } : {}),
      });
    }
    if (devices.length === 0) throw new RequestError("This devices.json has no devices.");
    for (const device of devices) {
      await this.#store(device.id, device.label, device.aliases, device.key);
      const row = this.#rows.get(device.id);
      if (row && device.board) {
        row.info = { ...row.info, board: device.board };
        this.#db.saveEspDevice(row);
      }
    }
    // A device project may keep its signed releases next to devices.json.
    const releases = join(dirname(file), "fw_releases");
    if (!this.#settings.releasesDir && existsSync(releases)) this.#saveSettings({ releasesDir: releases });
    this.#listener.changed();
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

  rename(params: { deviceId: string; label: string; aliases?: string[]; board?: BoardKind | null }): void {
    const row = this.#require(params.deviceId);
    row.label = cleanLabel(params.label);
    if (params.aliases !== undefined) row.aliases = [...new Set(params.aliases.map((alias) => alias.trim()))];
    if (params.board === null && row.info) delete row.info.board;
    else if (params.board) row.info = { ...row.info, board: params.board };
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

  /** Reads `STATUS` and, on a board with an STM32, `STM STATUS`, and keeps both as the device's status. */
  async refresh(deviceId: string): Promise<{ esp: Record<string, unknown>; stm?: Record<string, unknown> }> {
    const row = this.#require(deviceId);
    let esp: Record<string, unknown>;
    try {
      esp = await this.#link.request(deviceId, { type: "cmd", cmd: "STATUS" }, COMMAND_TIMEOUT_MS);
    } catch (error) {
      throw new RequestError(errorText(error));
    }
    let stm: Record<string, unknown> | undefined;
    let stmError: string | undefined;
    if (row.info?.board !== "arm" && esp.role !== "arm") {
      try {
        stm = await this.#link.request(deviceId, { type: "cmd", cmd: "STM STATUS" }, COMMAND_TIMEOUT_MS);
        if (stm.kind === "error") {
          stmError = String(stm.error ?? "error");
          stm = undefined;
        }
      } catch (error) {
        stmError = errorText(error);
      }
    }
    row.info = {
      ...infoOfStatus(esp, row.info),
      status: {
        at: new Date().toISOString(),
        esp,
        ...(stm ? { stm } : {}),
        ...(stmError ? { stmError } : {}),
      },
    };
    this.#db.saveEspDevice(row);
    this.#listener.changed();
    return { esp, ...(stm ? { stm } : {}) };
  }

  /** One of the requests besides command lines (the OLED, Wi-Fi, the arm, …), from the owner directly. */
  async request(deviceId: string, message: DeviceRequestMessage): Promise<Record<string, unknown>> {
    this.#require(deviceId);
    const sent: DeviceMessage =
      message.type === "display" ? { ...message, lines: message.lines.map(displayLine) } : { ...message };
    try {
      return await this.#link.request(deviceId, sent, requestTimeout(message));
    } catch (error) {
      throw new RequestError(errorText(error));
    }
  }

  /** A photo from the arm box's camera, saved under `<data>/devices/<id>/camera`. */
  async camera(deviceId: string, options: SnapshotOptions = {}): Promise<DevicePhoto> {
    this.#require(deviceId);
    let photo: Awaited<ReturnType<typeof snapshot>>;
    try {
      photo = await snapshot(this.#link.channel(deviceId), {
        ...options,
        ...(this.#options.cameraQuietMs === undefined ? {} : { quietMs: this.#options.cameraQuietMs }),
      });
    } catch (error) {
      throw new RequestError(errorText(error));
    }
    const at = new Date();
    const folder = this.cameraFolder(deviceId) ?? join(this.#dataDir, "devices", deviceId, "camera");
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `${stamp(at)}.jpg`);
    writeFileSync(path, photo.jpeg);
    return {
      dataUrl: `data:image/jpeg;base64,${Buffer.from(photo.jpeg).toString("base64")}`,
      path,
      width: photo.width,
      height: photo.height,
      size: photo.size,
      sha256: photo.sha256,
      at: at.toISOString(),
    };
  }

  // Firmware.

  /** The releases folder and the signing key; both only from the computer's own app. */
  async firmwareSettings(params: {
    releasesDir?: string;
    signingKeyPath?: string;
    removeSigningKey?: boolean;
  }): Promise<void> {
    if (params.releasesDir !== undefined) {
      const dir = params.releasesDir.trim();
      if (dir && !(existsSync(dir) && statSync(dir).isDirectory()))
        throw new RequestError(`There is no folder at ${dir}.`);
      this.#saveSettings({ releasesDir: dir || undefined });
    }
    if (params.signingKeyPath !== undefined) {
      let pem: string;
      try {
        pem = readFileSync(params.signingKeyPath, "utf8");
      } catch {
        throw new RequestError(`There is no readable file at ${params.signingKeyPath}.`);
      }
      try {
        signingKey(pem);
      } catch (error) {
        throw new RequestError(errorText(error));
      }
      await this.#secrets.set(SIGNING_SECRET, pem);
      this.#signingKey = true;
    }
    if (params.removeSigningKey) {
      await this.#secrets.delete(SIGNING_SECRET);
      this.#signingKey = false;
    }
    this.#listener.changed();
  }

  /** Signed releases in the releases folder whose target this device's board takes. */
  releases(deviceId: string): FirmwareRelease[] {
    const row = this.#require(deviceId);
    const dir = this.#settings.releasesDir;
    if (!dir || !existsSync(dir)) return [];
    const board = row.info?.board ? BOARDS[row.info.board] : undefined;
    const targets = board
      ? (["esp", "stm", "stm-boot"] as const).map((kind) => targetOf(board, kind)).filter(Boolean)
      : undefined;
    const out: FirmwareRelease[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".manifest.json")) continue;
      const image = join(dir, name.replace(/\.manifest\.json$/, ".bin"));
      try {
        const manifest = JSON.parse(readFileSync(join(dir, name), "utf8")) as Partial<FirmwareManifest>;
        if (typeof manifest.target !== "string" || typeof manifest.version !== "string") continue;
        if (targets && !targets.includes(manifest.target)) continue;
        if (!existsSync(image)) continue;
        out.push({
          kind: kindOfTarget(manifest.target),
          target: manifest.target,
          version: manifest.version,
          size: Number(manifest.size ?? 0),
          path: image,
        });
      } catch {
        // Not a manifest: skipped.
      }
    }
    const order = (version: string) =>
      version
        .split(/[.-]/)
        .map((part) => part.padStart(6, "0"))
        .join(".");
    return out.sort(
      (a, b) => a.target.localeCompare(b.target) || order(b.version).localeCompare(order(a.version)),
    );
  }

  /** Starts a firmware update; it runs on, its progress is the device's `job`. */
  async firmware(params: {
    deviceId: string;
    kind: FirmwareKind;
    path: string;
    version?: string;
  }): Promise<void> {
    const row = this.#require(params.deviceId);
    const running = this.#jobs.get(row.id);
    if (running?.job.state === "running")
      throw new RequestError(
        `${row.label} is already updating (${running.job.target} ${running.job.version}).`,
      );
    if (!row.info?.board)
      throw new RequestError(`Say which board ${row.label} is first (Rename): its firmware depends on it.`);
    const board = BOARDS[row.info.board];
    const target = targetOf(board, params.kind);
    if (!target) throw new RequestError(`A ${board.title} box has no ${KIND_TITLE[params.kind]} to update.`);
    let image: Uint8Array;
    try {
      image = readFileSync(params.path);
    } catch {
      throw new RequestError(`There is no readable image at ${params.path}.`);
    }
    const pem = (await this.#secrets.get(SIGNING_SECRET).catch(() => null)) ?? undefined;
    if (params.kind === "stm-boot" && !pem)
      throw new RequestError(
        "A bootloader update needs the firmware signing key: the backup may have to be signed and put back.",
      );
    try {
      if (params.kind === "stm") image = checkStmAppImage(image);
    } catch (error) {
      throw new RequestError(errorText(error));
    }
    let manifest: FirmwareManifest | undefined;
    const manifestPath = `${params.path.replace(/\.bin$/i, "")}.manifest.json`;
    if (params.kind !== "stm-boot" && existsSync(manifestPath)) {
      try {
        manifest = parseManifest(JSON.parse(readFileSync(manifestPath, "utf8")), image);
      } catch (error) {
        throw new RequestError(`${basename(manifestPath)}: ${errorText(error)}`);
      }
      if (params.version && params.version !== manifest.version)
        throw new RequestError(`The manifest says version ${manifest.version}, not ${params.version}.`);
    } else if (params.kind !== "stm-boot") {
      if (!pem)
        throw new RequestError("This image has no .manifest.json beside it and no signing key is set up.");
      if (!params.version) throw new RequestError("Give the image's version: Vidar signs it with it.");
      try {
        manifest = signManifest(pem, target, params.version, image);
      } catch (error) {
        throw new RequestError(errorText(error));
      }
    }
    if (manifest && manifest.target !== target)
      throw new RequestError(`This image is for ${manifest.target}; ${row.label} takes ${target}.`);
    // An STM app carries its own version string, as the host tools check: its health check looks for it.
    if (params.kind === "stm" && manifest && !Buffer.from(image).includes(Buffer.from(manifest.version)))
      throw new RequestError(`The version ${manifest.version} is not inside the image.`);
    const job: DeviceJob = {
      kind: params.kind,
      target,
      version: manifest?.version ?? params.version ?? basename(params.path),
      state: "running",
      stage: "begin",
      startedAt: new Date().toISOString(),
    };
    const controller = new AbortController();
    this.#jobs.set(row.id, { job, controller });
    this.#listener.changed();
    void this.#runJob(row, board, job, controller.signal, image, manifest, pem);
  }

  cancelFirmware(deviceId: string): void {
    const running = this.#jobs.get(deviceId);
    if (running?.job.state !== "running") throw new RequestError("No update is running on this device.");
    running.controller.abort();
  }

  async #runJob(
    row: EspDeviceRow,
    board: BoardProfile,
    job: DeviceJob,
    signal: AbortSignal,
    image: Uint8Array,
    manifest: FirmwareManifest | undefined,
    pem: string | undefined,
  ): Promise<void> {
    let last = 0;
    const progress = (step: UpdateProgress) => {
      job.stage = step.stage;
      if (step.done === undefined) delete job.done;
      else job.done = step.done;
      if (step.total === undefined) delete job.total;
      else job.total = step.total;
      if (step.note === undefined) delete job.note;
      else job.note = step.note;
      // A state frame at most every 400 ms while bytes flow.
      const now = Date.now();
      if (step.done === undefined || now - last >= 400) {
        last = now;
        this.#listener.changed();
      }
    };
    const options = {
      progress,
      signal,
      ...(this.#options.updateTiming ? { timing: this.#options.updateTiming } : {}),
    };
    const channel = this.#link.channel(row.id);
    const folder = join(this.#dataDir, "devices", row.id);
    let detail: Record<string, unknown> = {};
    try {
      if (job.kind === "esp" && manifest) await pushEspFirmware(channel, image, manifest, options);
      else if (job.kind === "stm" && manifest) {
        const release = { image, manifest };
        const good = this.#goodStm(row.id, job.target);
        await pushStmApp(channel, board, release, { ...options, ...(good ? { good } : {}) });
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, "stm-good.bin"), image);
        writeFileSync(join(folder, "stm-good.manifest.json"), JSON.stringify(manifest, null, 1));
      } else if (job.kind === "stm-boot" && pem) {
        const result = await updateStmBootloader(channel, board, image, {
          ...options,
          sign: (target, version, data) => signManifest(pem, target, version, data),
          backup: (data, info) => {
            mkdirSync(folder, { recursive: true });
            const name = `stm-boot-backup-${stamp()}`;
            writeFileSync(join(folder, `${name}.bin`), data);
            writeFileSync(join(folder, `${name}.json`), JSON.stringify(info, null, 1));
          },
        });
        if (!result.changed) job.note = "This bootloader was already installed.";
      }
      job.state = "done";
      job.stage = "done";
    } catch (error) {
      job.state = "failed";
      job.error = errorText(error);
      if (error instanceof UpdateError) {
        job.stage = error.stage;
        detail = {
          ...(error.detail?.restored ? { restored: error.detail.restored } : {}),
          ...(error.detail?.restoreFailed ? { restoreFailed: error.detail.restoreFailed } : {}),
          ...(error.detail?.manualSwdRequired ? { manualSwdRequired: true } : {}),
        };
        if (Object.keys(detail).length > 0) job.detail = detail;
      }
    }
    job.finishedAt = new Date().toISOString();
    delete job.done;
    delete job.total;
    this.#listener.changed();
    this.#listener.event(row.id, {
      name: "firmware",
      at: job.finishedAt,
      data: {
        kind: job.kind,
        version: job.version,
        ok: job.state === "done",
        stage: job.stage,
        ...(job.error ? { error: job.error } : {}),
        ...detail,
      },
    });
  }

  /** The last STM app this device confirmed: Vidar's own copy, else the host tools' record in the releases folder. */
  #goodStm(deviceId: string, target: string): StmImage | undefined {
    const read = (bin: string, manifestFile: string): StmImage | undefined => {
      try {
        const image = readFileSync(bin);
        const manifest = parseManifest(JSON.parse(readFileSync(manifestFile, "utf8")), image);
        return manifest.target === target ? { image, manifest } : undefined;
      } catch {
        return undefined;
      }
    };
    const own = join(this.#dataDir, "devices", deviceId);
    const mine = read(join(own, "stm-good.bin"), join(own, "stm-good.manifest.json"));
    if (mine) return mine;
    const dir = this.#settings.releasesDir;
    if (!dir) return undefined;
    for (const name of [`${target}-good-${deviceId}.json`, `${target}-good.json`]) {
      try {
        const { version } = JSON.parse(readFileSync(join(dir, name), "utf8")) as { version?: unknown };
        if (typeof version !== "string") continue;
        const found = read(
          join(dir, `${target}-${version}.bin`),
          join(dir, `${target}-${version}.manifest.json`),
        );
        if (found) return found;
      } catch {
        // No record under this name.
      }
    }
    return undefined;
  }

  #saveSettings(change: Partial<Settings>): void {
    this.#settings = { ...this.#settings, ...change };
    if (this.#settings.releasesDir === undefined) delete this.#settings.releasesDir;
    this.#db.setGatewayConfig(SETTINGS_ID, this.#settings);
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
            ...(row.info?.board ? { board: row.info.board } : {}),
          }),
        ),
      request: (deviceId: string, message: DeviceMessage, timeoutMs?: number) =>
        this.#link.request(deviceId, message, timeoutMs),
      camera: async (deviceId, options) => {
        const resolution = CAMERA_RESOLUTIONS.find((known) => known === options.resolution);
        const { dataUrl: _image, ...photo } = await this.camera(deviceId, {
          ...(resolution ? { resolution } : {}),
          ...(options.quality === undefined ? {} : { quality: options.quality }),
        });
        return photo;
      },
      releases: (deviceId) => this.releases(deviceId),
      firmware: (params) => this.firmware(params),
      job: (deviceId) => this.#jobs.get(deviceId)?.job,
      // The agent passes an absolute path, so no home folder is needed to resolve it.
      import: (path) => this.import(path, homedir()),
      generate: (params) => this.generate(params),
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
    if (event === "online" || event === "heartbeat" || event === "fault") this.#listener.changed();
    if (event === "online" || event === "heartbeat") this.#ensureBoard(deviceId);
  }

  /**
   * ESP 0.7.0+ locks STM updates to its board and learns it from the STM's first answer. When the STM has not
   * answered yet (or never will, unpowered on a bench), Vidar tells the box its board from the device's board
   * kind, at most every 10 minutes; a box that already knows one is never overridden.
   */
  #ensureBoard(deviceId: string): void {
    const row = this.#rows.get(deviceId);
    const board = row?.info?.board;
    const stm = row?.info?.stm;
    if (!row || !board || board === "arm" || !stm || stm.board !== null) return;
    const last = this.#boardTold.get(deviceId) ?? 0;
    if (Date.now() - last < 10 * 60_000) return;
    this.#boardTold.set(deviceId, Date.now());
    this.#link
      .request(deviceId, { type: "stm_watch", op: "board", board }, COMMAND_TIMEOUT_MS)
      .then((reply) => {
        const facts = record(reply.stm);
        const current = this.#rows.get(deviceId);
        if (current?.info && Object.keys(facts).length > 0) {
          current.info = { ...current.info, stm: facts };
          this.#db.saveEspDevice(current);
          this.#listener.changed();
        }
      })
      .catch((error: unknown) => console.error(`Setting the board of ${deviceId} failed:`, errorText(error)));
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
