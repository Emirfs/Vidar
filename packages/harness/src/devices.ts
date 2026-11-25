/**
 * Tools that read and control the user's ESP devices (ADR 0017). The service hands a session a
 * `DeviceAccess`; the harness never sees keys, brokers or the firmware signing key. Reads (status, pin
 * and bus reads, Wi-Fi lists, the arm's state, photos, the releases) run freely; anything that changes a
 * board (GPIO mode or level, the OLED, the radio, the bus, Wi-Fi, arm motion, a firmware update) waits for
 * the user's approval like a file edit or a shell command.
 */
import {
  ARM_OPS,
  ARM_READ_OPS,
  CAMERA_RESOLUTIONS,
  type DeviceMessage,
  DISPLAY_COLUMNS,
  DISPLAY_ROWS,
  displayLine,
  isAllowedCommand,
  isReadOnlyCommand,
  nameKey,
  WIFI_OPS,
  WIFI_READ_OPS,
} from "@cockpit/devices";
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalString, stringArg, type ToolArgs } from "./tools.ts";

/** A device as the agent sees it: never its key. */
export interface DeviceListing {
  id: string;
  label: string;
  aliases: readonly string[];
  online: boolean;
  lastSeen?: string;
  firmware?: string;
  /** lg, mhi, toshiba, rf or arm. */
  board?: string;
}

export interface DevicePhotoFile {
  path: string;
  width: number;
  height: number;
  size: number;
  sha256: string;
  at: string;
}

export interface DeviceRelease {
  kind: "esp" | "stm" | "stm-boot";
  target: string;
  version: string;
  size: number;
  path: string;
}

/** What the service offers a session: the user's devices and a way to ask them something. */
export interface DeviceAccess {
  list(): DeviceListing[];
  /** Resolves with the board's reply data; rejects with a message for the model (offline, no broker). */
  request(deviceId: string, message: DeviceMessage, timeoutMs?: number): Promise<Record<string, unknown>>;
  /** Takes a photo with the arm box's camera and saves it as a JPEG file. */
  camera(deviceId: string, options: { resolution?: string; quality?: number }): Promise<DevicePhotoFile>;
  releases(deviceId: string): DeviceRelease[];
  /** Starts an update; it runs on and `job` tells how it goes. */
  firmware(params: {
    deviceId: string;
    kind: DeviceRelease["kind"];
    path: string;
    version?: string;
  }): Promise<void>;
  job(deviceId: string): Record<string, unknown> | undefined;
}

/** The first rows of the OLED are the board's own header; the agent writes from row 2 by default. */
const FIRST_FREE_ROW = 2;
const DISPLAY_TIMEOUT_MS = 10_000;
/** `STM BUS SEND` waits up to 9 s on the board, so a command may take a while to answer. */
const COMMAND_TIMEOUT_MS = 12_000;

const deviceParameter = {
  type: "string",
  description: "The device's id, label or alias (see device_list). May be left out when there is only one.",
} as const;

function resolve(access: DeviceAccess, args: ToolArgs): DeviceListing {
  const devices = access.list();
  if (devices.length === 0) throw new ToolError("No device is set up in cockpit.");
  const names = devices.map((device) => device.label).join(", ");
  const asked = optionalString(args, "device");
  if (asked === undefined) {
    if (devices.length === 1) return devices[0] as DeviceListing;
    throw new ToolError(`Say which device: ${names}.`);
  }
  const key = nameKey(asked);
  const found = devices.find((device) =>
    [device.id, device.label, ...device.aliases].some((name) => nameKey(name) === key),
  );
  if (!found) throw new ToolError(`No device is called "${asked}". Devices: ${names}.`);
  return found;
}

async function ask(
  access: DeviceAccess,
  device: DeviceListing,
  message: DeviceMessage,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  try {
    return await access.request(device.id, message, timeoutMs);
  } catch (error) {
    throw new ToolError(error instanceof Error ? error.message : String(error));
  }
}

const named = (device: DeviceListing) => `${device.label} (${device.id})`;

