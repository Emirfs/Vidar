/**
 * ESP devices (ADR 0017): boards anywhere on the internet that reach Vidar through public MQTT brokers
 * with end-to-end encrypted envelopes (device protocol v1, defined by the device firmware). Not the devices
 * paired for remote access (`remote.ts`). Clients see a device's name, liveness and what its firmware
 * reported, never its key. Only the owner sees and controls devices.
 */
import { z } from "zod";
import { GoalCriteria, GoalProof, GoalState } from "./bots.ts";
import { request } from "./request.ts";
import { WakeTrigger } from "./runs.ts";

/**
 * The board behind a field box: an STM32 bus adapter app (`lg`, `mhi`, `toshiba`: the firmware's own kind
 * names) or the Si4463 radio, or the arm and camera box. It decides the commands, the firmware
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
 * A fault the box reports itself (recent ESP firmware): F01 the STM is silent, F02 it
 * sits in its bootloader, F03 restoring its last good app failed, F04 no good copy to restore, F05 its watchdog
 * restarted it, F06 corrupted UART lines, F07 the ESP does not know its board, F08 the STM app is for another
 * board, F09 the ESP rolled back, F10 the ESP crashed, F11 weak Wi-Fi. `packages/devices` has their titles.
 */
export const DeviceFault = z.object({
  /** "F01" … */
  code: z.string(),
  name: z.string(),
  /** When Vidar first saw it active (or the box's own count of seconds, turned into a time). */
  since: z.iso.datetime().optional(),
  count: z.number().optional(),
  detail: z.string().optional(),
});
export type DeviceFault = z.infer<typeof DeviceFault>;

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
  /** Its active faults (ESP 0.7.0+); absent on older firmware, empty when all is well. */
  faults: z.array(DeviceFault).optional(),
  /**
   * The ESP's own view of its STM32 (ESP 0.7.0+, the STM watch): board, alive, device, version, uptime_ms,
   * reset_cause, frame, bootloader {state, reason}, good_version (its stored last good app), watch, auto_restore.
   */
  stm: z.record(z.string(), z.unknown()).optional(),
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
  /** The Vidar chat that talks about this device (its Telegram topic's chat), once there is one. */
  chatId: z.string().optional(),
  /** It has its own topic in the paired Telegram chat. */
  telegramTopic: z.boolean(),
  /** A firmware update running now, or the last one, kept in memory only. */
  job: DeviceJob.optional(),
  /** Its own agent, which works on its own (ADR 0021); off until the owner turns it on. */
  agent: z.lazy(() => DeviceAgentView),
  /** The device notebook's revision (0: empty); a change means `device_notes_read` has news. */
  notesRevision: z.number().int().nonnegative(),
  /** How many protocol cards the device's agent keeps, and their revision for re-reading. */
  protocolCards: z.number().int().nonnegative(),
  cardsRevision: z.number().int().nonnegative(),
  /** Its home folder on the service computer (ADR 0035): its memory, journal, events and protocol reports. */
  home: z.string().optional(),
  /** The serial port it is linked to on the service computer, and whether Vidar reads it now. */
  port: z.string().optional(),
  serialOpen: z.boolean().optional(),
  /** Its cameras, each with `view`: the path on the service that shows it (ADR 0035 phase 5). */
  cameras: z.array(z.lazy(() => CameraFeed.extend({ view: z.string() }))).optional(),
});
export type DeviceSummary = z.infer<typeof DeviceSummary>;

/**
 * What a device's agent is doing. `listening`: on and idle, waiting for a board event, its goal's next
 * step, its periodic check or a message · `thinking`/`acting`: in a turn (acting while a tool runs) ·
 * `waiting`: a question for the user · `paused` · `slowed`: the plan's 5-hour window is above 80 %, so
 * goal steps and checks wait until `slowedUntil` (events and messages still wake it) · `offline`: the
 * board is offline, so goal steps and checks wait until it comes back (its `online` event wakes it) · `off`.
 */
export const DeviceAgentState = z.enum([
  "off",
  "listening",
  "thinking",
  "acting",
  "waiting",
  "paused",
  "slowed",
  "offline",
]);
export type DeviceAgentState = z.infer<typeof DeviceAgentState>;

