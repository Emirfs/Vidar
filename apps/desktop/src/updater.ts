/**
 * Updates from GitHub Releases (ADR 0044). The installed desktop app looks for a newer release at start,
 * every 5 minutes and when its window comes back, downloads it in the background, and then asks before it
 * restarts (the prompt, or the version in the status bar). On "Restart now" it
 * first asks the service to move to the same release (`service_update`), so the two never speak different
 * protocol versions, then installs and opens the new app. Outside Tauri, and in a dev build, it does nothing.
 */
import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useSyncExternalStore } from "react";
import { IN_TAURI } from "./shortcuts.ts";

/** Updates are only for the installed app: a dev build has no release to move to. */
export const UPDATES_ENABLED = IN_TAURI && !import.meta.env.DEV;

const FIRST_CHECK_MS = 3_000;
/** A release reaches the app within minutes of its installer being built. */
const CHECK_EVERY_MS = 5 * 60 * 1000;
/** Coming back to the window checks again, at most this often. */
const FOCUS_CHECK_AFTER_MS = 60 * 1000;

export type UpdateState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "current"; checkedAt: number }
  | { phase: "downloading"; version: string }
  /** Downloaded; waits for the owner's word. `later` hides the prompt until the next start or check. */
  | { phase: "ready"; version: string; notes?: string; later: boolean }
  | { phase: "installing"; version: string; step: "service" | "app" }
  /** `service`: the service refused to move, so the app was not installed (it may still be, alone). */
  | { phase: "failed"; version?: string; error: string; service?: boolean };

let state: UpdateState = { phase: "idle" };
let lastCheck = 0;
let pending: Update | undefined;
let appVersion = "";
const listeners = new Set<() => void>();

function set(next: UpdateState): void {
  state = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The update as it is now; `useUpdate` follows it in React. */
export const currentUpdate = (): UpdateState => state;
export const useUpdate = (): UpdateState => useSyncExternalStore(subscribe, currentUpdate);
export const useAppVersion = (): string => useSyncExternalStore(subscribe, () => appVersion);

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Looks for a newer release now and downloads it; quiet when there is none. */
export async function checkForUpdate(): Promise<void> {
  if (!UPDATES_ENABLED) return;
  if (state.phase === "checking" || state.phase === "downloading" || state.phase === "installing") return;
  if (state.phase === "ready") {
    set({ ...state, later: false });
    return;
  }
  set({ phase: "checking" });
  lastCheck = Date.now();
  try {
    const update = await check();
    if (!update) {
      set({ phase: "current", checkedAt: Date.now() });
      return;
    }
    set({ phase: "downloading", version: update.version });
    await update.download();
    pending = update;
    set({ phase: "ready", version: update.version, notes: update.body, later: false });
  } catch (error) {
    set({ phase: "failed", error: message(error) });
  }
}

/** Hides the prompt; the download stays and the prompt comes back at the next check. */
export function updateLater(): void {
  if (state.phase === "ready") set({ ...state, later: true });
  else if (state.phase === "failed") set({ phase: "idle" });
}

/**
 * Installs the downloaded release. `moveService` asks the service to move to it first and resolves with
 * its refusal, if any; leave it out to install the app alone (no service to reach, or after a refusal).
 */
export async function installUpdate(
  moveService?: (version: string) => Promise<string | undefined>,
): Promise<void> {
  const update = pending;
  if (!update) return;
  const version = update.version;
  if (moveService) {
    set({ phase: "installing", version, step: "service" });
    const refused = await moveService(version);
    if (refused) {
      set({ phase: "failed", version, error: refused, service: true });
      return;
    }
  }
  set({ phase: "installing", version, step: "app" });
  try {
    // On Windows the installer closes the app and opens the new one; elsewhere restart here.
    await update.install();
    await relaunch();
  } catch (error) {
    set({ phase: "failed", version, error: message(error) });
  }
}

/** Learns the app's version and starts the checks; call once when the app starts. */
export function startUpdateChecks(): () => void {
  if (!IN_TAURI) return () => {};
  void getVersion().then((version) => {
    appVersion = version;
    for (const listener of listeners) listener();
  });
  if (!UPDATES_ENABLED) return () => {};
  const first = window.setTimeout(() => void checkForUpdate(), FIRST_CHECK_MS);
  const every = window.setInterval(() => void checkForUpdate(), CHECK_EVERY_MS);
  const onFocus = () => {
    if (Date.now() - lastCheck >= FOCUS_CHECK_AFTER_MS) void checkForUpdate();
  };
  window.addEventListener("focus", onFocus);
  return () => {
    window.clearTimeout(first);
    window.clearInterval(every);
    window.removeEventListener("focus", onFocus);
  };
}
