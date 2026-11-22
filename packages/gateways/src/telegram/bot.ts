/**
 * A Telegram bot that belongs to one person. It long-polls `getUpdates` (no webhook: the service is
 * loopback-only and needs no public address), remembers how far it read, pairs with the first private chat
 * that sends the one-time code shown in cockpit, and from then on hears only that chat. Everything from
 * anyone else is dropped without an answer, so a stranger who finds the bot learns nothing.
 */
import {
  type InlineKeyboard,
  sleep,
  TELEGRAM_API,
  TelegramApi,
  TelegramError,
  type TelegramMessage,
  type TelegramUpdate,
  type TelegramUser,
} from "./api.ts";
import { splitText } from "./text.ts";

/** The paired chat: a private chat, so its id is also the person's user id. */
export interface TelegramOwner {
  chatId: number;
  /** How the person calls themselves on Telegram, for the settings page. */
  name: string;
}

export type BotState =
  | { state: "connecting" }
  | { state: "connected"; username: string }
  /** `fatal`: retrying cannot help (the token was refused); the bot stopped polling. */
  | { state: "error"; error: string; fatal: boolean };

/** A text message from the owner. */
export interface IncomingText {
  text: string;
  messageId: number;
  /** The message it replies to, when the owner used Telegram's reply. */
  replyTo?: number;
}

/** A button the owner pressed. */
export interface IncomingCallback {
  id: string;
  data: string;
  /** The message the button belongs to. */
  messageId?: number;
}

export interface TelegramBotOptions {
  token: string;
  /** Bot API address; tests point it at a local fake. */
  apiBase?: string;
  /** The next update id to ask for: one past the last update handled. */
  offset: number;
  owner?: TelegramOwner;
  /** Consumes a pairing code: true only for the one-time code cockpit is showing right now. */
  claimPairing(code: string): boolean;
  paired(owner: TelegramOwner): void;
  /** Called after each batch of updates, so a restart does not handle them again. */
  saveOffset(offset: number): void;
  status(state: BotState): void;
  /** Owner messages and button presses. They run in the background: polling never waits for them. */
  onText(message: IncomingText): void | Promise<void>;
  onCallback(query: IncomingCallback): void | Promise<void>;
  /** Shown in Telegram's command menu. */
  commands?: readonly { command: string; description: string }[];
  /** Long-poll timeout in seconds. */
  pollSeconds?: number;
  /** Backoff between failed polls. */
  retryMs?: { min: number; max: number };
}

const START = /^\/start(?:@\w+)?\s+([\w-]{1,64})\s*$/;

function displayName(user: TelegramUser | undefined, message: TelegramMessage): string {
  const first = user?.first_name ?? message.chat.first_name ?? "";
  const last = user?.last_name ?? message.chat.last_name;
  const name = last ? `${first} ${last}` : first;
  const username = user?.username ?? message.chat.username;
  return username ? `${name} (@${username})`.trim() : name || String(message.chat.id);
}

export class TelegramBot {
  readonly api: TelegramApi;
  readonly #options: TelegramBotOptions;
  #owner: TelegramOwner | undefined;
  #offset: number;
  #username: string | undefined;
  readonly #abort = new AbortController();
  #loop: Promise<void> | undefined;

  constructor(options: TelegramBotOptions) {
    this.#options = options;
    this.api = new TelegramApi(options.token, options.apiBase ?? TELEGRAM_API);
    this.#owner = options.owner;
    this.#offset = options.offset;
  }

  get owner(): TelegramOwner | undefined {
    return this.#owner;
  }

  /** Forgets the paired chat; the bot hears nobody until the next pairing. */
  unpair(): void {
    this.#owner = undefined;
  }

  start(): void {
    this.#loop ??= this.#poll();
  }

  async stop(): Promise<void> {
    this.#abort.abort(new Error("The Telegram gateway stopped."));
    await this.#loop;
  }

  /** Sends text to the owner, split under Telegram's limit; buttons go under the last part. Returns the message ids. */
  async send(text: string, options: { keyboard?: InlineKeyboard; replyTo?: number } = {}): Promise<number[]> {
    const owner = this.#owner;
    if (!owner) return [];
    const parts = splitText(text);
    const ids: number[] = [];
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1;
      const sent = await this.api.sendMessage(owner.chatId, part, {
        ...(last && options.keyboard ? { keyboard: options.keyboard } : {}),
        ...(index === 0 && options.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
      });
      ids.push(sent.message_id);
    }
    return ids;
  }

  /** Replaces the text (at most one message's worth) and the buttons of a message sent to the owner. */
  async edit(messageId: number, text: string, keyboard?: InlineKeyboard): Promise<void> {
    const owner = this.#owner;
    if (!owner) return;
    await this.api.editMessageText(owner.chatId, messageId, splitText(text)[0] ?? "", keyboard);
  }

  /** A reply that is written while it grows: one message edited in place, more once it outgrows one. */
  reply(intervalMs?: number): StreamedReply {
    return new StreamedReply(this, intervalMs);
  }