/** The device's agent: its device bot (ADR 0032) as the Devices page shows it. */
export const DeviceAgentView = z.object({
  /** The device bot behind it; absent until one could be made (no model yet). */
  botId: z.string().optional(),
  enabled: z.boolean(),
  paused: z.boolean(),
  state: DeviceAgentState,
  /** What it works on until it says it is done (`device_goal`). */
  goal: z.string().optional(),
  goalState: GoalState.optional(),
  goalCriteria: GoalCriteria.optional(),
  goalTest: z.boolean().optional(),
  /** Its own words when it finished the goal. */
  goalSummary: z.string().optional(),
  goalProof: z.array(GoalProof).optional(),
  goalReport: z.string().optional(),
  goalNote: z.string().optional(),
  /** Minutes between periodic checks; none when absent. */
  intervalMinutes: z.number().int().positive().optional(),
  slowedUntil: z.iso.datetime().optional(),
  /** The agent asked to wait (`device_goal` wait): the next goal step is not before this. */
  waitUntil: z.iso.datetime().optional(),
  lastWakeAt: z.iso.datetime().optional(),
  /** Why it woke last. */
  lastTrigger: WakeTrigger.optional(),
  /** Triggers that arrived while it worked; they reach it together once its turn ends. */
  pending: z.number().int().nonnegative(),
});
export type DeviceAgentView = z.infer<typeof DeviceAgentView>;

/** How far a protocol finding is known: written at once as a guess, verified once it has proof (ADR 0038). */
export const FindingStatus = z.enum(["guess", "verified"]);
export type FindingStatus = z.infer<typeof FindingStatus>;

/** What shows a finding is true: the unit's answer on the bus, a camera photo, the owner's word, or else. */
export const FindingEvidence = z.object({
  kind: z.enum(["bus", "camera", "owner", "other"]),
  /** The frame, the photo's path, the owner's words, the tool result. */
  detail: z.string().trim().min(1).max(1000),
});
export type FindingEvidence = z.infer<typeof FindingEvidence>;

/** One command of a protocol: what it does and a frame that does it. */
export const ProtocolCommand = z.object({
  /** "Power on", "Set temperature". */
  name: z.string().trim().min(1).max(120),
  /** What it does on the unit. */
  meaning: z.string().max(1000),
  /** to_unit: the board sends it · from_unit: the unit sends it · both. */
  direction: z.enum(["to_unit", "from_unit", "both"]).optional(),
  /** An example frame, as hex. */
  frame: z.string().max(1000).optional(),
  /** Its parameters and their values: "mode=cool, temp=24". */
  params: z.string().max(1000).optional(),
  status: FindingStatus,
  evidence: z.array(FindingEvidence).max(10).optional(),
});
export type ProtocolCommand = z.infer<typeof ProtocolCommand>;

/** One field of a protocol's frame: where it sits and what its values mean. */
export const ProtocolField = z.object({
  /** "3", or a range "3-4". */
  byte: z.string().trim().min(1).max(20),
  /** "0-4"; the whole byte when absent. */
  bits: z.string().max(20).optional(),
  name: z.string().trim().min(1).max(120),
  /** Its values and what each means: "0x10=16 … 0x1E=30". */
  values: z.string().max(2000),
  unit: z.string().max(40).optional(),
  status: FindingStatus,
  evidence: z.array(FindingEvidence).max(10).optional(),
});
export type ProtocolField = z.infer<typeof ProtocolField>;

/** One protocol the device's agent worked out (an air conditioner's RF frames, a bus): what it knows so far. */
export const ProtocolCard = z.object({
  id: z.string(),
  deviceId: z.string(),
  title: z.string().min(1).max(200),
  /** rf, ir, bus, uart, … */
  medium: z.string().max(40).optional(),
  brand: z.string().max(80).optional(),
  model: z.string().max(80).optional(),
  frequency: z.string().max(80).optional(),
  encoding: z.string().max(400).optional(),
  /** The frame layout: fields, lengths, order. */
  layout: z.string().max(4000).optional(),
  checksum: z.string().max(400).optional(),
  /** Captured frames, as hex or the board's own text. */
  examples: z.array(z.string().max(1000)).max(50),
  /** Its commands and what each does (ADR 0038); none on cards from before. */
  commands: z.array(ProtocolCommand).max(200).optional(),
  /** Its frame's fields and what their values mean (ADR 0038). */
  fields: z.array(ProtocolField).max(200).optional(),
  /** `confirmed` only with commands that are all verified (ADR 0038). */
  confidence: z.enum(["guess", "partial", "confirmed"]),
  notes: z.string().max(8000).optional(),
  updatedAt: z.iso.datetime(),
});
export type ProtocolCard = z.infer<typeof ProtocolCard>;

