/**
 * Tools that read and control the user's ESP devices (ADR 0017). The service hands a session a
 * `DeviceAccess`; the harness never sees keys or brokers. Reads run freely; anything that changes a board
 * (GPIO mode or level, the OLED, the radio, the bus, the bootloader) waits for the user's approval like a
 * file edit or a shell command. OTA, the camera, the arm and STM bootloader updates are not offered.
 */
import {
  type DeviceMessage,
  DISPLAY_COLUMNS,
  DISPLAY_ROWS,
  displayLine,
  isAllowedCommand,
  isReadOnlyCommand,
  nameKey,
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
}

/** What the service offers a session: the user's devices and a way to ask them something. */
export interface DeviceAccess {
  list(): DeviceListing[];
  /** Resolves with the board's reply data; rejects with a message for the model (offline, no broker). */
  request(deviceId: string, message: DeviceMessage, timeoutMs?: number): Promise<Record<string, unknown>>;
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
    needsApproval: false,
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
    needsApproval: false,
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
    needsApproval: true,
    async prepare(args) {
      const device = resolve(access, args);
      const cmd = stringArg(args, "cmd").trim();
      if (!isAllowedCommand(cmd))
        throw new ToolError(
          `The device does not accept "${cmd}". See this tool's description for the allowed commands.`,
        );
      return {
        summary: `${named(device)}: ${cmd}`,
        needsApproval: !isReadOnlyCommand(cmd),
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
    needsApproval: true,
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

  return [list, status, command, display];
}

/** What the system prompt says once devices are offered. */
export const DEVICE_RULES = [
  "- The device_* tools reach the user's ESP devices over the internet. Read a device before changing it, say what you changed and what it answered, and never change a device the user did not ask about.",
];
