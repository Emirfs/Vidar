/**
 * The few Telegram Bot API methods cockpit uses, spoken over plain `fetch`
 * (https://core.telegram.org/bots/api). Every method is a POST with a JSON body to
 * `<base>/bot<token>/<method>`; every answer is `{ ok, result }` or `{ ok: false, description }`.
 * The token is part of every URL, so every error that leaves this file has it removed.
 */

export const TELEGRAM_API = "https://api.telegram.org";

/** Telegram's limit for one message's text. */
export const MESSAGE_LIMIT = 4096;

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  /** getMe only: the bot's threaded mode (topics in private chats) is on in @BotFather. */
  has_topics_enabled?: boolean;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
  first_name?: string;
  last_name?: string;
  username?: string;
  title?: string;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  reply_to_message?: TelegramMessage;
  /** The topic a message belongs to, in a chat with topics (a private chat with a threaded bot). */
  message_thread_id?: number;
  /** A voice note recorded in Telegram (OGG/Opus). */
  voice?: TelegramFile & { duration: number; mime_type?: string };
  /** An audio file sent as music; transcribed like a voice note. */
  audio?: TelegramFile & { duration: number; mime_type?: string };
}

/** A file on Telegram's servers; `getFile` tells where to download it. */
export interface TelegramFile {
  file_id: string;
  file_size?: number;
  file_path?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

/** One button under a message; pressing it sends `callback_data` (at most 64 bytes) back as a callback query. */
export interface InlineButton {
  text: string;
  callback_data: string;
}

/** Rows of buttons. */
export type InlineKeyboard = InlineButton[][];

/** A failed Bot API call. `status` is Telegram's error code (401 bad token, 409 another poller, 429 slow down); 0 when Telegram was not reached. */
export class TelegramError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface ApiAnswer<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

/** How long a 429 may ask us to wait before the call gives up instead. */
const MAX_RETRY_AFTER_S = 30;

/** Waits `ms`, or rejects as soon as `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  if (signal?.aborted) {
    reject(signal.reason);
    return promise;
  }
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      reject(signal.reason);
    },
    { once: true },
  );
  return promise;
}

export class TelegramApi {
  readonly #token: string;
  readonly #base: string;

  constructor(token: string, base: string = TELEGRAM_API) {
    this.#token = token;
    this.#base = base.replace(/\/+$/, "");
  }

  /** Removes the token from text that may quote a URL. */
  redact(text: string): string {
    return this.#token ? text.replaceAll(this.#token, "<token>") : text;
  }