/** The device notebook: one living Markdown document its agent keeps, with its last versions. */
export const DeviceNotes = z.object({
  deviceId: z.string(),
  text: z.string(),
  revision: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime().optional(),
  /** Earlier revisions, newest first (their text with `device_notes_read` and `revision`). */
  versions: z.array(z.object({ revision: z.number().int().positive(), at: z.iso.datetime() })),
});
export type DeviceNotes = z.infer<typeof DeviceNotes>;

/** The longest device notebook the service keeps. */
export const DEVICE_NOTES_CHARS = 200_000;

/**
 * Turns a device's agent on or off, pauses it, sets or clears its goal (`null` clears; a new goal starts at
 * once) and its periodic check (`null`: none). Owner only.
 */
export const DeviceAgentSet = request("device_agent_set", {
  deviceId: z.string(),
  enabled: z.boolean().optional(),
  paused: z.boolean().optional(),
  goal: z.string().trim().min(1).max(4000).nullable().optional(),
  /** With a new goal: what it must reach (ADR 0038). */
  criteria: GoalCriteria.optional(),
  /** With a new goal: a test run, done by itself once every criterion is proven. */
  test: z.boolean().optional(),
  intervalMinutes: z.number().int().min(1).max(10_080).nullable().optional(),
});
/** The device notebook; with `revision`, that earlier version's text. The ack's `deviceNotes`. */
export const DeviceNotesRead = request("device_notes_read", {
  deviceId: z.string(),
  revision: z.number().int().positive().optional(),
});
/** The device's protocol cards, newest first. The ack's `protocolCards`. */
export const ProtocolCardList = request("protocol_card_list", { deviceId: z.string() });

/** One MQTT broker connection: connected only while at least one device is configured. */
export const DeviceBrokerView = z.object({
  host: z.string(),
  port: z.number().int(),
  state: z.enum(["connecting", "connected", "closed"]),
  error: z.string().optional(),
});
export type DeviceBrokerView = z.infer<typeof DeviceBrokerView>;

/** A serial port on the service computer (ADR 0035 phase 3). */
export const UsbPort = z.object({
  /** `COM8`, `/dev/ttyACM0`. */
  port: z.string(),
  description: z.string().optional(),
  /** USB vendor and product ids, four hex digits each. */
  vid: z.string().optional(),
  pid: z.string().optional(),
  /** Its USB ids are an ESP board's (Espressif's own USB, CP210x, CH340, FTDI). */
  esp: z.boolean(),
  /** The device linked to it. */
  deviceId: z.string().optional(),
  /** Vidar is reading it now. */
  open: z.boolean(),
});
export type UsbPort = z.infer<typeof UsbPort>;

/** The serial ports, esptool and an identify in progress. */
export const UsbView = z.object({
  ports: z.array(UsbPort),
  /** How esptool is run, when it was found (`device_flash` needs it). */
  esptool: z.string().optional(),
  /** `device_usb_identify` is resetting boards one by one. */
  identifying: z.boolean().optional(),
});
export type UsbView = z.infer<typeof UsbView>;

/** One line on a board's serial port: what it printed, what was sent to it, or a note of Vidar's. */
export const SerialLine = z.object({
  at: z.iso.datetime(),
  text: z.string(),
  kind: z.enum(["rx", "tx", "note"]),
});
export type SerialLine = z.infer<typeof SerialLine>;

export const DevicesView = z.object({
  /** Ordered by label. Empty for everyone but the owner. */
  list: z.array(DeviceSummary),
  brokers: z.array(DeviceBrokerView),
  /** The firmware signing key is in the credential store: images without a manifest can be signed. */
  signingKey: z.boolean(),
  /** Where signed releases (`<target>-<version>.bin` + `.manifest.json`) are looked for. */
  releasesDir: z.string().optional(),
  /** The service computer's serial ports (ADR 0035 phase 3). */
  usb: UsbView.optional(),
});
export type DevicesView = z.infer<typeof DevicesView>;

