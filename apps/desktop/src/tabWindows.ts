/**
 * Which window shows which tab, so tabs work like a browser's: one torn off the tab bar opens in a window
 * of its own, and a tab moves between windows by dragging it from one tab bar to another.
 *
 * The layout is the service's and shared by every window and device (ADR 0007). Which window of this
 * computer shows a tab is this computer's alone, so it lives in localStorage, which every window of the
 * app shares (and whose `storage` event tells the others at once). A tab that no open window claims
 * belongs to the main window: after a restart, or when a window was lost, its tabs are back there.
 */
import type { Layout, LayoutTab } from "@vidar/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IN_TAURI } from "./shortcuts.ts";

export const MAIN_WINDOW = "main";
const OWNERS_KEY = "vidar.tabWindows";
const BEAT_PREFIX = "vidar.windowBeat.";
const CALL_KEY = "vidar.windowCall";
/** A window just asked for counts as open for this long while it starts. */
export const STARTING_MS = 15_000;
/** A browser window that has not said it is still open for this long is gone. */
const BEAT_STALE_MS = 90_000;
const BEAT_EVERY_MS = 20_000;
const LABEL = /^tab-[a-z0-9]{4,16}$/;

/** A tab claimed by a window other than the main one, and when. */
export interface Claim {
  window: string;
  at: number;
}
export type Owners = Readonly<Record<string, Claim>>;

/** This window's name: `main`, or `tab-…` for a window a tab was torn off into. */
export const WINDOW_LABEL: string = (() => {
  if (IN_TAURI) {
    const label = (window as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } })
      .__TAURI_INTERNALS__?.metadata?.currentWindow?.label;
    return label && LABEL.test(label) ? label : MAIN_WINDOW;
  }
  const label = new URLSearchParams(window.location.search).get("window");
  return label && LABEL.test(label) ? label : MAIN_WINDOW;
})();

