/**
 * The parts of this package a browser can load (no Node modules): the boards, the command catalog and the
 * firmware's allow-list with its read-only rule. The desktop app imports `@cockpit/devices/catalog`.
 */
export { DISPLAY_COLUMNS, DISPLAY_ROWS, isAllowedCommand, isReadOnlyCommand } from "./commands.ts";
export * from "./fieldai.ts";