/**
 * Something a device did: `online`, `heartbeat`, `usb_host` (or a newer firmware's event) from the board,
 * `offline` from Vidar's watchdog when it stayed silent for 150 s. `data` is the event's fields as the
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
 * Adds every device of a `devices.json` on the service's computer; keys go straight to the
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
 * The requests a person sends a board besides command lines (the device firmware's request types): the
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
    /**
     * list, scan; use (switch to a saved network), add (save one; the password never comes back), forget,
     * ap (the password of the box's own network), ap_open (also opens that network for 10 minutes; ESP 0.8.0).
     */
    op: z.enum(["list", "scan", "use", "add", "forget", "ap", "ap_open"]),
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
  z.object({
    type: z.literal("label"),
    /**
     * Key labeling (ESP 0.8.0): press {key} before the remote's key is pressed, value {value} for what the AC's
     * screen shows, cancel; state reads the open run and the last one; log {after, limit} reads stored runs.
     */
    op: z.enum(["state", "press", "value", "cancel", "log"]),
    key: z.string().min(1).max(16).optional(),
    value: z.string().min(1).max(24).optional(),
    after: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(5).optional(),
  }),
  z.object({ type: z.literal("cam"), op: z.literal("info") }),
  z.object({ type: z.literal("ota_status") }),
  z.object({ type: z.literal("stm_bl"), op: z.literal("good") }),
  z.object({
    type: z.literal("stm_watch"),
    /**
     * The ESP's STM watch (ESP 0.7.0+): status reads; watch {on} and auto {on} turn the watch and its automatic
     * restore on or off; board {board} sets which STM board the box carries (updates are locked to it);
     * restore puts the ESP's last good STM app back now (30-70 s).
     */
    op: z.enum(["status", "watch", "auto", "board", "restore"]),
    on: z.boolean().optional(),
    board: z.enum(["lg", "mhi", "toshiba", "rf"]).optional(),
  }),
]);
export type DeviceRequestMessage = z.infer<typeof DeviceRequestMessage>;
/** Sends one of those requests; the ack's `reply` is what the board answered. */
export const DeviceRequest = request("device_request", {
  deviceId: z.string(),
  message: DeviceRequestMessage,
});
/** Takes a photo with the arm box's camera; the ack's `photo` has it, also saved in Vidar's data folder. */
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
 * when there is one; otherwise Vidar signs it with the imported signing key (`version` needed then). A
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

/** Opens the device's home folder (ADR 0035) in the file manager of the service computer. Owner only, local only. */
export const DeviceHomeOpen = request("device_home_open", { deviceId: z.string() });
/** A file or folder in a device home (ADR 0035 phase 4), its path relative to the home with `/`. */
export const HomeFile = z.object({
  path: z.string(),
  folder: z.boolean(),
  size: z.number().int().nonnegative(),
  modifiedAt: z.iso.datetime(),
});
export type HomeFile = z.infer<typeof HomeFile>;

/** One file of a device home: its text (Markdown, logs, JSON) or, for a picture, a data URL. */
export const HomeFileContent = HomeFile.extend({
  text: z.string().optional(),
  dataUrl: z.string().optional(),
  /** The text was longer and this is its end. */
  truncated: z.boolean().optional(),
});
export type HomeFileContent = z.infer<typeof HomeFileContent>;

/**
 * A camera of a device (ADR 0035 phase 5): an ESP32-CAM's MJPEG stream (`http://<ip>:81/stream`) or a
 * snapshot address (`http://<ip>/capture`) on the service computer's network.
 */
export const CameraFeed = z.object({
  name: z.string().trim().min(1).max(60),
  url: z.url({ protocol: /^https?$/ }),
  kind: z.enum(["stream", "snapshot"]),
});
export type CameraFeed = z.infer<typeof CameraFeed>;

/** Sets the device's cameras (kept in its home). Owner only. */
export const DeviceCamerasSet = request("device_cameras_set", {
  deviceId: z.string(),
  cameras: z.array(CameraFeed).max(8),
});
/** Saves one frame of the device's camera in its home's `camera/` (`homeFile` in the ack). Owner only. */
export const DeviceCameraSnapshot = request("device_camera_snapshot", {
  deviceId: z.string(),
  camera: z.number().int().min(0).max(7),
});