export const newWindowLabel = (): string => `tab-${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;

/** The window that shows a tab: its claim while that window is open (or still starting), else the main one. */
export function windowOf(
  tabId: string,
  owners: Owners,
  open: (label: string) => boolean,
  now: number,
): string {
  const claim = owners[tabId];
  if (!claim || claim.window === MAIN_WINDOW) return MAIN_WINDOW;
  return open(claim.window) || now - claim.at < STARTING_MS ? claim.window : MAIN_WINDOW;
}

/** The tabs a window shows, in the layout's order. */
export function tabsOf(
  layout: Layout,
  owners: Owners,
  label: string,
  open: (label: string) => boolean,
  now: number,
): LayoutTab[] {
  return layout.tabs.filter((tab) => windowOf(tab.id, owners, open, now) === label);
}

/** The other windows that show tabs, each with its tabs, the main window first. */
export function otherWindows(
  layout: Layout,
  owners: Owners,
  label: string,
  open: (label: string) => boolean,
  now: number,
): { label: string; tabs: LayoutTab[] }[] {
  const byWindow = new Map<string, LayoutTab[]>();
  for (const tab of layout.tabs) {
    const owner = windowOf(tab.id, owners, open, now);
    if (owner !== label) byWindow.set(owner, [...(byWindow.get(owner) ?? []), tab]);
  }
  return [...byWindow]
    .map(([window, tabs]) => ({ label: window, tabs }))
    .sort((a, b) => Number(b.label === MAIN_WINDOW) - Number(a.label === MAIN_WINDOW));
}

function readOwners(): Owners {
  try {
    const saved = JSON.parse(localStorage.getItem(OWNERS_KEY) ?? "{}") as unknown;
    if (!saved || typeof saved !== "object") return {};
    const owners: Record<string, Claim> = {};
    for (const [tabId, claim] of Object.entries(saved as Record<string, unknown>)) {
      const c = claim as Partial<Claim> | null;
      if (c && typeof c.window === "string" && typeof c.at === "number")
        owners[tabId] = { window: c.window, at: c.at };
    }
    return owners;
  } catch {
    return {};
  }
}

const listeners = new Set<(owners: Owners) => void>();

function writeOwners(change: (owners: Owners) => Owners): void {
  const next = change(readOwners());
  try {
    localStorage.setItem(OWNERS_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the tabs stay where they are.
  }
  for (const listener of listeners) listener(next);
}

/** Gives tabs to a window; the main window's tabs need no claim. */
export function claimTabs(tabIds: readonly string[], label: string): void {
  if (tabIds.length === 0) return;
  writeOwners((owners) => {
    const next = { ...owners };
    const at = Date.now();
    for (const tabId of tabIds) {
      if (label === MAIN_WINDOW) delete next[tabId];
      else next[tabId] = { window: label, at };
    }
    return next;
  });
}

/** Lets go of every tab a window claims: they are the main window's again. */
export function releaseWindow(label: string): void {
  writeOwners((owners) =>
    Object.fromEntries(Object.entries(owners).filter(([, claim]) => claim.window !== label)),
  );
}

/**
 * Forgets claims on tabs the service's layout no longer has. A fresh claim stays: its tab may be one a
 * window just made and has not sent yet.
 */
function pruneOwners(saved: Layout, now: number): void {
  const ids = new Set(saved.tabs.map((tab) => tab.id));
  const keep = ([tabId, claim]: [string, Claim]) => ids.has(tabId) || now - claim.at < STARTING_MS;
  if (Object.entries(readOwners()).every(keep)) return;
  writeOwners((current) => Object.fromEntries(Object.entries(current).filter(keep)));
}

/**
 * Opens a window of the app for a tab torn off: near the point the tab was dropped (screen pixels), or a
 * little below and right of this window. In a browser it is a popup.
 */
export async function openWindow(label: string, at?: { x: number; y: number }): Promise<void> {
  const width = Math.max(640, Math.round(window.outerWidth * 0.75));
  const height = Math.max(480, Math.round(window.outerHeight * 0.75));
  const x = Math.round(at ? at.x - 120 : window.screenX + 48);
  const y = Math.round(at ? at.y - 18 : window.screenY + 48);
  if (!IN_TAURI) {
    window.open(
      `${window.location.pathname}?window=${label}`,
      label,
      `popup,width=${width},height=${height},left=${x},top=${y}`,
    );
    return;
  }
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const created = new WebviewWindow(label, {
    url: "index.html",
    title: "Vidar",
    width,
    height,
    x,
    y,
    minWidth: 380,
    minHeight: 480,
    // As the main window (tauri.conf.json): the tab strip is the title bar, and drags stay the page's.
    decorations: false,
    shadow: true,
    dragDropEnabled: false,
  });
  void created.once("tauri://error", (event) =>
    console.warn("The window could not be opened:", event.payload),
  );
}

interface Placed {
  isMinimized(): Promise<boolean>;
  outerPosition(): Promise<{ x: number; y: number }>;
  outerSize(): Promise<{ width: number; height: number }>;
}

/**
 * Where a tab dragged off the tab bar was dropped, when nothing took the drop: over another window of the
 * app (its label), or outside this window. The desktop app asks the shell where the cursor is and where
 * each window lies, so this does not depend on the drag reaching the other window's page; a browser has
 * only the drag event's own answer (`outside`).
 */
export async function dropTarget(outside: boolean): Promise<{ window?: string; outside: boolean }> {
  if (!IN_TAURI) return { outside };
  try {
    const { cursorPosition, getCurrentWindow } = await import("@tauri-apps/api/window");
    const { getAllWebviewWindows } = await import("@tauri-apps/api/webviewWindow");
    const at = await cursorPosition();
    const under = async (win: Placed) => {
      if (await win.isMinimized()) return false;
      const [box, size] = await Promise.all([win.outerPosition(), win.outerSize()]);
      return at.x >= box.x && at.y >= box.y && at.x < box.x + size.width && at.y < box.y + size.height;
    };
    // This window first: where it overlaps another, the drop was on this one.
    if (await under(getCurrentWindow())) return { outside: false };
    for (const win of await getAllWebviewWindows())
      if (win.label !== WINDOW_LABEL && (await under(win))) return { window: win.label, outside: true };
    return { outside: true };
  } catch {
    return { outside };
  }
}

/** Brings another window of the app to the front (desktop app only). */
async function focusWindow(label: string): Promise<void> {
  if (!IN_TAURI) return;
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const win = await WebviewWindow.getByLabel(label);
  if (!win) return;
  await win.unminimize().catch(() => {});
  await win.setFocus().catch(() => {});
}

/** Asks another window to show one of its tabs, and brings it to the front. */
export function showInWindow(label: string, tabId: string): void {
  try {
    localStorage.setItem(CALL_KEY, JSON.stringify({ to: label, show: tabId, nonce: crypto.randomUUID() }));
  } catch {
    // Without storage the other window is only brought forward.
  }
  void focusWindow(label);
}

/** Labels of the app's open windows: the shell's list in the desktop app, recent heartbeats in a browser. */
function useOpenWindows(): ReadonlySet<string> {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([MAIN_WINDOW, WINDOW_LABEL]));
  useEffect(() => {
    let live = true;
    const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
      a.size === b.size && [...a].every((label) => b.has(label));
    const read = async () => {
      let labels: string[];
      if (IN_TAURI) {
        const { getAllWebviewWindows } = await import("@tauri-apps/api/webviewWindow");
        labels = (await getAllWebviewWindows()).map((win) => win.label);
      } else {
        const now = Date.now();
        labels = [MAIN_WINDOW, WINDOW_LABEL];
        const keys = Object.keys(localStorage).filter((key) => key.startsWith(BEAT_PREFIX));
        for (const key of keys) {
          if (now - Number(localStorage.getItem(key)) < BEAT_STALE_MS)
            labels.push(key.slice(BEAT_PREFIX.length));
          // A window that went without saying so (closed with its browser) leaves its last beat behind.
          else if (WINDOW_LABEL === MAIN_WINDOW) localStorage.removeItem(key);
        }
      }
      const next = new Set(labels);
      if (live) setOpen((current) => (same(current, next) ? current : next));
    };
    void read().catch(() => {});
    const timer = window.setInterval(() => void read().catch(() => {}), 2000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  // A browser window says now and then that it is still open, and lets go of its tabs when it closes.
  useEffect(() => {
    if (IN_TAURI || WINDOW_LABEL === MAIN_WINDOW) return;
    const key = BEAT_PREFIX + WINDOW_LABEL;
    const beat = () => localStorage.setItem(key, String(Date.now()));
    beat();
    const timer = window.setInterval(beat, BEAT_EVERY_MS);
    // Leaving the page may be a reload, which beats again at once: the beat is only made to run out soon,
    // so a closed window's tabs are back in the main one a few seconds later and a reloaded one keeps them.
    const gone = () => localStorage.setItem(key, String(Date.now() - BEAT_STALE_MS + 5000));
    window.addEventListener("pagehide", gone);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pagehide", gone);
    };
  }, []);
  return open;
}

export interface TabWindows {
  /** This window's label. */
  me: string;
  /** The tabs this window shows. */
  mine: LayoutTab[];
  /** The window that shows a tab. */
  windowOf(tabId: string): string;
  /** The other windows that show tabs, the main window first. */
  others: { label: string; tabs: LayoutTab[] }[];
}

/**
 * This window's share of the layout, kept current as other windows claim and let go of tabs. `onShow` is
 * called when another window asks this one to show a tab.
 */
export function useTabWindows(
  layout: Layout,
  /** The service's copy of the layout, once it is here: claims are checked against it, never a draft. */
  saved: Layout | undefined,
  onShow: (tabId: string) => void,
): TabWindows {
  const [owners, setOwners] = useState<Owners>(readOwners);
  const open = useOpenWindows();
  const onShowRef = useRef(onShow);
  onShowRef.current = onShow;
  // Claims of a window still starting run out after STARTING_MS; look again then.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 2000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    listeners.add(setOwners);
    const onStorage = (event: StorageEvent) => {
      if (event.key === OWNERS_KEY) setOwners(readOwners());
      if (event.key === CALL_KEY && event.newValue) {
        try {
          const call = JSON.parse(event.newValue) as { to?: string; show?: string };
          if (call.to === WINDOW_LABEL && typeof call.show === "string") onShowRef.current(call.show);
        } catch {
          // Not a call this window understands.
        }
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(setOwners);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  // Claims on closed tabs are dropped once the service's layout is here.
  useEffect(() => {
    if (saved) pruneOwners(saved, Date.now());
  }, [saved]);

  const isOpen = useCallback((label: string) => open.has(label), [open]);
  return useMemo(
    () => ({
      me: WINDOW_LABEL,
      mine: tabsOf(layout, owners, WINDOW_LABEL, isOpen, now),
      windowOf: (tabId: string) => windowOf(tabId, owners, isOpen, now),
      others: otherWindows(layout, owners, WINDOW_LABEL, isOpen, now),
    }),
    [layout, owners, isOpen, now],
  );
}
