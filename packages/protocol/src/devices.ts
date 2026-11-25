/**
 * ESP devices (ADR 0017): boards anywhere on the internet that reach cockpit through public MQTT brokers
 * with end-to-end encrypted envelopes (device protocol v1, docs/devices/protocol-v1.md). Not the devices
 * paired for remote access (`remote.ts`). Clients see a device's name, liveness and what its firmware
 * reported, never its key. Only the owner sees and controls devices.
 */
import { z } from "zod";
import { request } from "./request.ts";

/**
 * The board behind a field box (field-device's `host/the board tool`): an STM32 app for LG, MHI or Toshiba
 * air conditioners or the Si4463 radio, or the arm and camera box. It decides the commands, the firmware
 * targets and the health check.
 */
export const BoardKind = z.enum(["lg", "mhi", "toshiba", "rf", "arm"]);
export type BoardKind = z.infer<typeof BoardKind>;

/** The last full status read (`STATUS` and `STM STATUS`), as the board answered. */
export const DeviceStatusSnapshot = z.object({
  at: z.iso.datetime(),
  esp: z.record(z.string(), z.unknown()),
  /** Absent on the arm box, which has no STM32. */
  stm: z.record(z.string(), z.unknown()).optional(),
  /** Why the STM32 did not answer (in its bootloader, timed out). */
  stmError: z.string().optional(),
});
export type DeviceStatusSnapshot = z.infer<typeof DeviceStatusSnapshot>;

/**
 * What the board said about itself in its last `online` or `heartbeat` event, its board kind (from the
 * imported devices.json or set by the owner) and the last status read.
 */
export const DeviceInfo = z.object({
  firmware: z.string().optional(),
  ssid: z.string().optional(),
  rssi: z.number().optional(),
  ip: z.string().optional(),
  uptimeMs: z.number().optional(),
  board: BoardKind.optional(),
  /** Boots since it was flashed, and why it last reset (ESP ROM and IDF reason codes). */
  bootCount: z.number().optional(),
  romReset: z.number().optional(),
  idfReset: z.number().optional(),
  /** A computer is on its USB port. */
  usbHost: z.boolean().optional(),
  /** A new ESP image runs but has not been confirmed yet. */
  pendingVerify: z.boolean().optional(),
  /** The image it rolled back from, as its last `online` said. */
  rolledBack: z.string().optional(),
  status: DeviceStatusSnapshot.optional(),
});
export type DeviceInfo = z.infer<typeof DeviceInfo>;

/** ESP firmware, the STM32 app, or the STM32's bootloader. */
export const FirmwareKind = z.enum(["esp", "stm", "stm-boot"]);
export type FirmwareKind = z.infer<typeof FirmwareKind>;

/** A firmware update running on a device, or the last one that ended (until the next starts). */
export const DeviceJob = z.object({
  kind: FirmwareKind,
  target: z.string(),
  version: z.string(),
  state: z.enum(["running", "done", "failed"]),
  /** begin, upload, reboot, confirm, enter, flash, health, backup, stage, check, protect, boot_test, restore */
  stage: z.string(),
  done: z.number().optional(),
  total: z.number().optional(),
  note: z.string().optional(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
  error: z.string().optional(),
  /** On failure: whether the last good image went back (`restored`) or the board needs a cable (`manualSwdRequired`). */
  detail: z.record(z.string(), z.unknown()).optional(),
});
export type DeviceJob = z.infer<typeof DeviceJob>;

/** A signed image with its `.manifest.json` in the releases folder. */
export const FirmwareRelease = z.object({
  kind: FirmwareKind,
  target: z.string(),
  version: z.string(),
  size: z.number().int(),
  path: z.string(),
});
export type FirmwareRelease = z.infer<typeof FirmwareRelease>;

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
  /** A firmware update running now, or the last one, kept in memory only. */
  job: DeviceJob.optional(),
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
  /** The firmware signing key is in the credential store: images without a manifest can be signed. */
  signingKey: z.boolean(),
  /** Where signed releases (`<target>-<version>.bin` + `.manifest.json`) are looked for. */
  releasesDir: z.string().optional(),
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
  /** Which board is behind it; `null` forgets it. */
  board: BoardKind.nullable().optional(),
});
/** Sends one command from the firmware's allowed list; the ack's `reply` is what the board answered. */
export const DeviceCommand = request("device_command", { deviceId: z.string(), cmd: z.string().min(1) });
/** Reads `STATUS` and `STM STATUS` and keeps them as the device's status; the ack's `reply` is `{ esp, stm }`. */
export const DeviceRefresh = request("device_refresh", { deviceId: z.string() });

