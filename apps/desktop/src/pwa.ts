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

/** How often a refused remote app asks whether the service serves a newer build. */
const NEW_BUILD_POLL_MS = 15_000;

/** The built script a page loads: Vite names it after its content, so a new build has a new name. */
function entryScript(html: Document): string | null {
  return html.querySelector('script[type="module"][src]')?.getAttribute("src") ?? null;
}

/**
 * After the service refused this app's protocol: on the remote listener, reloads once the service serves
 * a different build. The service builds the web app again at start after an update (`web-app.ts` in the
 * service), so a phone left open gets the new app by itself. Returns the stop function.
 */
export function reloadOnNewBuild(): () => void {
  if (!servedRemotely || lookSocket !== undefined) return () => {};
  const current = entryScript(document);
  const check = async () => {
    try {
      const response = await fetch("/", { cache: "no-store" });
      if (!response.ok) return;
      const served = entryScript(new DOMParser().parseFromString(await response.text(), "text/html"));
      if (served !== null && served !== current) window.location.reload();
    } catch {
      // Unreachable now; the next check asks again.
    }
  };
  void check();
  const timer = window.setInterval(() => void check(), NEW_BUILD_POLL_MS);
  return () => window.clearInterval(timer);
}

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
