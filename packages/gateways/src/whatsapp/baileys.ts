/**
 * WhatsApp through Baileys: cockpit links itself to the user's own WhatsApp account as a linked device
 * (like WhatsApp Web), by a QR code scanned in WhatsApp › Linked devices. The session (keys) is stored in
 * cockpit's data folder, so a restart reconnects without a new scan. This is not an official API: WhatsApp
 * may ban numbers that use it, so a secondary number is the safe choice.
 *
 * Baileys is loaded only when this link starts, so the service runs without it ever being imported.
 */
import { rmSync } from "node:fs";
import type * as Baileys from "baileys";
import type { WAMessage, WASocket } from "baileys";
import { sleep } from "../telegram/api.ts";
import type { WhatsAppIncoming, WhatsAppLink, WhatsAppLinkEvents } from "./link.ts";

export interface BaileysOptions {
  /** Folder for the session's keys; created on the first link, deleted on logout. */
  authDir: string;
  events: WhatsAppLinkEvents;
}

/** WhatsApp's disconnect codes (Baileys' `DisconnectReason`). */
const LOGGED_OUT = 401;
const RESTART_REQUIRED = 515;
/** How many QR codes are shown (about 20 s each) before cockpit stops asking. */
const QR_LIMIT = 6;
/** Messages older than this when they arrive are history, not something to answer. */
const STALE_S = 120;

const silent = () => {};
/** Baileys logs through pino's interface; cockpit keeps only its errors, briefly. */
const logger = {
  level: "error",
  child: () => logger,
  trace: silent,
  debug: silent,
  info: silent,
  warn: silent,
  error: (object: unknown, message?: string) =>
    console.error("WhatsApp:", message ?? (object instanceof Error ? object.message : "error")),
};

