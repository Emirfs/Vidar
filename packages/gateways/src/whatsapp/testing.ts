/**
 * Fakes for WhatsApp tests: a link that stands in for Baileys (a real WhatsApp Web connection cannot run in
 * a test), and a local server that answers like Meta's Graph API for the Cloud API link.
 */
import type { Server } from "bun";
import type { WhatsAppIncoming, WhatsAppLink, WhatsAppLinkEvents, WhatsAppLinkState } from "./link.ts";

export interface FakeSent {
  id: string;
  chat: string;
  text?: string;
  voice?: Uint8Array;
  replyTo?: string;
}

/** Resolves with the first value `find` returns, checking every 20 ms. */
export async function waitFor<T>(find: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error("The fake WhatsApp did not see what the test waited for.");
    await Bun.sleep(20);
  }
}

/** A WhatsApp link without WhatsApp: the test plays the phone (QR, scan, messages) and reads what was sent. */
export class FakeWhatsAppLink implements WhatsAppLink {
  readonly sent: FakeSent[] = [];
  readonly events: WhatsAppLinkEvents;
  started = false;
  stopped = false;
  loggedOut = false;
  #next = 1;

  constructor(events: WhatsAppLinkEvents) {
    this.events = events;
  }

  start(): void {
    this.started = true;
    this.events.status({ state: "connecting" });
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }

  async logout(): Promise<void> {
    this.loggedOut = true;
    this.stopped = true;
  }

  redact(text: string): string {
    return text;
  }

  async sendText(chat: string, text: string, options: { replyTo?: string } = {}): Promise<string> {
    const id = `out${this.#next++}`;
    this.sent.push({ id, chat, text, ...(options.replyTo ? { replyTo: options.replyTo } : {}) });
    return id;
  }

  async sendVoice(chat: string, ogg: Uint8Array): Promise<string> {
    const id = `out${this.#next++}`;
    this.sent.push({ id, chat, voice: ogg });
    return id;
  }

  status(state: WhatsAppLinkState): void {
    this.events.status(state);
  }

  /** A message arrives; returns its id. */
  receive(message: Omit<WhatsAppIncoming, "id" | "self"> & { self?: boolean }): string {
    const id = `in${this.#next++}`;
    this.events.message({ id, self: false, ...message });
    return id;
  }

  /** Text sent to one chat, oldest first. */
  textsTo(chat: string): string[] {
    return this.sent.filter((m) => m.chat === chat && m.text !== undefined).map((m) => m.text as string);
  }
}

export interface FakeGraphCall {
  method: string;
  path: string;
  body: unknown;
}

/** Meta's Graph API for one business number, on a local port. */
export class FakeGraphApi {
  readonly token: string;
  readonly phoneNumberId: string;
  readonly calls: FakeGraphCall[] = [];
  /** Media the fake serves for download, by media id. */
  readonly media = new Map<string, { bytes: Uint8Array; mime: string }>();
  readonly #server: Server<undefined>;
  #next = 1;

  constructor(token = "EAAG-test-token", phoneNumberId = "1100220033") {
    this.token = token;
    this.phoneNumberId = phoneNumberId;
    this.#server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => this.#handle(request) });
  }

  get url(): string {
    return `http://127.0.0.1:${this.#server.port}`;
  }

  /** Text messages sent to `to`, oldest first. */
  textsTo(to: string): string[] {
    return this.calls.flatMap((call) => {
      const body = call.body as { to?: string; type?: string; text?: { body?: string } } | undefined;
      return call.path.endsWith("/messages") && body?.to === to && body.type === "text"
        ? [body.text?.body ?? ""]
        : [];
    });
  }

  /** Voice notes sent to `to` (uploaded media, then an audio message), oldest first. */
  audioTo(to: string): Uint8Array[] {
    return this.calls.flatMap((call) => {
      const body = call.body as { to?: string; type?: string; audio?: { id?: string } } | undefined;
      const media =
        body?.type === "audio" && body.to === to ? this.media.get(body.audio?.id ?? "") : undefined;
      return media ? [media.bytes] : [];
    });
  }

  async stop(): Promise<void> {
    await this.#server.stop(true);
  }

  async #handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/+/, "");
    if (request.headers.get("authorization") !== `Bearer ${this.token}`)
      return Response.json({ error: { message: "Invalid OAuth access token.", code: 190 } }, { status: 401 });
    if (path.startsWith("files/")) {
      const file = this.media.get(path.slice("files/".length));
      return file
        ? new Response(file.bytes, { headers: { "content-type": file.mime } })
        : new Response("", { status: 404 });
    }
    const type = request.headers.get("content-type") ?? "";
    const body =
      request.method !== "POST"
        ? undefined
        : type.includes("multipart/form-data")
          ? Object.fromEntries(await request.formData())
          : await request.json().catch(() => undefined);
    this.calls.push({ method: request.method, path, body });
    if (request.method === "GET" && path === this.phoneNumberId)
      return Response.json({
        id: this.phoneNumberId,
        display_phone_number: "+1 555-0100",
        verified_name: "cockpit test",
      });
    if (request.method === "POST" && path === `${this.phoneNumberId}/messages`)
      return Response.json({ messaging_product: "whatsapp", messages: [{ id: `wamid.${this.#next++}` }] });
    if (request.method === "POST" && path === `${this.phoneNumberId}/media`) {
      const id = `media${this.#next++}`;
      const file = (body as { file?: Blob } | undefined)?.file;
      this.media.set(id, {
        bytes: new Uint8Array((await file?.arrayBuffer()) ?? new ArrayBuffer(0)),
        mime: "audio/ogg",
      });
      return Response.json({ id });
    }
    const media = request.method === "GET" ? this.media.get(path) : undefined;
    if (media) return Response.json({ url: `${this.url}/files/${path}`, mime_type: media.mime, id: path });
    return Response.json({ error: { message: `Unknown path ${path}`, code: 100 } }, { status: 400 });
  }
}

/** A webhook delivery as Meta sends it: one message to `phoneNumberId`. */
export function webhookPayload(
  phoneNumberId: string,
  message: { from: string; id: string; name?: string } & (
    | { text: string; replyTo?: string }
    | { audioId: string; replyTo?: string }
  ),
): string {
  const content =
    "text" in message
      ? { type: "text", text: { body: message.text } }
      : { type: "audio", audio: { id: message.audioId, mime_type: "audio/ogg; codecs=opus", voice: true } };
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550100", phone_number_id: phoneNumberId },
              contacts: [{ wa_id: message.from, profile: { name: message.name ?? "Owner" } }],
              messages: [
                {
                  from: message.from,
                  id: message.id,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  ...content,
                  ...(message.replyTo ? { context: { from: "15550100", id: message.replyTo } } : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  });
}