/** One folder of the device's home, newest first (`homeFiles`). Owner only. */
export const DeviceHomeList = request("device_home_list", {
  deviceId: z.string(),
  folder: z.string().max(400).optional(),
});
/** One file of the device's home (`homeFile`). Owner only. */
export const DeviceHomeRead = request("device_home_read", {
  deviceId: z.string(),
  path: z.string().min(1).max(400),
});

/**
 * One step of a journal entry: a tool call (`- 15:20:24 \`device_status\` {…}`, with the `  - failed: …` line
 * under it), words the bot said between calls (an earlier `> ` quote), a message to or from another bot, or
 * an error.
 */
export const JournalStep = z.object({
  kind: z.enum(["tool", "said", "peer", "error"]),
  /** `HH:MM:SS`; empty for what the bot said. */
  time: z.string(),
  /** The tool's name; for a peer message, the other bot's title. */
  name: z.string().optional(),
  /** The tool's input as written (shortened JSON), the words said, the message or the error. */
  text: z.string(),
  /** A peer message: `out` to the other bot, `in` from it. */
  direction: z.enum(["in", "out"]).optional(),
  /** A failed tool call: what came back. */
  failed: z.string().optional(),
});
export type JournalStep = z.infer<typeof JournalStep>;

/** One `## HH:MM:SS · <trigger|message>` section of a device's `journal/<day>.md`. */
export const JournalEntry = z.object({
  time: z.string(),
  /** `message` for the owner's words, else what woke the bot (a `WakeTrigger`, or what the heading says). */
  trigger: z.string(),
  /** The owner's message or the wake's text. */
  prompt: z.string(),
  steps: z.array(JournalStep),
  /** The bot's answer, Markdown: the section's last quote without its `> `. */
  answer: z.string(),
});
export type JournalEntry = z.infer<typeof JournalEntry>;

/** A Markdown file at the top of a home: NOTES.md, MEMORY.md, README.md, COMMISSIONING.md. */
export const HomeDoc = z.object({
  name: z.string(),
  text: z.string(),
  size: z.number().int().nonnegative(),
  modifiedAt: z.iso.datetime(),
  /** The file was longer and this is its start. */
  truncated: z.boolean(),
});
export type HomeDoc = z.infer<typeof HomeDoc>;

/** A file in a home's `reports/` folder. */
export const HomeReport = z.object({
  name: z.string(),
  size: z.number().int().nonnegative(),
  modifiedAt: z.iso.datetime(),
  /** It reads as text; other files (sheets, images, programs) do not open here. */
  text: z.boolean(),
});
export type HomeReport = z.infer<typeof HomeReport>;

