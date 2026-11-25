/**
 * What cockpit knows about field-device boards beyond the wire protocol: which STM32 board sits behind a
 * box (field-device's `host/the board tool`), the firmware targets each one accepts, how a healthy STM app
 * reports itself, and the commands a person can type, with what each does and whether it only reads.
 */

/** The board behind a field box: an STM32 app (LG, MHI, Toshiba, the RF dev board) or the arm/camera box. */
export const BOARD_KINDS = ["lg", "mhi", "toshiba", "rf", "arm"] as const;
export type BoardKind = (typeof BOARD_KINDS)[number];

export interface BoardProfile {
  kind: BoardKind;
  title: string;
  /** The ESP firmware target its manifests name: the arm box runs another image. */
  espTarget: "esp" | "esp-arm";
  /** The STM app's manifest target; none on the arm box (no STM32). */
  appTarget?: string;
  /** The STM bootloader's manifest target, on boards whose app can replace its bootloader. */
  bootTarget?: string;
  /** `STM STATUS` `device` of this board's app, and the flag it sets true while its outputs are safe. */
  stmDevice?: string;
  safeFlag?: string;
}

export const BOARDS: Readonly<Record<BoardKind, BoardProfile>> = {
  lg: {
    kind: "lg",
    title: "LG wired",
    espTarget: "esp",
    appTarget: "stm-lg",
    stmDevice: "lg-wired-stm32",
    safeFlag: "pa9_output_low",
  },
  mhi: {
    kind: "mhi",
    title: "MHI VRF",
    espTarget: "esp",
    appTarget: "stm-mhi",
    bootTarget: "stm-boot-mhi",
    stmDevice: "mhi-vrf-stm32",
    safeFlag: "din_idle_high",
  },
  toshiba: {
    kind: "toshiba",
    title: "Toshiba VRF",
    espTarget: "esp",
    appTarget: "stm-toshiba",
    bootTarget: "stm-boot-toshiba",
    stmDevice: "toshiba-vrf-stm32",
    safeFlag: "din_idle_high",
  },
  rf: {
    kind: "rf",
    title: "RF (Si4463)",
    espTarget: "esp",
    appTarget: "stm-rf",
    stmDevice: "field-ai-stm32",
    safeFlag: "rf_tx_off",
  },
  arm: { kind: "arm", title: "Arm and camera", espTarget: "esp-arm" },
};

/** Older devices.json entries without `board` name it by their label, as field-device does. */
const LABEL_BOARD: Record<string, BoardKind> = {
  "field-ai-box": "lg",
  "mhi-vrf-gateway": "mhi",
  "field-arm": "arm",
};

export function isBoardKind(value: unknown): value is BoardKind {
  return typeof value === "string" && (BOARD_KINDS as readonly string[]).includes(value);
}

/** The board of a devices.json entry: its `board`, else what its `label` implies, else unknown. */
export function boardOf(entry: { board?: unknown; label?: unknown }): BoardKind | undefined {
  if (isBoardKind(entry.board)) return entry.board;
  return typeof entry.label === "string" ? LABEL_BOARD[entry.label] : undefined;
}

/** One command a person can type into a board's command box. */
export interface CatalogCommand {
  /** What to type, with placeholders in angle brackets: `GPIO WRITE <pin> <0|1>`. */
  syntax: string;
  summary: string;
  /** True when it only reads; everything else changes the board. */
  reads: boolean;
  /** The boards whose firmware has it; every board with an STM32 when absent (ESP commands: all). */
  boards?: readonly BoardKind[];
}

const STM_BOARDS: readonly BoardKind[] = ["lg", "mhi", "toshiba", "rf"];
const VRF: readonly BoardKind[] = ["mhi", "toshiba"];

