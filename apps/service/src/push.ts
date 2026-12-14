/**
 * Web Push to the phone app (ADR 0039). A paired phone that opened Vidar through remote access subscribes
 * with its browser's push service; the service then posts each message there, encrypted for that browser
 * (RFC 8291, `aes128gcm`) and signed with the service's VAPID key (RFC 8292). The push service wakes the
 * phone's service worker, which shows the notification even while the app is closed.
 *
 * Everything is Bun's own WebCrypto: no dependency. The VAPID private key lives in the credential store
 * (`push:vapid`); a subscription is a row in `push_subscriptions`, removed with its paired device.
 */
import type { Database } from "bun:sqlite";
import type { webcrypto } from "node:crypto";
import {
  type InboxItem,
  PUSH_TOPICS,
  type PushPayload,
  type PushTopic,
  type PushView,
} from "@vidar/protocol";
import { RequestError } from "./runs.ts";

type Jwk = webcrypto.JsonWebKey;

/** Schema v49: one row per subscribed browser, owned by a paired device and its user. */
export const PUSH_MIGRATION = `CREATE TABLE IF NOT EXISTS push_subscriptions (
     endpoint TEXT PRIMARY KEY,
     device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     p256dh TEXT NOT NULL,
     auth TEXT NOT NULL,
     topics TEXT NOT NULL,
     created_at TEXT NOT NULL,
     last_ok_at TEXT,
     last_error TEXT
   ) WITHOUT ROWID;`;

/** The credential store entry holding the VAPID key pair (a JWK of the private key, which carries both). */
export const VAPID_SECRET = "push:vapid";

/**
 * Push services a subscription may point at, so a paired device cannot make the service post to any
 * address it likes: Google (Chrome, Android), Mozilla, Apple and Microsoft.
 */
const PUSH_HOSTS = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
];

/** Who runs this sender, as RFC 8292 asks; deliberately no person's address. */
const VAPID_SUBJECT = "https://vidar.invalid";
/** How long a VAPID token is valid; push services take at most 24 h. */
const VAPID_TTL_S = 12 * 60 * 60;
/** How long the push service keeps a message for a phone that is off. */
const MESSAGE_TTL_S = 24 * 60 * 60;
/** Push services take 4096 bytes of body; the header and the tag take 103, the rest is for the text. */
const MAX_BODY_CHARS = 600;

export interface PushSubscriptionRow {
  endpoint: string;
  deviceId: string;
  userId: string;
  p256dh: string;
  auth: string;
  topics: PushTopic[];
  createdAt: string;
  lastOkAt?: string;
  lastError?: string;
}

export interface PushStore {
  list(userId?: string): PushSubscriptionRow[];
  get(endpoint: string): PushSubscriptionRow | undefined;
  save(row: PushSubscriptionRow): void;
  remove(endpoint: string): boolean;
  result(endpoint: string, at: string, error: string | undefined): void;
}

interface Row {
  endpoint: string;
  device_id: string;
  user_id: string;
  p256dh: string;
  auth: string;
  topics: string;
  created_at: string;
  last_ok_at: string | null;
  last_error: string | null;
}

const topicsOf = (json: string): PushTopic[] => {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? PUSH_TOPICS.filter((topic) => parsed.includes(topic)) : [];
  } catch {
    return [];
  }
};

const fromRow = (row: Row): PushSubscriptionRow => ({
  endpoint: row.endpoint,
  deviceId: row.device_id,
  userId: row.user_id,
  p256dh: row.p256dh,
  auth: row.auth,
  topics: topicsOf(row.topics),
  createdAt: row.created_at,
  ...(row.last_ok_at ? { lastOkAt: row.last_ok_at } : {}),
  ...(row.last_error ? { lastError: row.last_error } : {}),
});