  async #poll(): Promise<void> {
    const { signal } = this.#abort;
    const { min, max } = this.#options.retryMs ?? { min: 1_000, max: 60_000 };
    const pollSeconds = this.#options.pollSeconds ?? 25;
    let delay = min;
    let connected = false;
    this.#options.status({ state: "connecting" });
    while (!signal.aborted) {
      try {
        if (this.#username === undefined) {
          const me = await this.api.getMe(signal);
          this.#username = me.username ?? me.first_name;
          if (this.#options.commands) {
            await this.api.setMyCommands(this.#options.commands).catch(() => {});
          }
        }
        const updates = await this.api.getUpdates(this.#offset, pollSeconds, signal);
        if (!connected) {
          connected = true;
          this.#options.status({ state: "connected", username: this.#username });
        }
        delay = min;
        if (updates.length === 0) continue;
        for (const update of updates) {
          this.#offset = Math.max(this.#offset, update.update_id + 1);
          this.#dispatch(update);
        }
        this.#options.saveOffset(this.#offset);
      } catch (error) {
        if (signal.aborted) break;
        connected = false;
        // 401: the token was revoked or mistyped; 404: Telegram does not know the bot at all.
        const fatal = error instanceof TelegramError && (error.status === 401 || error.status === 404);
        const message =
          error instanceof TelegramError && error.status === 409
            ? "Another program is reading this bot's messages (a second cockpit, or a webhook)."
            : error instanceof Error
              ? this.api.redact(error.message)
              : "Telegram failed.";
        this.#options.status({
          state: "error",
          error: fatal ? "Telegram refused the bot token. Paste a new one." : message,
          fatal,
        });
        if (fatal) return;
        await sleep(delay, signal).catch(() => {});
        delay = Math.min(delay * 2, max);
      }
    }
  }

  #dispatch(update: TelegramUpdate): void {
    const message = update.message;
    if (message?.text !== undefined) {
      const pairing = START.exec(message.text);
      const code = pairing?.[1];
      if (code !== undefined && message.chat.type === "private" && this.#options.claimPairing(code)) {
        const owner = { chatId: message.chat.id, name: displayName(message.from, message) };
        this.#owner = owner;
        this.#options.paired(owner);
        return;
      }
      if (this.#owner === undefined || message.chat.id !== this.#owner.chatId) return;
      const incoming: IncomingText = {
        text: message.text,
        messageId: message.message_id,
        ...(message.reply_to_message ? { replyTo: message.reply_to_message.message_id } : {}),
      };
      this.#background(() => this.#options.onText(incoming));
      return;
    }
    const query = update.callback_query;
    if (query?.data !== undefined) {
      const owner = this.#owner;
      if (owner === undefined || query.from.id !== owner.chatId || query.message?.chat.id !== owner.chatId)
        return;
      const incoming: IncomingCallback = {
        id: query.id,
        data: query.data,
        ...(query.message ? { messageId: query.message.message_id } : {}),
      };
      this.#background(() => this.#options.onCallback(incoming));
    }
  }

  #background(task: () => void | Promise<void>): void {
    void Promise.resolve()
      .then(task)
      .catch((error: unknown) =>
        console.error(
          "Handling a Telegram message failed:",
          error instanceof Error ? this.api.redact(error.message) : error,
        ),
      );
  }
}

/** Telegram allows about one edit per second per chat; cockpit edits a growing reply at most this often. */
export const REPLY_EDIT_INTERVAL_MS = 1_500;

/**
 * An answer streamed into Telegram: `set` replaces the whole text whenever it grew, and at most every
 * `intervalMs` the sent messages are brought up to date (edited in place, more sent once the text outgrows
 * one message). `finish` sends the final text at once.
 */
export class StreamedReply {
  readonly #bot: TelegramBot;
  readonly #intervalMs: number;
  readonly #ids: number[] = [];
  readonly #sent: string[] = [];
  #text = "";
  #timer: ReturnType<typeof setTimeout> | undefined;
  #lastPush = 0;
  #chain: Promise<void> = Promise.resolve();

  constructor(bot: TelegramBot, intervalMs: number = REPLY_EDIT_INTERVAL_MS) {
    this.#bot = bot;
    this.#intervalMs = intervalMs;
  }

  get text(): string {
    return this.#text;
  }

  set(text: string): void {
    this.#text = text;
    if (this.#timer !== undefined) return;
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
    this.#chain = this.#chain
      .then(async () => {
        const parts = splitText(this.#text.trim() || "…");
        for (const [index, part] of parts.entries()) {
          const id = this.#ids[index];
          if (id === undefined) {
            const [sent] = await this.#bot.send(part);
            if (sent === undefined) return;
            this.#ids.push(sent);
            this.#sent.push(part);
          } else if (this.#sent[index] !== part) {
            await this.#bot.edit(id, part);
            this.#sent[index] = part;
          }
        }
        this.#lastPush = Date.now();
      })
      .catch((error: unknown) =>
        console.error(
          "Updating a Telegram reply failed:",
          error instanceof Error ? this.#bot.api.redact(error.message) : error,
        ),
      );
  }
}