export function deviceTools(access: DeviceAccess): HarnessTool[] {
  const list: HarnessTool = {
    definition: {
      name: "device_list",
      description:
        "List the user's ESP devices (field boxes reached over the internet): id, label, aliases, whether each is online and when it was last seen.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    tier: "read",
    async prepare() {
      return {
        summary: "List devices",
        run: async () => ({ ok: true, output: JSON.stringify(access.list()) }),
      };
    },
  };

  const status: HarnessTool = {
    definition: {
      name: "device_status",
      description:
        "Read a device's status: the ESP32 (firmware, Wi-Fi, signal, cloud link, uptime) and its STM32 (STATUS and STM STATUS). Changes nothing. Fails when the device does not answer (offline).",
      parameters: {
        type: "object",
        properties: { device: deviceParameter },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const device = resolve(access, args);
      return {
        summary: `Status of ${named(device)}`,
        run: async () => {
          const esp = await ask(access, device, { type: "cmd", cmd: "STATUS" }, COMMAND_TIMEOUT_MS);
          // A board without an STM32 (the arm box) answers this one with an error; that is a status too.
          const stm32 = await ask(
            access,
            device,
            { type: "cmd", cmd: "STM STATUS" },
            COMMAND_TIMEOUT_MS,
          ).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
          return { ok: true, output: JSON.stringify({ device: device.id, esp, stm32 }) };
        },
      };
    },
  };

  const command: HarnessTool = {
    definition: {
      name: "device_command",
      description:
        "Send one command line to a device. Allowed: STATUS, PING <token>, GPIO [LIST | READ <pin> | MODE <pin> <in|up|down|out|od> | WRITE <pin> <0|1>], STM STATUS, STM PING <token>, STM GPIO [LIST | PORT <A-F> | READ <pin> | MODE … | WRITE …], STM OLED <row> <text>, STM RF <…>, STM BUS <…>, STM BLU <…>. " +
        "Reads (STATUS, PING, GPIO LIST/READ, STM GPIO LIST/PORT/READ, STM RF STATUS, STM BLU INFO) run at once; anything else changes the board and needs the user's approval. Returns the board's JSON reply.",
      parameters: {
        type: "object",
        properties: {
          device: deviceParameter,
          cmd: { type: "string", minLength: 1, description: "The command, one line, e.g. GPIO READ 5." },
        },
        required: ["cmd"],
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args) {
      const device = resolve(access, args);
      const cmd = stringArg(args, "cmd").trim();
      if (!isAllowedCommand(cmd))
        throw new ToolError(
          `The device does not accept "${cmd}". See this tool's description for the allowed commands.`,
        );
      return {
        summary: `${named(device)}: ${cmd}`,
        tier: isReadOnlyCommand(cmd) ? "read" : "exec",
        run: async () => {
          const reply = await ask(access, device, { type: "cmd", cmd }, COMMAND_TIMEOUT_MS);
          return { ok: reply.error === undefined, output: JSON.stringify(reply) };
        },
      };
    },
  };

  const display: HarnessTool = {
    definition: {
      name: "device_display",
      description:
        `Show text on a device's 128x64 OLED for the technician on site. Rows 0-1 are the board's own header; write rows ${FIRST_FREE_ROW}-${DISPLAY_ROWS - 1} ` +
        `(up to ${DISPLAY_ROWS - FIRST_FREE_ROW} lines of ${DISPLAY_COLUMNS} ASCII characters; Turkish letters are folded, the rest is cut). Your chat answer is not shown there. Needs the user's approval.`,
      parameters: {
        type: "object",
        properties: {
          device: deviceParameter,
          lines: { type: "array", minItems: 1, maxItems: DISPLAY_ROWS, items: { type: "string" } },
          start_row: { type: "integer", minimum: 0, maximum: DISPLAY_ROWS - 1, description: "Default 2." },
          clear: { type: "boolean", description: "Clear the rows below the text first. Default true." },
        },
        required: ["lines"],
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args) {
      const device = resolve(access, args);
      const start = typeof args.start_row === "number" ? args.start_row : FIRST_FREE_ROW;
      const lines = (args.lines as unknown[]).map((line) => displayLine(String(line)));
      if (start + lines.length > DISPLAY_ROWS)
        throw new ToolError(
          `Rows ${start}-${start + lines.length - 1} do not fit: the OLED has rows 0-${DISPLAY_ROWS - 1}.`,
        );
      const clear = args.clear !== false;
      return {
        summary: `${named(device)} OLED from row ${start}${clear ? " (cleared)" : ""}:\n${lines.join("\n")}`,
        run: async () => {
          const reply = await ask(
            access,
            device,
            { type: "display", lines, start, clear },
            DISPLAY_TIMEOUT_MS,
          );
          return { ok: reply.ok === true, output: JSON.stringify({ ...reply, shown: lines }) };
        },
      };
    },
  };

  const wifi: HarnessTool = {
    definition: {
      name: "device_wifi",
      description:
        "A device's Wi-Fi. op: list (saved networks, current, signal) and scan (visible networks) only read; use <ssid> switches to a saved network (the board falls back to the others if it fails), add <ssid> <pass> saves a network, ap returns its setup portal's name and password. use, add and ap need the user's approval.",
      parameters: {
        type: "object",
        properties: {
          device: deviceParameter,
          op: { type: "string", enum: [...WIFI_OPS] },
          ssid: { type: "string", maxLength: 32 },
          pass: {
            type: "string",
            maxLength: 63,
            description: "For add: 8-63 characters, or empty for an open network.",
          },
        },
        required: ["op"],
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args) {
      const device = resolve(access, args);
      const op = stringArg(args, "op");
      if (!(WIFI_OPS as readonly string[]).includes(op))
        throw new ToolError(`op is one of ${WIFI_OPS.join(", ")}.`);
      const ssid = optionalString(args, "ssid");
      if ((op === "use" || op === "add") && !ssid) throw new ToolError(`${op} needs an ssid.`);
      const message: DeviceMessage = { type: "wifi", op, ...(ssid ? { ssid } : {}) };
      if (op === "add") message.pass = optionalString(args, "pass") ?? "";
      return {
        summary: `${named(device)} Wi-Fi: ${op}${ssid ? ` ${ssid}` : ""}`,
        tier: WIFI_READ_OPS.includes(op) ? "read" : "exec",
        run: async () => {
          const reply = await ask(access, device, message, op === "scan" ? 20_000 : COMMAND_TIMEOUT_MS);
          return { ok: reply.ok === true, output: JSON.stringify(reply) };
        },
      };
    },
  };

  const arm: HarnessTool = {
    definition: {
      name: "device_arm",
      description:
        "The arm of an arm-and-camera box (Feetech bus servos). op: status (per joint angle, load, torque, the running motion) and poses (saved poses) only read. " +
        "move {deg: [per joint, null = stay] | pose, speed?}, seq {steps: [{deg|pose, speed?, acc?, stop_load?, wait_ms?, timeout_ms?}]}, stop, torque {on, joint?}, " +
        "scan {from, to}, cfg {ids?, overload?, speed?}, limits {joint, lo, hi}, pose_save {name}, pose_del {name} change the arm and need the user's approval. Angles are degrees, 0 = servo centre.",
      parameters: {
        type: "object",
        properties: {
          device: deviceParameter,
          op: { type: "string", enum: [...ARM_OPS] },
          deg: { type: "array", items: { type: ["number", "null"] }, maxItems: 8 },
          pose: { type: "string" },
          speed: { type: "number" },
          steps: { type: "array", items: { type: "object" }, maxItems: 32 },
          on: { type: "boolean" },
          joint: { type: "integer" },
          lo: { type: "number" },
          hi: { type: "number" },
          from: { type: "integer" },
          to: { type: "integer" },
          ids: { type: "array", items: { type: "integer" }, maxItems: 8 },
          overload: { type: "number" },
          name: { type: "string" },
        },
        required: ["op"],
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args) {
      const device = resolve(access, args);
      const op = stringArg(args, "op");
      if (!(ARM_OPS as readonly string[]).includes(op))
        throw new ToolError(`op is one of ${ARM_OPS.join(", ")}.`);
      const { device: _device, ...fields } = args;
      return {
        summary: `${named(device)} arm: ${op} ${JSON.stringify({ ...fields, op: undefined })}`,
        tier: ARM_READ_OPS.includes(op) ? "read" : "exec",
        run: async () => {
          const reply = await ask(
            access,
            device,
            { ...fields, type: "arm", op },
            op === "scan" ? 30_000 : COMMAND_TIMEOUT_MS,
          );
          return { ok: reply.ok === true, output: JSON.stringify(reply) };
        },
      };
    },
  };

  const camera: HarnessTool = {
    definition: {
      name: "device_camera",
      description: `Take a photo with an arm-and-camera box and save it as a JPEG file; returns its path, size and SHA-256 (open the path to look at it). Resolution ${CAMERA_RESOLUTIONS.join("/")} (default VGA), quality 4-63 (smaller is better, default 12). Changes nothing.`,
      parameters: {
        type: "object",
        properties: {
          device: deviceParameter,
          resolution: { type: "string", enum: [...CAMERA_RESOLUTIONS] },
          quality: { type: "integer", minimum: 4, maximum: 63 },
        },
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const device = resolve(access, args);
      const resolution = optionalString(args, "resolution");
      const quality = typeof args.quality === "number" ? args.quality : undefined;
      return {
        summary: `Photo from ${named(device)}`,
        run: async () => {
          try {
            const photo = await access.camera(device.id, {
              ...(resolution ? { resolution } : {}),
              ...(quality ? { quality } : {}),
            });
            return { ok: true, output: JSON.stringify(photo) };
          } catch (error) {
            throw new ToolError(error instanceof Error ? error.message : String(error));
          }
        },
      };
    },
  };

  const firmware: HarnessTool = {
    definition: {
      name: "device_firmware",
      description:
        "Firmware of a device. op: releases (signed images in the releases folder that fit the device) and status (the running or last update) only read. " +
        "start {kind: esp | stm | stm-boot, path, version?} updates the ESP32 (signed OTA, rolls back by itself if the new image never reaches the cloud), the STM32 app (health-checked; the last good app goes back on failure) or the STM32 bootloader (backed up first; a failure during the copy can need a cable). Start needs the user's approval; then poll status.",
      parameters: {
        type: "object",
        properties: {
          device: deviceParameter,
          op: { type: "string", enum: ["releases", "status", "start"] },
          kind: { type: "string", enum: ["esp", "stm", "stm-boot"] },
          path: {
            type: "string",
            description: "The .bin; its .manifest.json beside it is used when there is one.",
          },
          version: {
            type: "string",
            description: "Only for an image without a manifest, signed by cockpit.",
          },
        },
        required: ["op"],
        additionalProperties: false,
      },
    },
    tier: "exec",
    async prepare(args) {
      const device = resolve(access, args);
      const op = stringArg(args, "op");
      if (op === "releases" || op === "status")
        return {
          summary: `${named(device)} firmware ${op}`,
          tier: "read",
          run: async () => ({
            ok: true,
            output: JSON.stringify(
              op === "releases" ? access.releases(device.id) : (access.job(device.id) ?? null),
            ),
          }),
        };
      if (op !== "start") throw new ToolError("op is releases, status or start.");
      const kind = stringArg(args, "kind");
      if (kind !== "esp" && kind !== "stm" && kind !== "stm-boot")
        throw new ToolError("kind is esp, stm or stm-boot.");
      const path = stringArg(args, "path");
      const version = optionalString(args, "version");
      return {
        summary: `${named(device)}: install ${kind} ${version ?? ""} from ${path}`,
        run: async () => {
          try {
            await access.firmware({ deviceId: device.id, kind, path, ...(version ? { version } : {}) });
          } catch (error) {
            throw new ToolError(error instanceof Error ? error.message : String(error));
          }
          return { ok: true, output: JSON.stringify({ started: true, job: access.job(device.id) }) };
        },
      };
    },
  };

  return [list, status, command, display, wifi, arm, camera, firmware];
}

/** What the system prompt says once devices are offered. */
export const DEVICE_RULES = [
  "- The device_* tools reach the user's ESP devices over the internet. Read a device before changing it, say what you changed and what it answered, and never change a device the user did not ask about. Start a firmware update only when the user asked for that update.",
];