const armNumber = z.number().finite();
/**
 * The requests a person sends a board besides command lines (field-device's firmware `dispatch()`): the
 * OLED, Wi-Fi, the arm, the camera's state, the OTA slot and the ESP's last good STM image. Firmware
 * transfers and photos have their own requests.
 */
export const DeviceRequestMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("display"),
    lines: z.array(z.string()).min(1).max(8),
    start: z.number().int().min(0).max(7).optional(),
    clear: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("wifi"),
    /** list, scan; use (switch to a saved network), add (save one; the password never comes back), ap (the setup portal's password). */
    op: z.enum(["list", "scan", "use", "add", "ap"]),
    ssid: z.string().min(1).max(32).optional(),
    pass: z.string().max(63).optional(),
  }),
  z.object({
    type: z.literal("arm"),
    op: z.enum([
      "status",
      "poses",
      "stop",
      "move",
      "seq",
      "scan",
      "cfg",
      "limits",
      "torque",
      "pose_save",
      "pose_del",
    ]),
    deg: z.array(armNumber.nullable()).max(8).optional(),
    pose: z.string().max(15).optional(),
    speed: armNumber.optional(),
    acc: armNumber.optional(),
    stop_load: armNumber.optional(),
    wait_ms: armNumber.optional(),
    timeout_ms: armNumber.optional(),
    steps: z.array(z.record(z.string(), z.unknown())).max(32).optional(),
    from: z.number().int().optional(),
    to: z.number().int().optional(),
    ids: z.array(z.number().int()).max(8).optional(),
    overload: armNumber.optional(),
    joint: z.number().int().optional(),
    lo: armNumber.optional(),
    hi: armNumber.optional(),
    on: z.boolean().optional(),
    name: z.string().max(15).optional(),
  }),
  z.object({ type: z.literal("cam"), op: z.literal("info") }),
  z.object({ type: z.literal("ota_status") }),
  z.object({ type: z.literal("stm_bl"), op: z.literal("good") }),
]);
export type DeviceRequestMessage = z.infer<typeof DeviceRequestMessage>;
/** Sends one of those requests; the ack's `reply` is what the board answered. */
export const DeviceRequest = request("device_request", {
  deviceId: z.string(),
  message: DeviceRequestMessage,
});
/** Takes a photo with the arm box's camera; the ack's `photo` has it, also saved in cockpit's data folder. */
export const DeviceCamera = request("device_camera", {
  deviceId: z.string(),
  resolution: z.enum(["QVGA", "VGA", "SVGA", "XGA", "HD", "SXGA", "UXGA"]).optional(),
  quality: z.number().int().min(4).max(63).optional(),
  vflip: z.boolean().optional(),
  hmirror: z.boolean().optional(),
  brightness: z.number().int().min(-2).max(2).optional(),
});
/** The signed releases in the releases folder that fit the device's board; the ack's `releases`. */
export const DeviceReleases = request("device_releases", { deviceId: z.string() });
/**
 * Starts a firmware update from an image on the service's computer. Its `.manifest.json` beside it is used
 * when there is one; otherwise cockpit signs it with the imported signing key (`version` needed then). A
 * bootloader update always needs the signing key (the backup may have to go back). Progress is the
 * device's `job` in `state`. Only from the computer's own app.
 */
export const DeviceFirmware = request("device_firmware", {
  deviceId: z.string(),
  kind: FirmwareKind,
  path: z.string().trim().min(1),
  version: z.string().trim().min(1).max(32).optional(),
});
/** Stops the device's running update at the next step; the board keeps or rolls back as its firmware does. */
export const DeviceFirmwareCancel = request("device_firmware_cancel", { deviceId: z.string() });
/**
 * The releases folder, and the firmware signing key (an ECDSA P-256 PEM file read once into the credential
 * store, never shown again). Only from the computer's own app.
 */
export const DeviceFirmwareSettings = request("device_firmware_settings", {
  releasesDir: z.string().trim().optional(),
  signingKeyPath: z.string().trim().min(1).optional(),
  removeSigningKey: z.boolean().optional(),
});

/** A photo from a device's camera. */
export const DevicePhoto = z.object({
  /** `data:image/jpeg;base64,…` */
  dataUrl: z.string(),
  path: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  size: z.number().int(),
  sha256: z.string(),
  at: z.iso.datetime(),
});
export type DevicePhoto = z.infer<typeof DevicePhoto>;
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
