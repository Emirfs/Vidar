/**
 * The WhatsApp gateway in the service, with either adapter the user picks:
 *
 * - **Baileys** links cockpit to the user's own WhatsApp account as a linked device, by a QR code shown on
 *   the Gateways page. Unless another number is paired, the owner is the account itself: cockpit reads and
 *   writes the "Message yourself" chat. The session lives in `<data>/whatsapp`. Unofficial: WhatsApp may ban
 *   numbers that use it.
 * - **Cloud API** sends from a Meta business number; the owner is the number that sent the pairing code.
 *   Incoming messages reach the service as webhook calls on `webhookPath`, which needs a public HTTPS address:
 *   remote access behind a tunnel (ADR 0014). The access token, app secret and verify token live in the OS credential store
 *   under `gateway:whatsapp`.
 *
 * What the owner is told and can ask is `Gateway` (gateway.ts), shared with Telegram. WhatsApp has no
 * buttons: approvals and questions come with numbered choices ("1 = Allow, 2 = Deny").
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  BaileysLink,
  type CloudCredentials,
  CloudLink,
  type Messenger,
  type WhatsAppIncoming,
  type WhatsAppLink,
  type WhatsAppLinkEvents,
  type WhatsAppLinkState,
  whatsappMessenger,
} from "@cockpit/gateways";
import type { SecretStore } from "@cockpit/llm";
import type { GatewayNotify, WhatsAppAdapter, WhatsAppConnect, WhatsAppView } from "@cockpit/protocol";
import QRCode from "qrcode";
import {
  errorText,
  Gateway,
  type GatewayServices,
  type GatewaySettings,
  helpText,
  PairingCode,
  readSettings,
} from "./gateway.ts";
import { RequestError } from "./runs.ts";

/** Name of the Cloud API's secrets (JSON) in the OS credential store. */
export const CLOUD_SECRET = "gateway:whatsapp";
/** Row of the gateway's settings in the `gateways` table. */
const GATEWAY_ID = "whatsapp";
export const DEFAULT_WEBHOOK_PATH = "/webhooks/whatsapp";

const START = /^\/start\s+([\w-]{1,64})\s*$/;

/** The paired chat. `alt` is the same chat under its other id (Baileys: phone-number JID and LID). */
interface WhatsAppOwner {
  chat: string;
  alt?: string;
  name: string;
}

interface WhatsAppConfig extends GatewaySettings {
  adapter?: WhatsAppAdapter;
  owner?: WhatsAppOwner;
  /** Cloud API: the business number the owner was paired through. */
  phoneNumberId?: string;
  webhookPath?: string;
}

function readConfig(stored: unknown): WhatsAppConfig {
  const value = (typeof stored === "object" && stored !== null ? stored : {}) as Record<string, unknown>;
  const owner = value.owner as Record<string, unknown> | undefined;
  return {
    ...readSettings(value),
    ...(value.adapter === "baileys" || value.adapter === "cloud" ? { adapter: value.adapter } : {}),
    ...(owner && typeof owner.chat === "string" && typeof owner.name === "string"
      ? {
          owner: {
            chat: owner.chat,
            name: owner.name,
            ...(typeof owner.alt === "string" ? { alt: owner.alt } : {}),
          },
        }
      : {}),
    ...(typeof value.phoneNumberId === "string" ? { phoneNumberId: value.phoneNumberId } : {}),
    ...(typeof value.webhookPath === "string" ? { webhookPath: value.webhookPath } : {}),
  };
}

export interface WhatsAppDeps {
  services: GatewayServices;
  secrets: SecretStore;
  /** Where Baileys keeps its session: `<dir>/session`. */
  dir: string;
  /** The gateway's view or configuration changed. */
  changed(): void;
  /** Makes the Baileys link; a fake in tests (a real WhatsApp Web connection cannot run there). */
  baileys?: (events: WhatsAppLinkEvents, authDir: string) => WhatsAppLink;
  /** Graph API address; a local fake in tests. */
  cloudApiBase?: string;
}

