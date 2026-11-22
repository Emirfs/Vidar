/**
 * WhatsApp through Meta's official Cloud API (https://developers.facebook.com/docs/whatsapp/cloud-api):
 * a business phone number sends through the Graph API with an access token, and incoming messages arrive
 * as webhook calls. Meta must reach the webhook over public HTTPS, while the service listens on 127.0.0.1
 * only: until remote access exists (F7), a tunnel has to forward the public address to the service.
 * Sending works without it.
 *
 * Every webhook call is checked: the subscription handshake (GET) must carry the verify token, and every
 * delivery (POST) must be signed with the app secret (`X-Hub-Signature-256`, HMAC-SHA256 of the raw body).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { WhatsAppIncoming, WhatsAppLink, WhatsAppLinkEvents } from "./link.ts";

export const GRAPH_API = "https://graph.facebook.com/v23.0";

export interface CloudCredentials {
  /** A permanent (system user) or temporary access token with `whatsapp_business_messaging`. */
  token: string;
  /** The business number's id in WhatsApp Manager (not the phone number itself). */
  phoneNumberId: string;
  /** The Meta app's secret, which signs every webhook delivery. */
  appSecret: string;
  /** Any string chosen by the user and typed into Meta's webhook settings too. */
  verifyToken: string;
}

/** A failed Graph API call. `code` is Meta's error code (190: the token is invalid or expired). */
export class CloudApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
  }
}

