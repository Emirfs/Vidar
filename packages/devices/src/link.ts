/**
 * cockpit's side of device protocol v1, like field-device's `FieldCloud`: connections to every broker in the
 * list at once (a board sits on whichever broker it reached last and fails over by itself, so one broker
 * alone could silently lose it), each device's `up` topic subscribed on all of them, requests published on
 * all of them (the board's replay guard drops the duplicates), and replies and events accepted from any.
 * Replies are matched to requests by `id`, so another host talking to the same board (Hermes) does not
 * confuse either side. Anything that does not authenticate, or is stale or replayed, is dropped silently.
 */
import { randomBytes } from "node:crypto";
import {
  EnvelopeError,
  open,
  peekDevice,
  ReplayGuard,
  type SeqClock,
  seal,
  topicDown,
  topicUp,
} from "./envelope.ts";
import { type Broker, MqttClient, type MqttState } from "./mqtt.ts";

/** The public brokers field-device's firmware and host use, in the firmware's order. */
export const BROKERS: readonly Broker[] = [
  { host: "broker.emqx.io", port: 8883, tls: true },
  { host: "broker.hivemq.com", port: 8883, tls: true },
];

/** How long a request waits for its reply by default, like the Python host. */
export const REQUEST_TIMEOUT_MS = 8_000;

/** A request to a board: `type` and its fields; `id`, `seq` and `t` are added when it is sent. */
export type DeviceMessage = Record<string, unknown> & { type: string };

export interface BrokerStatus {
  host: string;
  port: number;
  state: MqttState;
  error?: string;
}

export interface DeviceLinkOptions {
  brokers?: readonly Broker[];
  /** Outgoing `seq` and `t`; persisted by the owner so `seq` grows across restarts. */
  clock: SeqClock;
  /** Part of the MQTT client id, so brokers' logs tell cockpit's connections apart. */
  clientTag?: string;
  keepaliveSeconds?: number;
  retryMs?: { min: number; max: number };
  /** Receiver clock in milliseconds, for the freshness check. */
  now?: () => number;
  /** An `event` body from a board (online, heartbeat, usb_host, …). */
  event(deviceId: string, body: Record<string, unknown>): void;
  /** Any authenticated body from a board (event, reply, …), before it is handled: the board is alive. */
  seen(deviceId: string, body: Record<string, unknown>): void;
  /** A broker connection changed state. */
  brokerStatus?(status: BrokerStatus[]): void;
}

