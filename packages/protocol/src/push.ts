/**
 * Web Push to the phone app (ADR 0039): a paired phone that opened Vidar through remote access subscribes,
 * and the service tells it what the inbox and the devices have to say while the app is closed.
 */
import { z } from "zod";
import { PaneView } from "./layout.ts";
import { request } from "./request.ts";

/** waiting: approvals, questions, goals · devices: device news and incidents · results: everything else. */
export const PushTopic = z.enum(["waiting", "devices", "results"]);
export type PushTopic = z.infer<typeof PushTopic>;

export const PUSH_TOPICS: readonly PushTopic[] = PushTopic.options;

/** One phone's subscription as its user sees it. */
export const PushSubscriptionView = z.object({
  /** The push service's address for this browser; it identifies the subscription. */
  endpoint: z.string(),
  /** The paired device it belongs to (ADR 0014); revoking the device removes it. */
  deviceId: z.string(),
  deviceName: z.string(),
  topics: z.array(PushTopic),
  createdAt: z.iso.datetime(),
  /** The last message the push service took. */
  lastOkAt: z.iso.datetime().optional(),
  /** Why the last one failed, while it is the newest news. */
  lastError: z.string().optional(),
});
export type PushSubscriptionView = z.infer<typeof PushSubscriptionView>;

export const PushView = z.object({
  /** The service's VAPID public key (uncompressed P-256 point, base64url), for `pushManager.subscribe`. */
  publicKey: z.string().optional(),
  /** The asking user's subscriptions. */
  subscriptions: z.array(PushSubscriptionView),
});
export type PushView = z.infer<typeof PushView>;

/**
 * What one push carries, encrypted for the browser; the service worker (`public/sw.js`) shows it. `view`
 * is what a tap opens.
 */
export const PushPayload = z.object({
  title: z.string(),
  body: z.string(),
  /** Notifications with the same tag replace each other (one per device, one per conversation). */
  tag: z.string().optional(),
  view: PaneView.optional(),
});
export type PushPayload = z.infer<typeof PushPayload>;

const base64url = z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/);

/**
 * Subscribes this phone, or changes its keys and topics. Only a paired device on the remote listener may:
 * the subscription belongs to that device.
 */
export const PushSubscribe = request("push_subscribe", {
  endpoint: z.url({ protocol: /^https$/ }),
  /** The browser's `p256dh` key and `auth` secret from `PushSubscription.toJSON().keys`. */
  p256dh: base64url,
  auth: base64url,
  topics: z.array(PushTopic),
});
/** Removes one of the asker's subscriptions. */
export const PushUnsubscribe = request("push_unsubscribe", { endpoint: z.string() });
/** Chooses what one of the asker's subscriptions hears. */
export const PushTopics = request("push_topics", { endpoint: z.string(), topics: z.array(PushTopic) });
/** Sends one test notification to one of the asker's subscriptions; fails with the push service's answer. */
export const PushTest = request("push_test", { endpoint: z.string() });