export function pushStore(db: Database): PushStore {
  const all = db.query<Row, []>("SELECT * FROM push_subscriptions ORDER BY created_at");
  const byUser = db.query<Row, [string]>(
    "SELECT * FROM push_subscriptions WHERE user_id=? ORDER BY created_at",
  );
  const one = db.query<Row, [string]>("SELECT * FROM push_subscriptions WHERE endpoint=?");
  const save = db.query(
    `INSERT INTO push_subscriptions(endpoint,device_id,user_id,p256dh,auth,topics,created_at)
     VALUES($endpoint,$device,$user,$p256dh,$auth,$topics,$at)
     ON CONFLICT(endpoint) DO UPDATE SET device_id=$device,user_id=$user,p256dh=$p256dh,auth=$auth,
       topics=$topics,last_error=NULL`,
  );
  const remove = db.query("DELETE FROM push_subscriptions WHERE endpoint=?");
  const ok = db.query("UPDATE push_subscriptions SET last_ok_at=?,last_error=NULL WHERE endpoint=?");
  const failed = db.query("UPDATE push_subscriptions SET last_error=? WHERE endpoint=?");
  return {
    list: (userId) => (userId === undefined ? all.all() : byUser.all(userId)).map(fromRow),
    get: (endpoint) => {
      const row = one.get(endpoint);
      return row ? fromRow(row) : undefined;
    },
    save: (row) => {
      save.run({
        endpoint: row.endpoint,
        device: row.deviceId,
        user: row.userId,
        p256dh: row.p256dh,
        auth: row.auth,
        topics: JSON.stringify(row.topics),
        at: row.createdAt,
      });
    },
    remove: (endpoint) => remove.run(endpoint).changes > 0,
    result: (endpoint, at, error) => {
      if (error === undefined) ok.run(at, endpoint);
      else failed.run(error, endpoint);
    },
  };
}

// --- Bytes ------------------------------------------------------------------------------------------

export function toBase64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(text.replace(/=+$/, ""), "base64url"));
}

const utf8 = (text: string) => new TextEncoder().encode(text);

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A P-256 public key as JWK coordinates, from its uncompressed form (0x04 ‖ x ‖ y). */
function pointJwk(point: Uint8Array): { kty: "EC"; crv: "P-256"; x: string; y: string } {
  if (point.length !== 65 || point[0] !== 4) throw new Error("Not an uncompressed P-256 point.");
  return { kty: "EC", crv: "P-256", x: toBase64url(point.slice(1, 33)), y: toBase64url(point.slice(33)) };
}

/** The uncompressed point (0x04 ‖ x ‖ y) of a P-256 JWK. */
function jwkPoint(jwk: Jwk): Uint8Array<ArrayBuffer> {
  if (!jwk.x || !jwk.y) throw new Error("The key has no public point.");
  return concat(new Uint8Array([4]), fromBase64url(jwk.x), fromBase64url(jwk.y));
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8),
  );
}

// --- Encryption (RFC 8291) --------------------------------------------------------------------------

export interface EncryptOptions {
  /** For tests: the sender's one-time key pair as a private JWK, and the salt. Random otherwise. */
  senderJwk?: Jwk;
  salt?: Uint8Array<ArrayBuffer>;
}

/**
 * Encrypts one message for a browser: the `aes128gcm` body (salt, record size, the sender's one-time
 * public key, then the single record), as RFC 8291 says.
 */
export async function encryptPush(
  plaintext: Uint8Array,
  p256dh: string,
  auth: string,
  options: EncryptOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = fromBase64url(p256dh);
  const authSecret = fromBase64url(auth);
  if (authSecret.length !== 16) throw new Error("The subscription's auth secret is not 16 bytes.");
  const ecdh = { name: "ECDH", namedCurve: "P-256" } as const;
  const uaKey = await crypto.subtle.importKey("jwk", pointJwk(uaPublic), ecdh, false, []);
  let senderPrivate: CryptoKey;
  let senderPublic: Uint8Array<ArrayBuffer>;
  if (options.senderJwk) {
    senderPrivate = await crypto.subtle.importKey("jwk", options.senderJwk, ecdh, false, ["deriveBits"]);
    senderPublic = jwkPoint(options.senderJwk);
  } else {
    const pair = await crypto.subtle.generateKey(ecdh, true, ["deriveBits"]);
    senderPrivate = pair.privateKey;
    senderPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  }
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, senderPrivate, 256),
  );
  const keyInfo = concat(utf8("WebPush: info\0"), uaPublic, senderPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // One record, the last: the text, then the 0x02 delimiter and no padding.
  const record = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))),
  );
  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096);
  return concat(salt, recordSize, new Uint8Array([senderPublic.length]), senderPublic, record);
}

