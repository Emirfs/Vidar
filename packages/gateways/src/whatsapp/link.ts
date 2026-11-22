/**
 * One connection to WhatsApp, whichever way it is made: Baileys (WhatsApp Web's protocol, linked to the
 * user's own account by a QR code) or the official Cloud API (a business number, messages in through a
 * webhook). Both report the same states and messages, so the service treats them alike.
 */
import type { Messenger } from "../messenger.ts";
import { splitText } from "../telegram/text.ts";

/** WhatsApp's limit for one text message. */
export const WHATSAPP_MESSAGE_LIMIT = 4096;

export interface WhatsAppIncoming {
  id: string;
  /** The chat it came from: a JID with Baileys (`<number>@s.whatsapp.net` or `<id>@lid`), a phone number with the Cloud API. */
  chat: string;
  /** The same chat under its other id (Baileys: the phone-number JID of a `@lid` chat). */
  chatAlt?: string;
  /** The sender's profile name, for the settings page. */
  name?: string;
  text?: string;
  voice?: { mime: string; load(): Promise<Uint8Array> };
  /** The message it quotes. */
  replyTo?: string;
  /** Written in the linked account's own "Message yourself" chat (Baileys only). */
  self: boolean;
}

export type WhatsAppLinkState =
  | { state: "connecting" }
  /** Baileys: scan this with WhatsApp › Linked devices. A new code replaces it about every 20 seconds. */
  | { state: "qr"; qr: string }
  /** `account.chat` is where "Message yourself" messages go (Baileys) or the business number id (Cloud API). */
  | { state: "connected"; account: { chat: string; name: string } }
  /** The phone removed cockpit from its linked devices; the stored session is gone. */
  | { state: "logged_out" }
  /** `fatal`: retrying cannot help (credentials refused, QR never scanned); the link stopped. */
  | { state: "error"; error: string; fatal: boolean };

export interface WhatsAppLinkEvents {
  status(state: WhatsAppLinkState): void;
  /** Every message the link heard; the service decides whose count. */
  message(message: WhatsAppIncoming): void;
}

export interface WhatsAppLink {
  start(): void;
  stop(): Promise<void>;
  /** Returns the sent message's id. */
  sendText(chat: string, text: string, options?: { replyTo?: string }): Promise<string>;
  sendVoice(chat: string, ogg: Uint8Array): Promise<string>;
  /** Unlinks (Baileys) and forgets the stored session. */
  logout(): Promise<void>;
  /** Removes secrets from text that is about to be logged. */
  redact(text: string): string;
}

/** The owner's chat as a messenger: no buttons (choices are numbered by the service) and no edits. */
export function whatsappMessenger(link: WhatsAppLink, chat: string): Messenger {
  return {
    limit: WHATSAPP_MESSAGE_LIMIT,
    buttons: false,
    send: async (text, options = {}) => {
      const ids: string[] = [];
      for (const [index, part] of splitText(text, WHATSAPP_MESSAGE_LIMIT).entries()) {
        const replyTo = index === 0 ? options.replyTo : undefined;
        ids.push(await link.sendText(chat, part, replyTo === undefined ? {} : { replyTo }));
      }
      return ids;
    },
    sendVoice: async (ogg) => {
      await link.sendVoice(chat, ogg);
    },
    redact: (text) => link.redact(text),
  };
}
