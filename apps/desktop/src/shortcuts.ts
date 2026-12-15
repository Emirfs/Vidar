/**
 * Every rebindable shortcut, once: the key handler, the command palette, tooltips and the Appearance page
 * all read this list. A user's override (`preferences.shortcuts[id]`) replaces all of a command's default
 * combos; "Go to tab N" stays fixed.
 */
import type { Preferences } from "@vidar/protocol";
import { msg } from "./i18n.tsx";
import { useStore } from "./store.tsx";

export const IN_TAURI = "__TAURI_INTERNALS__" in window;
/** In a browser, Ctrl+T and Ctrl+W belong to the browser; the desktop app takes them. */
const NEW_TAB = IN_TAURI ? "mod+t" : "alt+t";
const CLOSE = IN_TAURI ? "mod+w" : "alt+w";

export const SHORTCUTS = [
  { id: "palette", title: msg("Command palette"), combos: ["mod+k"] },
  { id: "new-tab", title: msg("New tab"), combos: [NEW_TAB, ...(IN_TAURI ? ["alt+t"] : ["mod+t"])] },
  { id: "close-pane", title: msg("Close pane"), combos: [CLOSE, ...(IN_TAURI ? ["alt+w"] : ["mod+w"])] },
  { id: "split-right", title: msg("Split right"), combos: ["mod+d", "mod+\\"] },
  { id: "split-down", title: msg("Split down"), combos: ["mod+shift+d", "mod+shift+\\"] },
  { id: "zoom", title: msg("Zoom or restore pane"), combos: ["mod+shift+enter"] },
  { id: "back", title: msg("Back to the previous page"), combos: ["mod+["] },
  { id: "focus-left", title: msg("Focus pane left"), combos: ["alt+arrowleft"] },
  { id: "focus-right", title: msg("Focus pane right"), combos: ["alt+arrowright"] },
  { id: "focus-up", title: msg("Focus pane above"), combos: ["alt+arrowup"] },
  { id: "focus-down", title: msg("Focus pane below"), combos: ["alt+arrowdown"] },
  { id: "next-tab", title: msg("Next tab"), combos: ["ctrl+tab", "alt+]"] },
  { id: "prev-tab", title: msg("Previous tab"), combos: ["ctrl+shift+tab", "alt+["] },
  { id: "sidebar", title: msg("Sidebar: full, icons only or hidden"), combos: ["mod+b"] },
  { id: "right-panel", title: msg("Show or hide the right panel"), combos: ["mod+."] },
  { id: "new-run", title: msg("New run…"), combos: ["mod+n", "alt+n"] },
] as const satisfies readonly { id: string; title: string; combos: readonly string[] }[];

export type ShortcutId = (typeof SHORTCUTS)[number]["id"];

/** True while the Appearance page records new keys: the app's own shortcuts stand aside until then. */
export const shortcutCapture = { active: false };

/** The combos that run a command for this user: their override, else the defaults. */
export function combosFor(id: ShortcutId, overrides: Preferences["shortcuts"]): readonly string[] {
  const override = overrides[id];
  return override ? [override] : (SHORTCUTS.find((s) => s.id === id)?.combos ?? []);
}

/** The combo shown for a command (its first), following the user's override. */
export function useShortcut(id: ShortcutId): string {
  const { workspace } = useStore();
  return combosFor(id, workspace?.preferences.shortcuts ?? {})[0] ?? "";
}

/**
 * The command that already runs `combo` for this user, other than `except`; undefined when it is free.
 * "Go to tab N" (`alt+1`…`alt+9`, `mod+1`…`mod+9`) is fixed and counts as taken.
 */
export function takenBy(
  combo: string,
  overrides: Preferences["shortcuts"],
  except?: ShortcutId,
): string | undefined {
  if (/^(?:alt|mod)\+[1-9]$/.test(combo)) return msg("Go to tab N");
  return SHORTCUTS.find((s) => s.id !== except && combosFor(s.id, overrides).includes(combo))?.title;
}
