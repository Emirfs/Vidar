/**
 * Web Push on the phone app (ADR 0039): the browser subscribes with its push service using the service's
 * VAPID key, and hands the subscription to the service, which then sends what the inbox and the devices
 * have to say while the app is closed. The service worker (`public/sw.js`) shows each message and opens
 * its view on a tap.
 *
 * Only a page served by the remote listener over HTTPS can do this: browsers allow push only to a service
 * worker, which only exists there (`pwa.ts`).
 */
import type { PushView } from "@vidar/protocol";
import { servedRemotely } from "./pwa.ts";

/** ok: this page can subscribe · local: the desktop app or the dev server · unsupported: this browser cannot. */
export type PushSupport = "ok" | "local" | "insecure" | "unsupported";

export function pushSupport(): PushSupport {
  if (!servedRemotely) return "local";
  if (!window.isSecureContext) return "insecure";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || typeof Notification === "undefined")
    return "unsupported";
  return "ok";
}

/** How long turning push on waits for the app's service worker. */
const WORKER_WAIT_MS = 10_000;

/** The endpoint this browser subscribed with, remembered so the page knows the push is its own. */
const ENDPOINT_KEY = "vidar.push.endpoint";

export function rememberedEndpoint(): string | undefined {
  return localStorage.getItem(ENDPOINT_KEY) ?? undefined;
}

/** Whether the service sends this browser's subscription its news: then the page stays quiet itself. */
export function pushOnHere(view: PushView | undefined): boolean {
  const endpoint = rememberedEndpoint();
  return endpoint !== undefined && (view?.subscriptions.some((sub) => sub.endpoint === endpoint) ?? false);
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.length) return false;
  const bytes = new Uint8Array(a);
  return bytes.every((byte, index) => byte === b[index]);
}

export interface BrowserSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Asks for the permission (a click must lead here), then subscribes this browser with the service's key,
 * replacing a subscription made with another key. Throws with what stopped it.
 */
export async function subscribeHere(publicKey: string): Promise<BrowserSubscription> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("denied");
  // `ready` never settles when the worker failed to install; say so instead of waiting for ever.
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) =>
      window.setTimeout(() => reject(new Error("no-worker")), WORKER_WAIT_MS),
    ),
  ]);
  const key = keyBytes(publicKey);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) throw new Error("The browser gave no push keys.");
  localStorage.setItem(ENDPOINT_KEY, json.endpoint);
  return { endpoint: json.endpoint, p256dh, auth };
}

/** Drops this browser's subscription with its push service; the service is told separately. */
export async function unsubscribeHere(): Promise<void> {
  localStorage.removeItem(ENDPOINT_KEY);
  const registration = await navigator.serviceWorker?.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  await subscription?.unsubscribe();
}