const statusCode = (error: unknown): number | undefined =>
  (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;

export class BaileysLink implements WhatsAppLink {
  readonly #options: BaileysOptions;
  #socket: WASocket | undefined;
  #stopped = false;
  #running: Promise<void> | undefined;
  /** Ids of messages cockpit sent: in the "Message yourself" chat they come back as the user's own. */
  readonly #sent = new Set<string>();
  readonly #seen = new Set<string>();

  constructor(options: BaileysOptions) {
    this.#options = options;
  }

  start(): void {
    this.#running ??= this.#connect().catch((error: unknown) => {
      this.#options.events.status({
        state: "error",
        error: `WhatsApp could not start: ${error instanceof Error ? error.message : String(error)}`,
        fatal: true,
      });
    });
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    const socket = this.#socket;
    this.#socket = undefined;
    await socket?.end(undefined);
  }

  async sendText(chat: string, text: string): Promise<string> {
    const sent = await this.#live().sendMessage(chat, { text });
    return this.#remember(sent);
  }

  async sendVoice(chat: string, ogg: Uint8Array): Promise<string> {
    const sent = await this.#live().sendMessage(chat, {
      audio: Buffer.from(ogg),
      mimetype: "audio/ogg; codecs=opus",
      ptt: true,
    });
    return this.#remember(sent);
  }

  async logout(): Promise<void> {
    this.#stopped = true;
    const socket = this.#socket;
    this.#socket = undefined;
    await socket?.logout().catch(() => {});
    await socket?.end(undefined);
    rmSync(this.#options.authDir, { recursive: true, force: true });
  }

  redact(text: string): string {
    return text;
  }

  #live(): WASocket {
    if (!this.#socket?.user) throw new Error("WhatsApp is not connected.");
    return this.#socket;
  }

  #remember(sent: WAMessage | undefined): string {
    const id = sent?.key.id ?? "";
    if (id) this.#sent.add(id);
    return id;
  }

  async #connect(): Promise<void> {
    // Loaded on demand: Baileys and its crypto stack stay out of a service that never links WhatsApp.
    const baileys = await import("baileys");
    const { events } = this.#options;
    let delay = 1_000;
    let qrs = 0;
    while (!this.#stopped) {
      events.status({ state: "connecting" });
      const { state, saveCreds } = await baileys.useMultiFileAuthState(this.#options.authDir);
      // WhatsApp refuses clients that announce an old WhatsApp Web version.
      const latest = await baileys.fetchLatestWaWebVersion().catch(() => undefined);
      const socket = baileys.makeWASocket({
        auth: state,
        logger,
        browser: baileys.Browsers.macOS("Chrome"),
        ...(latest ? { version: latest.version } : {}),
        // Staying "offline" keeps notifications ringing on the phone.
        markOnlineOnConnect: false,
        syncFullHistory: false,
      });
      this.#socket = socket;
      const { promise: closed, resolve: close } = Promise.withResolvers<number | undefined>();
      let connectedAt = 0;
      socket.ev.on("creds.update", saveCreds);
      socket.ev.on("connection.update", (update) => {
        if (this.#socket !== socket) return;
        if (update.qr) {
          qrs++;
          if (qrs > QR_LIMIT) {
            events.status({
              state: "error",
              error: "Nobody scanned the QR code. Link again to get a new one.",
              fatal: true,
            });
            this.#stopped = true;
            void socket.end(undefined);
            return;
          }
          events.status({ state: "qr", qr: update.qr });
        }
        if (update.connection === "open" && socket.user) {
          connectedAt = Date.now();
          delay = 1_000;
          qrs = 0;
          events.status({
            state: "connected",
            account: {
              chat: baileys.jidNormalizedUser(socket.user.id),
              name:
                socket.user.name ?? socket.user.notify ?? `+${baileys.jidDecode(socket.user.id)?.user ?? ""}`,
            },
          });
        }
        if (update.connection === "close") close(statusCode(update.lastDisconnect?.error));
      });
      socket.ev.on("messages.upsert", ({ messages }) => {
        for (const message of messages) {
          const incoming = this.#incoming(baileys, socket, message, connectedAt);
          if (incoming) events.message(incoming);
        }
      });

      const code = await closed;
      if (this.#socket === socket) this.#socket = undefined;
      if (this.#stopped) return;
      if (code === LOGGED_OUT) {
        rmSync(this.#options.authDir, { recursive: true, force: true });
        events.status({ state: "logged_out" });
        return;
      }
      // After a scan WhatsApp asks for a fresh connection at once.
      if (code === RESTART_REQUIRED) continue;
      events.status({
        state: "error",
        error: `WhatsApp closed the connection (${code ?? "no code"}). Retrying…`,
        fatal: false,
      });
      await sleep(delay);
      delay = Math.min(delay * 2, 60_000);
    }
  }

  #incoming(
    baileys: typeof Baileys,
    socket: WASocket,
    message: WAMessage,
    connectedAt: number,
  ): WhatsAppIncoming | undefined {
    const { key } = message;
    const id = key.id;
    const remote = key.remoteJid;
    if (!id || !remote || !message.message) return undefined;
    if (baileys.isJidGroup(remote) || baileys.isJidBroadcast(remote) || baileys.isJidNewsletter(remote))
      return undefined;
    if (this.#sent.delete(id) || this.#seen.has(id)) return undefined;
    this.#seen.add(id);
    if (this.#seen.size > 1_000) this.#seen.delete(this.#seen.values().next().value as string);
    const at = Number(message.messageTimestamp ?? 0);
    if (at > 0 && at < connectedAt / 1000 - STALE_S) return undefined;

    const me = socket.user;
    const self =
      Boolean(key.fromMe) &&
      [remote, key.remoteJidAlt].some(
        (jid) =>
          jid !== undefined &&
          (baileys.areJidsSameUser(jid, me?.id) || baileys.areJidsSameUser(jid, me?.lid)),
      );
    // The user's own messages to other people are none of cockpit's business.
    if (key.fromMe && !self) return undefined;

    const outer = message.message;
    const content =
      outer.ephemeralMessage?.message ??
      outer.deviceSentMessage?.message ??
      outer.viewOnceMessage?.message ??
      outer;
    const text = content.conversation ?? content.extendedTextMessage?.text ?? undefined;
    const audio = content.audioMessage;
    const replyTo =
      content.extendedTextMessage?.contextInfo?.stanzaId ?? audio?.contextInfo?.stanzaId ?? undefined;
    if (text === undefined && !audio) return undefined;
    return {
      id,
      chat: baileys.jidNormalizedUser(remote),
      ...(key.remoteJidAlt ? { chatAlt: baileys.jidNormalizedUser(key.remoteJidAlt) } : {}),
      ...(message.pushName ? { name: message.pushName } : {}),
      ...(text === undefined ? {} : { text }),
      ...(audio
        ? {
            voice: {
              mime: audio.mimetype ?? "audio/ogg",
              load: async () => new Uint8Array(await baileys.downloadMediaMessage(message, "buffer", {})),
            },
          }
        : {}),
      ...(replyTo ? { replyTo } : {}),
      self,
    };
  }
}