interface Pending {
  deviceId: string;
  resolve(data: Record<string, unknown>): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class DeviceLink {
  readonly #options: DeviceLinkOptions;
  readonly #keys = new Map<string, Buffer>();
  readonly #guards = new Map<string, ReplayGuard>();
  readonly #pending = new Map<string, Pending>();
  readonly #status = new Map<MqttClient, BrokerStatus>();
  #clients: MqttClient[] = [];

  constructor(options: DeviceLinkOptions) {
    this.#options = options;
  }

  /**
   * The devices to listen for, with their keys. Connects when the first device arrives and disconnects when
   * the last one goes: without devices nothing touches the network.
   */
  setDevices(keys: ReadonlyMap<string, Uint8Array>): void {
    for (const id of [...this.#keys.keys()]) {
      if (keys.has(id)) continue;
      this.#keys.delete(id);
      this.#guards.delete(id);
      for (const client of this.#clients) client.unsubscribe(topicUp(id));
      for (const [requestId, pending] of this.#pending)
        if (pending.deviceId === id) this.#settle(requestId)?.reject(new Error(`${id} was removed.`));
    }
    for (const [id, key] of keys) {
      const known = this.#keys.get(id);
      if (known?.equals(key)) continue;
      this.#keys.set(id, Buffer.from(key));
      // A new key starts a new conversation: the old one's sequence numbers mean nothing to it.
      this.#guards.set(id, new ReplayGuard());
      for (const client of this.#clients) client.subscribe(topicUp(id));
    }
    if (this.#keys.size === 0) this.close();
    else if (this.#clients.length === 0) this.#connect();
  }

  /** Each broker connection's state; empty while there are no devices. */
  brokers(): BrokerStatus[] {
    return [...this.#status.values()].map((status) => ({ ...status }));
  }

  /** True while at least one broker connection is up. */
  get connected(): boolean {
    return this.#clients.some((client) => client.connected);
  }

  /**
   * Sends a request and resolves with the reply's `data`. Rejects when no broker connection is up or the
   * board does not answer within `timeoutMs` (offline, or another key).
   */
  request(
    deviceId: string,
    message: DeviceMessage,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const key = this.#keys.get(deviceId);
    if (!key) return Promise.reject(new Error(`Unknown device ${deviceId}.`));
    const id = randomBytes(5).toString("hex");
    const topic = topicDown(deviceId);
    const envelope = seal(key, topic, deviceId, { ...message, id }, this.#options.clock.next());
    const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
    const timer = setTimeout(() => {
      this.#settle(id)?.reject(
        new Error(`${deviceId} did not answer within ${Math.round(timeoutMs / 1000)} s (offline?).`),
      );
    }, timeoutMs);
    this.#pending.set(id, { deviceId, resolve, reject, timer });
    let sent = 0;
    for (const client of this.#clients) if (client.publish(topic, envelope)) sent++;
    if (sent === 0) this.#settle(id)?.reject(new Error("No MQTT broker is connected right now."));
    return promise;
  }

  /** Disconnects from every broker; open requests fail. */
  close(): void {
    for (const client of this.#clients) client.close();
    this.#clients = [];
    this.#status.clear();
    for (const id of [...this.#pending.keys()])
      this.#settle(id)?.reject(new Error("The device link closed."));
    this.#options.brokerStatus?.([]);
  }

  #settle(id: string): Pending | undefined {
    const pending = this.#pending.get(id);
    if (!pending) return undefined;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    return pending;
  }

  #connect(): void {
    const tag = this.#options.clientTag ?? "cockpit";
    for (const broker of this.#options.brokers ?? BROKERS) {
      const client: MqttClient = new MqttClient({
        broker,
        clientId: `fai-${tag}-${randomBytes(4).toString("hex")}`,
        ...(this.#options.keepaliveSeconds === undefined
          ? {}
          : { keepaliveSeconds: this.#options.keepaliveSeconds }),
        ...(this.#options.retryMs === undefined ? {} : { retryMs: this.#options.retryMs }),
        message: (topic, payload) => this.#message(topic, payload.toString("utf8")),
        state: (state, error) => {
          if (!this.#status.has(client) && state === "closed") return;
          this.#status.set(client, {
            host: broker.host,
            port: broker.port,
            state,
            ...(error === undefined ? {} : { error }),
          });
          this.#options.brokerStatus?.(this.brokers());
        },
      });
      for (const id of this.#keys.keys()) client.subscribe(topicUp(id));
      this.#clients.push(client);
      client.start();
    }
  }

  #message(topic: string, envelope: string): void {
    let deviceId: string;
    let body: Record<string, unknown>;
    try {
      deviceId = peekDevice(envelope);
      const key = this.#keys.get(deviceId);
      const guard = this.#guards.get(deviceId);
      if (!key || !guard || topic !== topicUp(deviceId)) return;
      body = open(key, topic, envelope);
      guard.check(body, (this.#options.now ?? Date.now)() / 1000);
    } catch (error) {
      if (error instanceof EnvelopeError) return;
      throw error;
    }
    this.#options.seen(deviceId, body);
    if (body.type === "reply") {
      const pending = typeof body.id === "string" ? this.#pending.get(body.id) : undefined;
      // Only the device a request went to may answer it.
      if (pending?.deviceId !== deviceId) return;
      const data = body.data;
      this.#settle(body.id as string)?.resolve(
        typeof data === "object" && data !== null && !Array.isArray(data)
          ? (data as Record<string, unknown>)
          : {},
      );
    } else if (body.type === "event") {
      this.#options.event(deviceId, body);
    }
  }
}
