/**
 * What every gateway offers the service, whatever the platform: send text (with choices to pick), edit what
 * it sent where the platform allows it, send a voice note. Message ids are strings (Telegram's numbers,
 * WhatsApp's ids). The service decides what to say; a messenger only knows how to deliver it to the owner.
 */
import { splitText } from "./telegram/text.ts";

/** One choice under a message; `data` comes back when it is picked. */
export interface Choice {
  text: string;
  data: string;
}

/** Rows of choices. */
export type Choices = Choice[][];

export interface SendOptions {
  choices?: Choices;
  /** The message this one answers (quoted where the platform shows it). */
  replyTo?: string;
}

/** The owner's conversation on one platform. */
export interface Messenger {
  /** Most characters (UTF-16 units) one message may hold; longer text is split. */
  readonly limit: number;
  /** True when choices show as buttons; without buttons the service numbers them in the text. */
  readonly buttons: boolean;
  /** Sends text split under `limit`; choices go under the last part. Returns the ids of the parts. */
  send(text: string, options?: SendOptions): Promise<string[]>;
  /** Replaces a sent message's text and choices. Absent where messages cannot be edited (WhatsApp). */
  edit?(messageId: string, text: string, choices?: Choices): Promise<void>;
  /** Sends an OGG/Opus voice note. */
  sendVoice(ogg: Uint8Array, options?: { replyTo?: string }): Promise<void>;
  /** Removes secrets (tokens) from text that is about to be logged. */
  redact(text: string): string;
}

/** Telegram allows about one edit per second per chat; cockpit edits a growing reply at most this often. */
export const REPLY_EDIT_INTERVAL_MS = 1_500;

/**
 * An answer streamed to the owner: `set` replaces the whole text whenever it grew, and at most every
 * `intervalMs` the sent messages are brought up to date (edited in place, more sent once the text outgrows
 * one message). Where messages cannot be edited, nothing is sent until `finish`, which sends the final text.
 */
export class StreamedReply {
  readonly #messenger: Messenger;
  readonly #intervalMs: number;
  readonly #ids: string[] = [];
  readonly #sent: string[] = [];
  #text = "";
  #timer: ReturnType<typeof setTimeout> | undefined;
  #lastPush = 0;
  #chain: Promise<void> = Promise.resolve();

  constructor(messenger: Messenger, intervalMs: number = REPLY_EDIT_INTERVAL_MS) {
    this.#messenger = messenger;
    this.#intervalMs = intervalMs;
  }

  get text(): string {
    return this.#text;
  }

  set(text: string): void {
    this.#text = text;
    if (this.#timer !== undefined || !this.#messenger.edit) return;
    const wait = Math.max(0, this.#lastPush + this.#intervalMs - Date.now());
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#push();
    }, wait);
  }

  /** Sends what is left now and resolves once every message is up to date. */
  async finish(text?: string): Promise<void> {
    if (text !== undefined) this.#text = text;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#push();
    await this.#chain;
  }

  #push(): void {
    const messenger = this.#messenger;
    this.#chain = this.#chain
      .then(async () => {
        const parts = splitText(this.#text.trim() || "…", messenger.limit);
        for (const [index, part] of parts.entries()) {
          const id = this.#ids[index];
          if (id === undefined) {
            const [sent] = await messenger.send(part);
            if (sent === undefined) return;
            this.#ids.push(sent);
            this.#sent.push(part);
          } else if (this.#sent[index] !== part && messenger.edit) {
            await messenger.edit(id, part);
            this.#sent[index] = part;
          }
        }
        this.#lastPush = Date.now();
      })
      .catch((error: unknown) =>
        console.error(
          "Updating a reply failed:",
          error instanceof Error ? messenger.redact(error.message) : error,
        ),
      );
  }
}