/** The commands of field-device's firmware (`allowed()` in `esp32/src/main.cpp` and the STM apps' parsers). */
export const COMMANDS: readonly CatalogCommand[] = [
  {
    syntax: "STATUS",
    summary: "ESP32: firmware, Wi-Fi, signal, cloud link, OTA slot",
    reads: true,
    boards: BOARD_KINDS,
  },
  { syntax: "PING <token>", summary: "ESP32 answers with the token", reads: true, boards: BOARD_KINDS },
  {
    syntax: "GPIO LIST",
    summary: "Every ESP32 pin: mode, pull, level, role",
    reads: true,
    boards: BOARD_KINDS,
  },
  { syntax: "GPIO READ <pin>", summary: "One ESP32 pin in detail", reads: true, boards: BOARD_KINDS },
  {
    syntax: "GPIO MODE <pin> <in|up|down|out|od> [0|1]",
    summary: "Set an ESP32 pin's mode (not kept over a reboot)",
    reads: false,
    boards: BOARD_KINDS,
  },
  {
    syntax: "GPIO WRITE <pin> <0|1>",
    summary: "Drive an ESP32 output pin",
    reads: false,
    boards: BOARD_KINDS,
  },
  { syntax: "STM STATUS", summary: "The STM32 app: version, bus and safety flags", reads: true },
  { syntax: "STM PING <token>", summary: "Round trip through the STM32", reads: true },
  { syntax: "STM GPIO LIST", summary: "Every STM32 pin", reads: true, boards: VRF },
  { syntax: "STM GPIO PORT <A-F>", summary: "One STM32 port", reads: true, boards: VRF },
  { syntax: "STM GPIO READ <pin>", summary: "One STM32 pin, e.g. PA9", reads: true, boards: VRF },
  { syntax: "STM GPIO MODE <pin> <mode>", summary: "Set an STM32 pin's mode", reads: false, boards: VRF },
  { syntax: "STM GPIO WRITE <pin> <0|1>", summary: "Drive an STM32 pin", reads: false, boards: VRF },
  { syntax: "STM OLED <row> <text>", summary: "Write one OLED row (0-7)", reads: false, boards: STM_BOARDS },
  { syntax: "STM OLED CLEAR", summary: "Clear the OLED", reads: false, boards: STM_BOARDS },
  { syntax: "STM BUS STATUS", summary: "Bus: armed, sends, line config, queue", reads: true },
  { syntax: "STM BUS STATS", summary: "Bus receive counters and errors", reads: true, boards: VRF },
  { syntax: "STM BUS CFG", summary: "Bus line settings (baud, parity, framing)", reads: true, boards: VRF },
  { syntax: "STM BUS RXQ", summary: "Receive queue state", reads: true, boards: VRF },
  {
    syntax: "STM BUS READ <seq>",
    summary: "Received frames from a sequence number",
    reads: true,
    boards: VRF,
  },
  {
    syntax: "STM BUS PULL",
    summary: "Next received frames (moves the read cursor)",
    reads: false,
    boards: VRF,
  },
  { syntax: "STM BUS PINS", summary: "Bus pin levels", reads: true, boards: ["mhi"] },
  {
    syntax: "STM BUS PINS <ms>",
    summary: "Sample the bus pins for 10-10000 ms",
    reads: false,
    boards: ["mhi"],
  },
  { syntax: "STM BUS CFG <settings>", summary: "Change the bus line settings", reads: false, boards: VRF },
  { syntax: "STM BUS ARM <seconds>", summary: "Allow sending on the bus for 1-3600 s", reads: false },
  { syntax: "STM BUS DISARM", summary: "Stop allowing sends on the bus", reads: false },
  { syntax: "STM BUS SEND <hex>", summary: "Send one frame on the bus (needs ARM)", reads: false },
  { syntax: "STM BUS MASTER STATUS", summary: "MHI master scheduler state", reads: true, boards: ["mhi"] },
  {
    syntax: "STM BUS MASTER <ON|OFF|SET …|CLEAR …>",
    summary: "Run or change the MHI master schedule",
    reads: false,
    boards: ["mhi"],
  },
  { syntax: "STM RF STATUS", summary: "Radio part, profile, frequency, TX count", reads: true },
  { syntax: "STM RF RAW STATUS", summary: "Raw OOK capture state", reads: true },
  { syntax: "STM RF RAW READ <offset>", summary: "Edges of the last raw capture", reads: true },
  { syntax: "STM RF RX", summary: "Radio packet receive", reads: false, boards: ["rf"] },
  { syntax: "STM RF IDLE", summary: "Radio idle", reads: false },
  { syntax: "STM RF READ", summary: "Pop one received packet", reads: false, boards: ["rf"] },
  {
    syntax: "STM RF CONFIG <hz> <pa>",
    summary: "Frequency and PA code (no transmit)",
    reads: false,
    boards: ["rf"],
  },
  { syntax: "STM RF RAW START <args>", summary: "Start a raw OOK capture", reads: false },
  { syntax: "STM RF TXENABLE <0|1>", summary: "Allow or forbid radio transmit", reads: false },
  {
    syntax: "STM RF PREVIEW <hex>",
    summary: "Preview one packet (no transmit)",
    reads: false,
    boards: ["rf"],
  },
  { syntax: "STM RF TX <hex>", summary: "Transmit one packet", reads: false, boards: ["rf"] },
  {
    syntax: "STM BLU INFO",
    summary: "STM bootloader: CRC, size, write protection",
    reads: true,
    boards: VRF,
  },
  { syntax: "STM BLU R <offset> <n>", summary: "Read bootloader bytes", reads: true, boards: VRF },
];

/** The commands a board's firmware has. */
export function commandsFor(board: BoardKind | undefined): CatalogCommand[] {
  return COMMANDS.filter((command) => {
    if (board === undefined) return true;
    if (board === "arm") return command.boards?.includes("arm") === true;
    return (command.boards ?? STM_BOARDS).includes(board);
  });
}

/** Arm requests (`{"type":"arm","op":…}`) that only read. */
export const ARM_READ_OPS: readonly string[] = ["status", "poses"];
export const ARM_OPS = [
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
] as const;
export type ArmOp = (typeof ARM_OPS)[number];

/** Wi-Fi requests (`{"type":"wifi","op":…}`): `use` and `add` change the board, `ap` reveals its portal password. */
export const WIFI_OPS = ["list", "scan", "use", "add", "ap"] as const;
export type WifiOp = (typeof WIFI_OPS)[number];
export const WIFI_READ_OPS: readonly string[] = ["list", "scan"];

/** Camera resolutions the firmware takes. */
export const CAMERA_RESOLUTIONS = ["QVGA", "VGA", "SVGA", "XGA", "HD", "SXGA", "UXGA"] as const;
