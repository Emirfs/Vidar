/**
 * ESP devices (ADR 0017): boards anywhere on the internet that reach cockpit through public MQTT brokers
 * with end-to-end encrypted envelopes (device protocol v1, docs/devices/protocol-v1.md). Not the devices
 * paired for remote access (`remote.ts`). Clients see a device's name, liveness and what its firmware
 * reported, never its key. Only the owner sees and controls devices.
 */
import { z } from "zod";
import { request } from "./request.ts";

/** What the board said about itself in its last `online` or `heartbeat` event. */
export const DeviceInfo = z.object({
  firmware: z.string().optional(),
  ssid: z.string().optional(),
  rssi: z.number().optional(),
  ip: z.string().optional(),
  uptimeMs: z.number().optional(),
});
export type DeviceInfo = z.infer<typeof DeviceInfo>;

export const DeviceSummary = z.object({
  /** The board's id: its MQTT topics are `fieldai/<id>/up|down`. */
  id: z.string(),
  label: z.string(),
  /** Other names the agent and the user may call it by. */
  aliases: z.array(z.string()),
  createdAt: z.iso.datetime(),
  /** An authenticated message from it arrived within the last 150 s. */
  online: z.boolean(),
  lastSeen: z.iso.datetime().optional(),
  info: DeviceInfo.optional(),
  /** The cockpit chat that talks about this device (its Telegram topic's chat), once there is one. */
  chatId: z.string().optional(),
  /** It has its own topic in the paired Telegram chat. */
  telegramTopic: z.boolean(),
});
export type DeviceSummary = z.infer<typeof DeviceSummary>;

/** One MQTT broker connection: connected only while at least one device is configured. */
export const DeviceBrokerView = z.object({
  host: z.string(),
  port: z.number().int(),
  state: z.enum(["connecting", "connected", "closed"]),
  error: z.string().optional(),
});
export type DeviceBrokerView = z.infer<typeof DeviceBrokerView>;

export const DevicesView = z.object({
  /** Ordered by label. Empty for everyone but the owner. */
  list: z.array(DeviceSummary),
  brokers: z.array(DeviceBrokerView),
});
export type DevicesView = z.infer<typeof DevicesView>;

/**
 * Something a device did: `online`, `heartbeat`, `usb_host` (or a newer firmware's event) from the board,
 * `offline` from cockpit's watchdog when it stayed silent for 150 s. `data` is the event's fields as the
 * board sent them (firmware, Wi-Fi, uptime, reset causes, …).
 */
export const DeviceEvent = z.object({
  name: z.string(),
  at: z.iso.datetime(),
  data: z.record(z.string(), z.unknown()),
});
export type DeviceEvent = z.infer<typeof DeviceEvent>;

/** Adds a device with its 32-byte key (64 hex); the key goes to the OS credential store only. */
export const DeviceAdd = request("device_add", {
  deviceId: z.string().trim().min(1),
  label: z.string().trim().min(1),
  keyHex: z.string().trim(),
});
/**
 * Adds every device of a field-device `devices.json` on the service's computer; keys go straight to the
 * credential store. The ack's `deviceIds` lists them. Only from the computer's own app.
 */
export const DeviceImport = request("device_import", { path: z.string().trim().min(1) });
/**
 * Adds a device with a new random key, to flash into a new board. The ack's `createdId` is its id (a new
 * `fa-xxxxxxxx` unless given) and `deviceKey` the key, shown this once.
 */
export const DeviceGenerate = request("device_generate", {
  deviceId: z.string().trim().min(1).optional(),
  label: z.string().trim().min(1),
});
/** Forgets a device and deletes its key. Its Telegram topic and chat stay. */
export const DeviceRemove = request("device_remove", { deviceId: z.string() });
export const DeviceRename = request("device_rename", {
  deviceId: z.string(),
  label: z.string().trim().min(1),
  aliases: z.array(z.string().trim().min(1)).optional(),
});
/** Sends one command from the firmware's allowed list; the ack's `reply` is what the board answered. */
export const DeviceCommand = request("device_command", { deviceId: z.string(), cmd: z.string().min(1) });
/**
 * The device's own chat (the one its Telegram topic talks to): the existing one, or a new empty one with the
 * model of the latest chat. The ack's `createdId` is the chat.
 */
export const DeviceChat = request("device_chat", { deviceId: z.string() });

/** A device event, sent to the owner's clients as it happens. */
export const DeviceEventMessage = z.object({
  type: z.literal("device_event"),
  deviceId: z.string(),
  event: DeviceEvent,
});
