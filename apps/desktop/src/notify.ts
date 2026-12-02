/**
 * Desktop notifications: when a chat or run starts waiting for the user, finishes a turn it worked on,
 * or fails (`notices.ts` finds those), while this window is hidden or unfocused.
 *
 * The desktop app shows them through Tauri's notification plugin, a browser through the Web Notification
 * API; anywhere else nothing happens. The sound is a short chime made with Web Audio, so the system's
 * own notification sound is kept off where the platform allows it. Settings are per device (localStorage).
 */

import { getCurrentWindow } from "@tauri-apps/api/window";
import * as tauri from "@tauri-apps/plugin-notification";
import type { PaneView } from "@vidar/protocol";
import { useEffect, useRef } from "react";
import { t } from "./i18n.tsx";
import { type Notice, type NoticeEvent, noticesBetween, type Statuses, statusesOf } from "./notices.ts";
import { IN_TAURI } from "./shortcuts.ts";
import { useStore } from "./store.tsx";

export interface NotifySettings {
  enabled: boolean;
  sound: boolean;
  events: Record<NoticeEvent, boolean>;
}

export const DEFAULT_NOTIFY_SETTINGS: NotifySettings = {
  enabled: true,
  sound: true,
  events: { waiting: true, finished: true, failed: true },
};

const SETTINGS_KEY = "vidar.notifications";

/** This device's settings; anything missing or unreadable keeps its default. */
export function loadNotifySettings(): NotifySettings {
  let stored: Partial<NotifySettings> = {};
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null");
    if (parsed && typeof parsed === "object") stored = parsed;
  } catch {}
  const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
  const events = (stored.events ?? {}) as Partial<Record<NoticeEvent, unknown>>;
  return {
    enabled: flag(stored.enabled, DEFAULT_NOTIFY_SETTINGS.enabled),
    sound: flag(stored.sound, DEFAULT_NOTIFY_SETTINGS.sound),
    events: {
      waiting: flag(events.waiting, true),
      finished: flag(events.finished, true),
      failed: flag(events.failed, true),
    },
  };
}

export function saveNotifySettings(settings: NotifySettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

// --- Sound ------------------------------------------------------------------------------------------

let audio: AudioContext | undefined;

/** Browsers start audio only after a user gesture; the first click or key press in the window unlocks it. */
function unlockAudioOnGesture(): () => void {
  const unlock = () => {
    if (typeof AudioContext === "undefined") return;
    audio ??= new AudioContext();
    void audio.resume();
  };
  const options = { capture: true, once: true } as const;
  window.addEventListener("pointerdown", unlock, options);
  window.addEventListener("keydown", unlock, options);
  return () => {
    window.removeEventListener("pointerdown", unlock, options);
    window.removeEventListener("keydown", unlock, options);
  };
}

/** A short, quiet two-note chime (about half a second). Silent where audio is still locked. */
export function chime(): void {
  if (typeof AudioContext === "undefined") return;
  audio ??= new AudioContext();
  const context = audio;
  if (context.state === "suspended") void context.resume();
  const start = context.currentTime + 0.02;
  // A5 then E6: a rising fifth, soft sine tones with a quick attack and a gentle fade.
  for (const [index, frequency] of [880, 1318.51].entries()) {
    const at = start + index * 0.13;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.07, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.38);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.4);
  }
}

// --- Showing ----------------------------------------------------------------------------------------

export type NotifyPermission = "granted" | "denied" | "default" | "unavailable";

/** Whether this device may show notifications now, without asking. */
export async function notifyPermission(): Promise<NotifyPermission> {
  if (IN_TAURI) return (await tauri.isPermissionGranted()) ? "granted" : "default";
  if (typeof Notification !== "undefined") return Notification.permission;
  return "unavailable";
}

/** Asks for the permission if it was never given; browsers want this from a click. */
export async function requestNotifyPermission(): Promise<NotifyPermission> {
  const now = await notifyPermission();
  if (now !== "default") return now;
  if (IN_TAURI) return (await tauri.requestPermission()) === "granted" ? "granted" : "denied";
  return Notification.requestPermission();
}