// --- VAPID (RFC 8292) -------------------------------------------------------------------------------

export interface VapidKeys {
  privateKey: CryptoKey;
  /** The uncompressed public point, base64url: what browsers take as `applicationServerKey`. */
  publicKey: string;
}

export async function vapidFromJwk(jwk: Jwk): Promise<VapidKeys> {
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  return { privateKey, publicKey: toBase64url(jwkPoint(jwk)) };
}

export async function newVapidJwk(): Promise<Jwk> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  return crypto.subtle.exportKey("jwk", pair.privateKey);
}

/** The `Authorization` header for one push service: a signed token for its origin and the public key. */
export async function vapidHeader(endpoint: string, keys: VapidKeys, nowS: number): Promise<string> {
  const header = toBase64url(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = toBase64url(
    utf8(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowS + VAPID_TTL_S, sub: VAPID_SUBJECT })),
  );
  const signed = `${header}.${claims}`;
  // WebCrypto signs ECDSA as r ‖ s, which is what a JWS wants.
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    keys.privateKey,
    utf8(signed),
  );
  return `vapid t=${signed}.${toBase64url(new Uint8Array(signature))}, k=${keys.publicKey}`;
}

// --- The sender -------------------------------------------------------------------------------------

/** Whether an endpoint is HTTPS on a known push service. */
export function isPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

interface Secrets {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export interface WebPushOptions {
  store: PushStore;
  secrets: Secrets;
  /** Paired devices' names, for the view. */
  deviceName(deviceId: string): string | undefined;
  /** A subscription was added, removed or its last result changed. */
  changed(): void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
}

export interface PushMessage extends PushPayload {
  topic: PushTopic;
}

export class WebPush {
  #keys: VapidKeys | undefined;
  #loading: Promise<VapidKeys> | undefined;

  constructor(private readonly options: WebPushOptions) {}

  /** Loads the VAPID key pair, making and storing one the first time. */
  async start(): Promise<void> {
    await this.#vapid();
    this.options.changed();
  }