  /** Calls a method with a JSON body, or with a multipart form when a file is uploaded. */
  async call<T>(method: string, params: object | FormData = {}, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${this.#base}/bot${this.#token}/${method}`, {
          method: "POST",
          ...(params instanceof FormData
            ? { body: params }
            : { headers: { "content-type": "application/json" }, body: JSON.stringify(params) }),
          signal,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        throw new TelegramError(this.redact(`Telegram is not reachable: ${reason}`), 0);
      }
      let answer: ApiAnswer<T>;
      try {
        answer = (await response.json()) as ApiAnswer<T>;
      } catch {
        throw new TelegramError(`Telegram answered ${response.status} without JSON.`, response.status);
      }
      if (answer.ok) return answer.result as T;
      const retryAfter = answer.parameters?.retry_after;
      if (
        response.status === 429 &&
        retryAfter !== undefined &&
        retryAfter <= MAX_RETRY_AFTER_S &&
        attempt < 2
      ) {
        await sleep(retryAfter * 1000, signal);
        continue;
      }
      throw new TelegramError(
        this.redact(answer.description ?? `Telegram answered ${response.status}.`),
        answer.error_code ?? response.status,
      );
    }
  }

  getMe(signal?: AbortSignal): Promise<TelegramUser> {
    return this.call("getMe", {}, signal);
  }

  /** Long polling: Telegram holds the request up to `timeout` seconds until an update arrives. */
  getUpdates(offset: number, timeout: number, signal?: AbortSignal): Promise<TelegramUpdate[]> {
    return this.call(
      "getUpdates",
      { offset, timeout, allowed_updates: ["message", "callback_query"] },
      signal,
    );
  }

  sendMessage(
    chatId: number,
    text: string,
    options: { keyboard?: InlineKeyboard; replyTo?: number; threadId?: number } = {},
  ): Promise<TelegramMessage> {
    return this.call("sendMessage", {
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: true },
      ...(options.keyboard ? { reply_markup: { inline_keyboard: options.keyboard } } : {}),
      ...(options.replyTo === undefined ? {} : { reply_parameters: { message_id: options.replyTo } }),
      ...(options.threadId === undefined ? {} : { message_thread_id: options.threadId }),
    });
  }

  /** Replaces a message's text; the keyboard goes unless it is given again. "Not modified" is not an error. */
  async editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    keyboard?: InlineKeyboard,
  ): Promise<void> {
    try {
      await this.call("editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text,
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard ?? [] },
      });
    } catch (error) {
      if (error instanceof TelegramError && /message is not modified/i.test(error.message)) return;
      throw error;
    }
  }

  /** Takes the buttons off a message and leaves its text. */
  async removeKeyboard(chatId: number, messageId: number): Promise<void> {
    try {
      await this.call("editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: [] },
      });
    } catch (error) {
      if (error instanceof TelegramError && /message is not modified/i.test(error.message)) return;
      throw error;
    }
  }

  /** Stops the button's spinner; `text` shows as a short toast. */
  async answerCallbackQuery(id: string, text?: string): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) });
  }

  async setMyCommands(commands: readonly { command: string; description: string }[]): Promise<void> {
    await this.call("setMyCommands", { commands });
  }

  /** Downloads a file a message carries (at most 20 MB through the Bot API). */
  async download(fileId: string): Promise<Uint8Array> {
    const file = await this.call<TelegramFile>("getFile", { file_id: fileId });
    if (!file.file_path) throw new TelegramError("Telegram did not say where the file is.", 0);
    let response: Response;
    try {
      response = await fetch(`${this.#base}/file/bot${this.#token}/${file.file_path}`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new TelegramError(this.redact(`Telegram is not reachable: ${reason}`), 0);
    }
    if (!response.ok)
      throw new TelegramError(`Downloading the file failed (${response.status}).`, response.status);
    return new Uint8Array(await response.arrayBuffer());
  }

  /** Sends an OGG/Opus file as a voice note. */
  sendVoice(
    chatId: number,
    ogg: Uint8Array,
    options: { replyTo?: number; threadId?: number } = {},
  ): Promise<TelegramMessage> {
    const form = new FormData();
    form.set("chat_id", String(chatId));
    if (options.threadId !== undefined) form.set("message_thread_id", String(options.threadId));
    form.set("voice", new Blob([ogg], { type: "audio/ogg" }), "voice.ogg");
    if (options.replyTo !== undefined)
      form.set("reply_parameters", JSON.stringify({ message_id: options.replyTo }));
    return this.call("sendVoice", form);
  }

  /**
   * Opens a topic in a chat. In a private chat this needs the bot's threaded mode (@BotFather › Bot
   * Settings › Threads Settings); without it Telegram answers 400. Returns the topic's thread id.
   */
  async createForumTopic(chatId: number, name: string): Promise<number> {
    const topic = await this.call<{ message_thread_id: number }>("createForumTopic", {
      chat_id: chatId,
      name,
    });
    return topic.message_thread_id;
  }

  /** Renames a topic. "Not modified" is not an error. */
  async editForumTopic(chatId: number, threadId: number, name: string): Promise<void> {
    try {
      await this.call("editForumTopic", { chat_id: chatId, message_thread_id: threadId, name });
    } catch (error) {
      if (error instanceof TelegramError && /not modified/i.test(error.message)) return;
      throw error;
    }
  }
}