/** Opens a conversation in the app; set while the notification hook is mounted. */
let opener: ((view: PaneView) => void) | undefined;

/** Views of the desktop notifications shown, by their id, so a click can open the right one. */
const tauriViews = new Map<number, PaneView>();
const TAURI_VIEWS_KEPT = 50;
let nextTauriId = 1;

async function focusWindow(): Promise<void> {
  if (!IN_TAURI) {
    window.focus();
    return;
  }
  const current = getCurrentWindow();
  await current.unminimize();
  await current.show();
  await current.setFocus();
}

function openFromClick(view: PaneView | undefined): void {
  void focusWindow().catch(() => {});
  if (view) opener?.(view);
}

/** Shows one notification, if this device can and may; returns whether it was shown. */
async function show(title: string, body: string, view?: PaneView): Promise<boolean> {
  if ((await notifyPermission()) !== "granted") return false;
  if (IN_TAURI) {
    const id = nextTauriId++;
    if (view) {
      tauriViews.set(id, view);
      for (const old of tauriViews.keys()) {
        if (tauriViews.size <= TAURI_VIEWS_KEPT) break;
        tauriViews.delete(old);
      }
    }
    tauri.sendNotification({ id, title, body, silent: true });
    return true;
  }
  const options: NotificationOptions = { body, silent: true, icon: "/icons/icon-256.png" };
  try {
    const notification = new Notification(title, options);
    notification.onclick = () => {
      notification.close();
      openFromClick(view);
    };
    return true;
  } catch {
    // Android's Chrome allows notifications only through the service worker, which handles no clicks.
    const registration = await navigator.serviceWorker?.getRegistration();
    if (!registration) return false;
    await registration.showNotification(title, options);
    return true;
  }
}

/** Shows the notices this device's settings let through, with one chime for the lot. */
async function deliver(notices: readonly Notice[], settings: NotifySettings): Promise<void> {
  const wanted = notices.filter((notice) => settings.events[notice.event]);
  if (wanted.length === 0) return;
  const shown = await Promise.all(wanted.map((notice) => show(notice.title, notice.body, notice.view)));
  if (settings.sound && shown.some(Boolean)) chime();
}

/** The settings page's "Send test notification": shown even while the window has focus. */
export async function sendTestNotification(sound: boolean): Promise<NotifyPermission> {
  const permission = await requestNotifyPermission();
  if (permission !== "granted") return permission;
  await show("Vidar", t("Notifications work on this device."));
  if (sound) chime();
  return permission;
}

/**
 * Watches the workspace and raises notices while the window is hidden or unfocused. Mount once; `open`
 * shows a conversation, for a click on its notification.
 */
export function useNotifications(
  open: (view: PaneView) => void,
  /** Off in the windows tabs were torn off into: only the main window notifies, so nothing comes twice. */
  enabled = true,
): void {
  const { workspace, chatMessages } = useStore();
  const openRef = useRef(open);
  openRef.current = open;
  const messagesRef = useRef(chatMessages);
  messagesRef.current = chatMessages;
  const seen = useRef<Statuses | undefined>(undefined);

  useEffect(() => {
    opener = (view) => openRef.current(view);
    const stopUnlock = unlockAudioOnGesture();
    // Desktop clicks are reported only for notifications shown while a listener exists.
    const listening =
      IN_TAURI && enabled
        ? tauri
            .onAction((event) => {
              const id = event.notification?.id;
              openFromClick(id === undefined ? undefined : tauriViews.get(id));
            })
            .catch(() => undefined)
        : undefined;
    return () => {
      opener = undefined;
      stopUnlock();
      void listening?.then((listener) => listener?.unregister());
    };
  }, [enabled]);

  useEffect(() => {
    if (!workspace) return;
    const notices = noticesBetween(seen.current, workspace, messagesRef.current);
    seen.current = statusesOf(workspace);
    // Only while the window is hidden or unfocused: an open window already shows what changed.
    if (!enabled || notices.length === 0 || (!document.hidden && document.hasFocus())) return;
    const settings = loadNotifySettings();
    if (settings.enabled) void deliver(notices, settings).catch(() => {});
  }, [workspace, enabled]);
}