  #vapid(): Promise<VapidKeys> {
    if (this.#keys) return Promise.resolve(this.#keys);
    this.#loading ??= (async () => {
      const stored = await this.options.secrets.get(VAPID_SECRET);
      let jwk: Jwk;
      if (stored) jwk = JSON.parse(stored) as Jwk;
      else {
        jwk = await newVapidJwk();
        await this.options.secrets.set(VAPID_SECRET, JSON.stringify(jwk));
      }
      this.#keys = await vapidFromJwk(jwk);
      return this.#keys;
    })().finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }

  view(userId: string): PushView {
    return {
      ...(this.#keys ? { publicKey: this.#keys.publicKey } : {}),
      subscriptions: this.options.store.list(userId).map((row) => ({
        endpoint: row.endpoint,
        deviceId: row.deviceId,
        deviceName: this.options.deviceName(row.deviceId) ?? row.deviceId,
        topics: row.topics,
        createdAt: row.createdAt,
        ...(row.lastOkAt ? { lastOkAt: row.lastOkAt } : {}),
        ...(row.lastError ? { lastError: row.lastError } : {}),
      })),
    };
  }

  /** Subscribes a paired device's browser for its user. */
  subscribe(
    deviceId: string,
    userId: string,
    params: { endpoint: string; p256dh: string; auth: string; topics: readonly PushTopic[] },
  ): void {
    if (!isPushEndpoint(params.endpoint))
      throw new RequestError("This is not the address of a known push service.");
    if (fromBase64url(params.auth).length !== 16 || fromBase64url(params.p256dh).length !== 65)
      throw new RequestError("The browser's push keys are not valid.");
    const existing = this.options.store.get(params.endpoint);
    this.options.store.save({
      endpoint: params.endpoint,
      deviceId,
      userId,
      p256dh: params.p256dh,
      auth: params.auth,
      topics: PUSH_TOPICS.filter((topic) => params.topics.includes(topic)),
      createdAt: existing?.createdAt ?? new Date(this.#now()).toISOString(),
    });
    this.options.changed();
  }

  #own(endpoint: string, userId: string): ReturnType<PushStore["get"]> & {} {
    const row = this.options.store.get(endpoint);
    if (!row || row.userId !== userId) throw new RequestError("This phone does not get notifications.");
    return row;
  }

  unsubscribe(endpoint: string, userId: string): void {
    this.#own(endpoint, userId);
    this.options.store.remove(endpoint);
    this.options.changed();
  }

  topics(endpoint: string, userId: string, topics: readonly PushTopic[]): void {
    const row = this.#own(endpoint, userId);
    this.options.store.save({ ...row, topics: PUSH_TOPICS.filter((topic) => topics.includes(topic)) });
    this.options.changed();
  }

  /** One test message; throws with the push service's answer when it is refused. */
  async test(endpoint: string, userId: string): Promise<void> {
    const row = this.#own(endpoint, userId);
    const error = await this.#send(row, {
      title: "Vidar",
      body: "Notifications reach this phone.",
      tag: "test",
      view: { page: "inbox" },
    });
    if (error) throw new RequestError(error);
  }

  /** Tells every subscription of `userId` that hears `topic`; never throws. */
  async notify(userId: string, message: PushMessage): Promise<void> {
    const { topic, ...payload } = message;
    const rows = this.options.store.list(userId).filter((row) => row.topics.includes(topic));
    await Promise.all(rows.map((row) => this.#send(row, payload)));
  }

  /** Sends one message; returns why it failed, or undefined. A subscription the service says is gone is removed. */
  async #send(row: PushSubscriptionRow, payload: PushPayload): Promise<string | undefined> {
    const now = this.#now();
    const at = new Date(now).toISOString();
    let error: string | undefined;
    try {
      const keys = await this.#vapid();
      const body = await encryptPush(utf8(JSON.stringify(clip(payload))), row.p256dh, row.auth);
      const response = await (this.options.fetch ?? fetch)(row.endpoint, {
        method: "POST",
        headers: {
          Authorization: await vapidHeader(row.endpoint, keys, Math.floor(now / 1000)),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: String(MESSAGE_TTL_S),
          Urgency: "high",
        },
        body,
      });
      if (response.status === 404 || response.status === 410) {
        this.options.store.remove(row.endpoint);
        this.options.changed();
        return "The phone's browser no longer takes notifications from Vidar; turn them on again on the phone.";
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).trim().slice(0, 200);
        error = `The push service refused it (${response.status}${detail ? `: ${detail}` : ""}).`;
      }
    } catch (failure) {
      error = `The push service could not be reached: ${failure instanceof Error ? failure.message : String(failure)}`;
    }
    const changed = error !== row.lastError || (error === undefined && row.lastOkAt === undefined);
    this.options.store.result(row.endpoint, at, error);
    if (changed) this.options.changed();
    return error;
  }

  #now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

function clip(payload: PushPayload): PushPayload {
  const line = payload.body.trim();
  return {
    ...payload,
    title: payload.title.slice(0, 120),
    body: line.length > MAX_BODY_CHARS ? `${line.slice(0, MAX_BODY_CHARS - 1)}…` : line,
  };
}

/** What an inbox item says on the phone, under which topic, and what a tap on it opens. */
export function pushMessageOfItem(item: InboxItem): PushMessage {
  const topic: PushTopic =
    item.kind === "approval" || item.kind === "goal" || item.kind === "talk"
      ? "waiting"
      : item.kind === "incident"
        ? "devices"
        : "results";
  const view: PushPayload["view"] = item.chatId
    ? { page: "chat", chatId: item.chatId }
    : item.runId
      ? { page: "run", runId: item.runId }
      : item.taskId
        ? { page: "task", taskId: item.taskId }
        : item.thread
          ? { page: "talk", thread: item.thread }
          : item.kind === "day" && item.day
            ? { page: "today", day: item.day }
            : { page: "inbox" };
  return {
    topic,
    title: item.title,
    body: item.detail ?? "",
    tag: item.chatId ? `chat:${item.chatId}` : item.runId ? `run:${item.runId}` : `inbox:${item.id}`,
    view,
  };
}