/** One line of a home's `events/<day>.jsonl` (heartbeats left out), its small fields flattened (`fault.code`). */
export const HomeEvent = z.object({
  at: z.string(),
  name: z.string(),
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
export type HomeEvent = z.infer<typeof HomeEvent>;

/** What `device_worklog` answers: one part of the work done on a box, read from its home. */
export const DeviceWorklog = z.discriminatedUnion("view", [
  z.object({
    view: z.literal("journal"),
    /** The days with a journal, newest first (`YYYY-MM-DD`). */
    days: z.array(z.string()),
    /** The day shown; absent when there is none. */
    day: z.string().optional(),
    /** That day's entries, newest first. */
    entries: z.array(JournalEntry),
    /** The day's file was longer than what was read. */
    truncated: z.boolean(),
  }),
  z.object({ view: z.literal("notes"), docs: z.array(HomeDoc) }),
  z.object({ view: z.literal("reports"), files: z.array(HomeReport) }),
  z.object({
    view: z.literal("report"),
    name: z.string(),
    text: z.string(),
    size: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  z.object({ view: z.literal("events"), events: z.array(HomeEvent) }),
]);
export type DeviceWorklog = z.infer<typeof DeviceWorklog>;

/**
 * The work done on a box, read from its home and never written (`worklog` in the ack): a day's journal (the
 * newest without `day`), its notes, its reports, one report by `name`, or the newest events. Owner only.
 */
export const DeviceWorklogQuery = request("device_worklog", {
  deviceId: z.string(),
  view: z.enum(["journal", "notes", "reports", "report", "events"]),
  day: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  name: z.string().min(1).max(200).optional(),
});

/** What shows a protocol row is true, as either card shape writes it. */
export const ProtocolViewEvidence = z.object({ kind: z.string().optional(), detail: z.string() });
export type ProtocolViewEvidence = z.infer<typeof ProtocolViewEvidence>;

/** A protocol command as the pane shows it, whichever card shape it came from. */
export const ProtocolViewCommand = z.object({
  name: z.string(),
  meaning: z.string().optional(),
  direction: z.string().optional(),
  frame: z.string().optional(),
  params: z.string().optional(),
  /** `verified` or `guess`, or another word a bot used. */
  status: z.string(),
  evidence: z.array(ProtocolViewEvidence),
});
export type ProtocolViewCommand = z.infer<typeof ProtocolViewCommand>;

/** A protocol field as the pane shows it. */
export const ProtocolViewField = z.object({
  /** "2", or a range "0-1". */
  byte: z.string(),
  bits: z.string().optional(),
  name: z.string(),
  /** Each value and its meaning, on one line. */
  values: z.string().optional(),
  unit: z.string().optional(),
  status: z.string(),
  evidence: z.array(ProtocolViewEvidence),
});
export type ProtocolViewField = z.infer<typeof ProtocolViewField>;

/**
 * A protocol card as the pane shows it: Vidar's card (`protocol_cards`, `vidar.protocol/1` files) or a card
 * found in the home's `protocols/` folder in Zuro's shape, merged by id.
 */
export const ProtocolView = z.object({
  id: z.string(),
  title: z.string(),
  /** Where it was found: Vidar's database, the home's files, or both. */
  source: z.enum(["vidar", "home", "both"]),
  /** The unit it talks to (Zuro's cards), the medium, brand, model and the rest of the line's facts. */
  unit: z.string().optional(),
  medium: z.string().optional(),
  brand: z.string().optional(),
  model: z.string().optional(),
  frequency: z.string().optional(),
  encoding: z.string().optional(),
  layout: z.string().optional(),
  checksum: z.string().optional(),
  confidence: z.string().optional(),
  notes: z.string().optional(),
  examples: z.array(z.string()),
  commands: z.array(ProtocolViewCommand),
  fields: z.array(ProtocolViewField),
  updatedAt: z.string().optional(),
});
export type ProtocolView = z.infer<typeof ProtocolView>;

/** The device's protocol cards from Vidar and from its home's `protocols/` folder (`protocolViews`). Owner only. */
export const ProtocolViewList = request("protocol_view_list", { deviceId: z.string() });

/** Links a device to a serial port of the service computer (null: unlinks). Owner only, local only. */
export const DevicePortLink = request("device_port_link", {
  deviceId: z.string(),
  port: z.string().min(1).nullable(),
});
/**
 * Finds which board is on which unlinked ESP port: resets them one by one and links each to the device whose
 * `online` event follows. Boards reboot. Owner only, local only.
 */
export const DeviceUsbIdentify = request("device_usb_identify", {});
/** Sends a line (a newline is added) to the device's serial port. Owner only. */
export const DeviceSerialSend = request("device_serial_send", {
  deviceId: z.string(),
  text: z.string().max(4000),
});
/** Resets the board through its serial port's control lines. Owner only. */
export const DeviceSerialReset = request("device_serial_reset", { deviceId: z.string() });
/** The last lines of the device's serial port (`serialLines` in the ack). Owner only. */
export const DeviceSerialRead = request("device_serial_read", {
  deviceId: z.string(),
  lines: z.number().int().min(1).max(2000).optional(),
});

/** A device event, sent to the owner's clients as it happens. */
/** Lines from a device's serial port as they come, to the owner's clients (ADR 0035 phase 3). */
export const DeviceSerialMessage = z.object({
  type: z.literal("device_serial"),
  deviceId: z.string(),
  lines: z.array(SerialLine),
});

export const DeviceEventMessage = z.object({
  type: z.literal("device_event"),
  deviceId: z.string(),
  event: DeviceEvent,
});