function sameText(given: string, wanted: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(wanted);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The `X-Hub-Signature-256` header Meta sends with a body, for `appSecret`. */
export function webhookSignature(appSecret: string, body: Uint8Array | string): string {
  return `sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}`;
}

interface WebhookMessage {
  from: string;
  id: string;
  type: string;
  text?: { body?: string };
  audio?: { id: string; mime_type?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
  context?: { id?: string };
}

interface WebhookValue {
  metadata?: { phone_number_id?: string };
  contacts?: { wa_id?: string; profile?: { name?: string } }[];
  messages?: WebhookMessage[];
}

export class CloudLink implements WhatsAppLink {
  readonly #credentials: CloudCredentials;
  readonly #base: string;
  readonly #events: WhatsAppLinkEvents;
  #stopped = false;

  constructor(options: { credentials: CloudCredentials; events: WhatsAppLinkEvents; apiBase?: string }) {
    this.#credentials = options.credentials;
    this.#events = options.events;
    this.#base = (options.apiBase ?? GRAPH_API).replace(/\/+$/, "");
  }

  /** Asks Meta for the business number: proves the token and the number id belong together. */
  async phoneNumber(): Promise<{ display: string; name: string }> {
    const number = await this.#call<{ display_phone_number?: string; verified_name?: string }>(
      `${this.#credentials.phoneNumberId}?fields=display_phone_number,verified_name`,
    );
    return { display: number.display_phone_number ?? "", name: number.verified_name ?? "" };
  }

  start(): void {
    this.#events.status({ state: "connecting" });
    this.phoneNumber().then(
      ({ display, name }) => {
        if (this.#stopped) return;
        this.#events.status({
          state: "connected",
          account: {
            chat: this.#credentials.phoneNumberId,
            name: [name, display].filter(Boolean).join(" · "),
          },
        });
      },
      (error: unknown) => {
        if (this.#stopped) return;
        const refused = error instanceof CloudApiError && (error.code === 190 || error.status === 401);
        this.#events.status({
          state: "error",
          error: refused
            ? "Meta refused the access token. Paste a new one."
            : error instanceof Error
              ? error.message
              : String(error),
          fatal: refused,
        });
      },
    );
  }

  async stop(): Promise<void> {
    this.#stopped = true;
  }

  async logout(): Promise<void> {
    this.#stopped = true;
  }

  redact(text: string): string {
    const { token, appSecret } = this.#credentials;
    return [token, appSecret].reduce(
      (out, secret) => (secret ? out.replaceAll(secret, "<secret>") : out),
      text,
    );
  }

  async sendText(chat: string, text: string, options: { replyTo?: string } = {}): Promise<string> {
    return this.#send(chat, {
      type: "text",
      text: { body: text, preview_url: false },
      ...(options.replyTo ? { context: { message_id: options.replyTo } } : {}),
    });
  }

  async sendVoice(chat: string, ogg: Uint8Array): Promise<string> {
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", "audio/ogg");
    form.set("file", new Blob([ogg], { type: "audio/ogg" }), "voice.ogg");
    const media = await this.#call<{ id: string }>(`${this.#credentials.phoneNumberId}/media`, {
      method: "POST",
      body: form,
    });
    return this.#send(chat, { type: "audio", audio: { id: media.id } });
  }

  /** Downloads a media file a message carries: Meta first says where, then serves it to the token. */
  async download(mediaId: string): Promise<Uint8Array> {
    const media = await this.#call<{ url: string }>(mediaId);
    const response = await fetch(media.url, {
      headers: { authorization: `Bearer ${this.#credentials.token}` },
    });
    if (!response.ok)
      throw new CloudApiError(`Downloading a voice note failed (${response.status}).`, response.status);
    return new Uint8Array(await response.arrayBuffer());
  }

  /**
   * Answers a call to the webhook address: the subscription handshake, or a signed delivery whose messages
   * for this business number go to `events.message`. Anything unsigned or for another number changes nothing.
   */
  async handleWebhook(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET") {
      const verified =
        url.searchParams.get("hub.mode") === "subscribe" &&
        sameText(url.searchParams.get("hub.verify_token") ?? "", this.#credentials.verifyToken);
      return verified
        ? new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 })
        : new Response("Forbidden", { status: 403 });
    }
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const body = new Uint8Array(await request.arrayBuffer());
    const signature = request.headers.get("x-hub-signature-256") ?? "";
    if (!sameText(signature, webhookSignature(this.#credentials.appSecret, body)))
      return new Response("Bad signature", { status: 401 });
    let payload: { entry?: { changes?: { value?: WebhookValue }[] }[] };
    try {
      payload = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return new Response("Bad JSON", { status: 400 });
    }
    for (const entry of payload.entry ?? [])
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (value?.metadata?.phone_number_id !== this.#credentials.phoneNumberId) continue;
        for (const message of value.messages ?? []) {
          const incoming = this.#incoming(message, value);
          if (incoming && !this.#stopped) this.#events.message(incoming);
        }
      }
    // Meta retries anything but 200, so every accepted delivery is acknowledged at once.
    return new Response("OK", { status: 200 });
  }

  #incoming(message: WebhookMessage, value: WebhookValue): WhatsAppIncoming | undefined {
    const text =
      message.text?.body ??
      message.button?.text ??
      message.interactive?.button_reply?.title ??
      message.interactive?.list_reply?.title;
    const audio = message.audio;
    if (text === undefined && !audio) return undefined;
    const name = value.contacts?.find((contact) => contact.wa_id === message.from)?.profile?.name;
    return {
      id: message.id,
      chat: message.from,
      ...(name ? { name } : {}),
      ...(text === undefined ? {} : { text }),
      ...(audio
        ? { voice: { mime: audio.mime_type ?? "audio/ogg", load: () => this.download(audio.id) } }
        : {}),
      ...(message.context?.id ? { replyTo: message.context.id } : {}),
      self: false,
    };
  }

  async #send(to: string, message: object): Promise<string> {
    const sent = await this.#call<{ messages?: { id: string }[] }>(
      `${this.#credentials.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, ...message }),
      },
    );
    return sent.messages?.[0]?.id ?? "";
  }

  async #call<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.#base}/${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          authorization: `Bearer ${this.#credentials.token}`,
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new CloudApiError(this.redact(`Meta's Graph API is not reachable: ${reason}`), 0);
    }
    const answer = (await response.json().catch(() => ({}))) as T & {
      error?: { message?: string; code?: number };
    };
    if (!response.ok || answer.error) {
      const message = answer.error?.message ?? `Meta answered ${response.status}.`;
      throw new CloudApiError(this.redact(message), response.status, answer.error?.code);
    }
    return answer;
  }
}
