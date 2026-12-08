/**
 * The web app as a phone app (PWA). The same build runs in three places:
 *
 * - the desktop window (Tauri) and the dev server, which talk to the service on 127.0.0.1;
 * - a browser that opened the service's remote listener (through Tailscale, a Cloudflare tunnel or the
 *   local network), which talks to that same address and proves it is a paired device with the cookie
 *   the pairing page set (ADR 0014).
 *
 * Only the remote one installs a service worker, which keeps the app's shell (never any data) so the
 * app opens quickly and installs to the home screen.
 */
import { DEFAULT_SERVICE_PORT } from "@vidar/protocol";

declare global {
  interface Window {
    /** Set by the service on its look-only page (ADR 0042 §3B): the path of its read-only socket. */
    __vidarLook?: string;
  }
}

/**
 * The look-only page the tester bot opens on the owner's real Vidar (ADR 0042 §3B): the path of its socket,
 * which the service lets only read. Undefined everywhere else.
 */
export const lookSocket: string | undefined =
  typeof window.__vidarLook === "string" ? window.__vidarLook : undefined;

/** True when this page came from the service's remote listener rather than the desktop app or Vite. */
export const servedRemotely: boolean =
  !import.meta.env.DEV && !("__TAURI_INTERNALS__" in window) && /^https?:$/.test(window.location.protocol);

/** Where the WebSocket is: the remote listener that served this page, else the loopback service. */
export const SERVICE_URL: string =
  import.meta.env.VITE_VIDAR_URL ??
  (servedRemotely
    ? `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}${lookSocket ?? "/ws"}`
    : `ws://127.0.0.1:${DEFAULT_SERVICE_PORT}`);

/** Installs the service worker that caches the app's shell; only on the remote listener. */
export function registerServiceWorker(): void {
  if (!servedRemotely || lookSocket !== undefined || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
    console.warn("The service worker could not be installed:", error);
  });
}

/**
 * After the remote WebSocket failed: if this device is not (or no longer) paired, goes to the pairing
 * page. Returns false when it is paired and the service is just unreachable.
 */
export async function pairAgainIfUnpaired(): Promise<boolean> {
  if (!servedRemotely || lookSocket !== undefined) return false;
  try {
    const response = await fetch("/api/device", { cache: "no-store" });
    if (response.status !== 401) return false;
  } catch {
    return false;
  }
  window.location.assign("/pair");
  return true;
}