export class WhatsAppChannel {
  readonly gateway: Gateway;
  readonly #deps: WhatsAppDeps;
  #config: WhatsAppConfig;
  #link: WhatsAppLink | undefined;
  /** The same link when it is the Cloud API's: it answers the webhook. */
  #cloud: CloudLink | undefined;
  #state: WhatsAppLinkState | undefined;
  #qrSvg: string | undefined;
  /** A QR code was shown in this link's life: the next connection is a fresh link worth a hello. */
  #linking = false;
  #messenger: { link: WhatsAppLink; chat: string; messenger: Messenger } | undefined;
  readonly #pairing: PairingCode;

  constructor(deps: WhatsAppDeps) {
    this.#deps = deps;
    this.#config = readConfig(deps.services.db.getGatewayConfig(GATEWAY_ID));
    this.#pairing = new PairingCode(deps.changed);
    this.gateway = new Gateway({
      name: "WhatsApp",
      services: deps.services,
      settings: () => this.#config,
      save: () => this.#save(),
      messenger: () => this.#ownerMessenger(),
    });
  }

  get #authDir(): string {
    return join(this.#deps.dir, "session");
  }

  /** Reconnects what was set up before: a linked Baileys session, or the Cloud API with its stored secrets. */
  async start(): Promise<void> {
    if (this.#config.adapter === "baileys") {
      // Never linked (no keys yet): wait for the user to ask for a QR code.
      if (existsSync(join(this.#authDir, "creds.json"))) this.#launchBaileys();
      return;
    }
    if (this.#config.adapter === "cloud") {
      const credentials = await this.#readCloudSecret();
      if (credentials) this.#launchCloud(credentials);
    }
  }

  async stop(): Promise<void> {
    const link = this.#link;
    this.#link = undefined;
    this.#cloud = undefined;
    this.#messenger = undefined;
    await link?.stop();
  }

  get configured(): boolean {
    return this.#link !== undefined;
  }

  view(): WhatsAppView {
    const state = this.#state;
    const connected = state?.state === "connected" ? state : undefined;
    const adapter = this.#config.adapter;
    return {
      state:
        !this.#link || !state
          ? "not_configured"
          : state.state === "qr"
            ? "scan_qr"
            : state.state === "logged_out"
              ? "error"
              : state.state,
      ...(adapter ? { adapter } : {}),
      ...(connected ? { account: connected.account.name } : {}),
      ...(state?.state === "qr" && this.#qrSvg ? { qrSvg: this.#qrSvg } : {}),
      ...(state?.state === "error" ? { error: state.error } : {}),
      ...(state?.state === "logged_out"
        ? {
            error:
              "WhatsApp unlinked cockpit (removed from Linked devices). Link again to get a new QR code.",
          }
        : {}),
      selfChat: adapter === "baileys" && !this.#config.owner,
      ...(this.#config.owner ? { owner: this.#config.owner.name } : {}),
      ...(adapter === "cloud" && this.#config.phoneNumberId
        ? { phoneNumberId: this.#config.phoneNumberId }
        : {}),
      ...(adapter === "cloud" ? { webhookPath: this.webhookPath() } : {}),
      ...this.#pairing.view(),
      notify: this.#config.notify,
      voiceReplies: this.#config.voiceReplies,
    };
  }

  /** The path Meta's webhook calls reach, while the Cloud API is connected. */
  webhookPath(): string {
    return this.#config.webhookPath ?? DEFAULT_WEBHOOK_PATH;
  }

  /** Answers a webhook call; 404 unless the Cloud API is the adapter in use. */
  async handleWebhook(request: Request): Promise<Response> {
    if (!this.#cloud) return new Response("Not found", { status: 404 });
    return this.#cloud.handleWebhook(request);
  }

  async connect(connect: WhatsAppConnect): Promise<void> {
    if (connect.adapter === "baileys") {
      await this.stop();
      if (this.#config.adapter !== "baileys") this.#forgetOwner();
      this.#config.adapter = "baileys";
      this.#save();
      this.#launchBaileys();
      this.#deps.changed();
      return;
    }
    const credentials: CloudCredentials = {
      token: connect.token,
      phoneNumberId: connect.phoneNumberId,
      appSecret: connect.appSecret,
      verifyToken: connect.verifyToken,
    };
    const probe = new CloudLink({
      credentials,
      events: { status: () => {}, message: () => {} },
      ...(this.#deps.cloudApiBase === undefined ? {} : { apiBase: this.#deps.cloudApiBase }),
    });
    try {
      await probe.phoneNumber();
    } catch (error) {
      throw new RequestError(`Meta did not accept these details: ${probe.redact(errorText(error))}`);
    }
    try {
      await this.#deps.secrets.set(CLOUD_SECRET, JSON.stringify(credentials));
    } catch (error) {
      throw new RequestError(`The credential store refused the secrets: ${probe.redact(errorText(error))}`);
    }
    // Leaving Baileys unlinks cockpit from the phone, so it does not stay among the linked devices.
    if (this.#config.adapter === "baileys") {
      await this.#link?.logout().catch(() => {});
      rmSync(this.#authDir, { recursive: true, force: true });
    }
    await this.stop();
    // Another number, or coming from Baileys: whoever was paired before is not this number's owner.
    if (this.#config.adapter !== "cloud" || this.#config.phoneNumberId !== credentials.phoneNumberId)
      this.#forgetOwner();
    this.#config.adapter = "cloud";
    this.#config.phoneNumberId = credentials.phoneNumberId;
    this.#config.webhookPath = connect.webhookPath;
    this.#save();
    this.#launchCloud(credentials);
    this.#deps.changed();
  }

  async remove(): Promise<void> {
    const link = this.#link;
    this.#link = undefined;
    this.#cloud = undefined;
    this.#messenger = undefined;
    if (this.#config.adapter === "baileys") {
      if (link) await link.logout().catch(() => {});
      rmSync(this.#authDir, { recursive: true, force: true });
    } else {
      await link?.stop();
      await this.#deps.secrets.delete(CLOUD_SECRET);
    }
    this.#config = { notify: this.#config.notify, voiceReplies: this.#config.voiceReplies };
    this.#save();
    this.gateway.reset();
    this.#pairing.close();
    this.#state = undefined;
    this.#qrSvg = undefined;
    this.#deps.changed();
  }

  pair(): void {
    if (this.#state?.state !== "connected") throw new RequestError("Connect WhatsApp first.");
    this.#pairing.open();
  }

  unpair(): void {
    this.#forgetOwner();
    this.#save();
    this.#deps.changed();
  }

  setNotify(notify: GatewayNotify): void {
    this.#config.notify = notify;
    this.#save();
    this.#deps.changed();
  }

  setVoiceReplies(on: boolean): void {
    this.#config.voiceReplies = on;
    this.#save();
    this.#deps.changed();
  }

  // Inside.

  #events(isCurrent: () => boolean): WhatsAppLinkEvents {
    return {
      status: (state) => {
        if (!isCurrent()) return;
        this.#onStatus(state);
      },
      message: (message) => {
        if (!isCurrent()) return;
        void this.#onMessage(message).catch((error: unknown) =>
          console.error("Handling a WhatsApp message failed:", this.#link?.redact(errorText(error)) ?? error),
        );
      },
    };
  }

  #launchBaileys(): void {
    let link: WhatsAppLink | undefined;
    const events = this.#events(() => this.#link === link);
    link = this.#deps.baileys
      ? this.#deps.baileys(events, this.#authDir)
      : new BaileysLink({ authDir: this.#authDir, events });
    this.#link = link;
    this.#state = { state: "connecting" };
    this.#linking = false;
    link.start();
  }

  #launchCloud(credentials: CloudCredentials): void {
    let link: CloudLink | undefined;
    link = new CloudLink({
      credentials,
      events: this.#events(() => this.#link === link),
      ...(this.#deps.cloudApiBase === undefined ? {} : { apiBase: this.#deps.cloudApiBase }),
    });
    this.#link = link;
    this.#cloud = link;
    this.#state = { state: "connecting" };
    link.start();
  }

  #onStatus(state: WhatsAppLinkState): void {
    const wasLinking = this.#linking;
    this.#state = state;
    if (state.state === "qr") {
      this.#linking = true;
      QRCode.toString(state.qr, { type: "svg", margin: 1 }).then(
        (svg) => {
          if (this.#state !== state) return;
          this.#qrSvg = svg;
          this.#deps.changed();
        },
        (error: unknown) => console.error("Drawing the WhatsApp QR code failed:", errorText(error)),
      );
      return;
    }
    this.#qrSvg = undefined;
    if (state.state === "logged_out") this.#forgetOwner();
    this.#deps.changed();
    if (state.state === "connected" && wasLinking) {
      this.#linking = false;
      void this.gateway.send(`cockpit is linked to this WhatsApp.\n\n${helpText("WhatsApp")}`);
    }
  }

  #isOwner(message: WhatsAppIncoming): boolean {
    const owner = this.#config.owner;
    if (!owner) return this.#config.adapter === "baileys" && message.self;
    if (message.self) return false;
    const ids = [owner.chat, owner.alt].filter(Boolean);
    return ids.includes(message.chat) || (message.chatAlt !== undefined && ids.includes(message.chatAlt));
  }

  async #onMessage(message: WhatsAppIncoming): Promise<void> {
    const code = message.text === undefined ? undefined : START.exec(message.text.trim())?.[1];
    if (code !== undefined && !message.self && this.#pairing.claim(code)) {
      this.#config.owner = {
        chat: message.chat,
        ...(message.chatAlt ? { alt: message.chatAlt } : {}),
        name: message.name ?? `+${message.chat.split("@")[0]}`,
      };
      this.gateway.reset();
      this.#save();
      this.#deps.changed();
      await this.gateway.send(`Paired with cockpit.\n\n${helpText("WhatsApp")}`);
      return;
    }
    if (!this.#isOwner(message)) return;
    const replyTo = message.replyTo === undefined ? {} : { replyTo: message.replyTo };
    if (message.voice) await this.gateway.voice({ ...message.voice, ...replyTo });
    else if (message.text !== undefined) await this.gateway.text({ text: message.text, ...replyTo });
  }

  /** The owner's chat: the paired one, or (Baileys) the account's own. */
  #ownerMessenger(): Messenger | undefined {
    const link = this.#link;
    const state = this.#state;
    if (!link || state?.state !== "connected") return undefined;
    const chat =
      this.#config.owner?.chat ?? (this.#config.adapter === "baileys" ? state.account.chat : undefined);
    if (chat === undefined) return undefined;
    if (this.#messenger?.chat !== chat || this.#messenger.link !== link)
      this.#messenger = { link, chat, messenger: whatsappMessenger(link, chat) };
    return this.#messenger.messenger;
  }

  #forgetOwner(): void {
    delete this.#config.owner;
    this.#messenger = undefined;
    this.gateway.reset();
  }

  async #readCloudSecret(): Promise<CloudCredentials | undefined> {
    try {
      const stored = await this.#deps.secrets.get(CLOUD_SECRET);
      return stored ? (JSON.parse(stored) as CloudCredentials) : undefined;
    } catch (error) {
      console.error("Reading the WhatsApp Cloud API secrets failed:", errorText(error));
      return undefined;
    }
  }

  #save(): void {
    this.#deps.services.db.setGatewayConfig(GATEWAY_ID, this.#config);
  }
}
