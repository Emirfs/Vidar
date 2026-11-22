/**
 * A fake Telegram Bot API on a local port, for tests: it serves `getUpdates` long polling from a queue the
 * test fills, and keeps every message the bot sent (with later edits applied) for assertions.
 */
import type { Server } from "bun";
import type { InlineKeyboard, TelegramUpdate, TelegramUser } from "./api.ts";

export interface FakeMessage {
  chatId: number;
  messageId: number;
  text: string;
  keyboard: InlineKeyboard;
  replyTo?: number;
  /** How often it was edited after it was sent. */
  edits: number;
  /** The OGG bytes of a voice note the bot sent. */
  voice?: Uint8Array;
}

export const FAKE_BOT: TelegramUser = {
  id: 4242,
  is_bot: true,
  first_name: "cockpit",
  username: "cockpit_test_bot",
};

type Body = Record<string, unknown>;

export class FakeTelegram {
  readonly token: string;
  /** Messages the bot sent, by message id, edits applied. */
  readonly messages = new Map<number, FakeMessage>();
  /** Button presses the bot answered: query id and toast text. */
  readonly answered: { id: string; text?: string }[] = [];
  /** Every call the bot made, in order. */
  readonly calls: { method: string; body: Body }[] = [];
  /** Files the bot may download (voice notes from `sayVoice`), by file id. */
  readonly files = new Map<string, Uint8Array>();
  readonly #server: Server<undefined>;
  readonly #queue: TelegramUpdate[] = [];
  #nextUpdate = 1;
  #nextMessage = 1;
  #wake: (() => void) | undefined;
  #changed: (() => void) | undefined;

  constructor(token = "123456:test-token") {
    this.token = token;
    this.#server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => this.#handle(request),
    });
  }

  get url(): string {
    return `http://127.0.0.1:${this.#server.port}`;
  }

  /** A voice note from someone in their private chat with the bot; returns the message id. */
  sayVoice(from: { id: number; first_name: string }, audio: Uint8Array): number {
    const messageId = this.#nextMessage++;
    const fileId = `voice${messageId}`;
    this.files.set(fileId, audio);
    this.#push({
      message: {
        message_id: messageId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: from.id, type: "private", first_name: from.first_name },
        from: { ...from, is_bot: false },
        voice: { file_id: fileId, duration: 1, mime_type: "audio/ogg" },
      },
    });
    return messageId;
  }

  /** Text from someone in their private chat with the bot; returns the message id. */
  say(from: { id: number; first_name: string }, text: string, options: { replyTo?: number } = {}): number {
    const messageId = this.#nextMessage++;
    this.#push({
      message: {
        message_id: messageId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: from.id, type: "private", first_name: from.first_name },
        from: { ...from, is_bot: false },
        text,
        ...(options.replyTo === undefined
          ? {}
          : {
              reply_to_message: {
                message_id: options.replyTo,
                date: 0,
                chat: { id: from.id, type: "private" },
              },
            }),
      },
    });
    return messageId;
  }

  /** Someone pressed a button under one of the bot's messages. */
  press(from: { id: number; first_name: string }, messageId: number, data: string): string {
    const id = `cb${this.#nextUpdate}`;
    const message = this.messages.get(messageId);
    this.#push({
      callback_query: {
        id,
        from: { ...from, is_bot: false },
        data,
        message: {
          message_id: messageId,
          date: 0,
          chat: { id: message?.chatId ?? from.id, type: "private" },
        },
      },
    });
    return id;
  }

  /** Resolves with the first value `find` returns once the bot's calls produced it. */
  async waitFor<T>(find: () => T | undefined, timeoutMs = 5_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = find();
      if (found !== undefined) return found;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("The fake Telegram did not see what the test waited for.");
      const { promise, resolve } = Promise.withResolvers<void>();
      this.#changed = resolve;
      const timer = setTimeout(resolve, Math.min(left, 50));
      await promise;
      clearTimeout(timer);
    }
  }

  /** Messages sent to one chat, oldest first. */
  sentTo(chatId: number): FakeMessage[] {
    return [...this.messages.values()].filter((m) => m.chatId === chatId);
  }

  async stop(): Promise<void> {
    this.#wake?.();
    await this.#server.stop(true);
  }

  #push(update: Omit<TelegramUpdate, "update_id">): void {
    this.#queue.push({ update_id: this.#nextUpdate++, ...update });
    this.#wake?.();
  }

  async #handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const file = /^\/file\/bot([^/]+)\/voice\/(\w+)\.oga$/.exec(path);
    if (file && file[1] === this.token) {
      const bytes = this.files.get(file[2] as string);
      return bytes ? new Response(bytes) : new Response("", { status: 404 });
    }
    const match = /^\/bot([^/]+)\/(\w+)$/.exec(path);
    if (!match || match[1] !== this.token) {
      return Response.json({ ok: false, error_code: 401, description: "Unauthorized" }, { status: 401 });
    }
    const method = match[2] as string;
    const body = (request.headers.get("content-type") ?? "").includes("multipart/form-data")
      ? await this.#form(request)
      : ((await request.json().catch(() => ({}))) as Body);
    this.calls.push({ method, body });
    try {
      return Response.json({ ok: true, result: await this.#answer(method, body) });
    } finally {
      this.#changed?.();
    }
  }

  /** A multipart upload as a body: text fields as strings, files as bytes. */
  async #form(request: Request): Promise<Body> {
    const body: Body = {};
    for (const [key, value] of await request.formData())
      body[key] = typeof value === "string" ? value : new Uint8Array(await value.arrayBuffer());
    return body;
  }

  async #answer(method: string, body: Body): Promise<unknown> {
    switch (method) {
      case "getMe":
        return FAKE_BOT;
      case "getUpdates": {
        const offset = Number(body.offset ?? 0);
        const timeoutMs = Math.min(Number(body.timeout ?? 0), 2) * 1000;
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          const ready = this.#queue.filter((u) => u.update_id >= offset);
          if (ready.length > 0 || Date.now() >= deadline) return ready;
          const { promise, resolve } = Promise.withResolvers<void>();
          this.#wake = resolve;
          const timer = setTimeout(resolve, deadline - Date.now());
          await promise;
          clearTimeout(timer);
        }
      }
      case "sendMessage": {
        const messageId = this.#nextMessage++;
        const markup = body.reply_markup as { inline_keyboard?: InlineKeyboard } | undefined;
        const reply = body.reply_parameters as { message_id?: number } | undefined;
        this.messages.set(messageId, {
          chatId: Number(body.chat_id),
          messageId,
          text: String(body.text),
          keyboard: markup?.inline_keyboard ?? [],
          ...(reply?.message_id === undefined ? {} : { replyTo: reply.message_id }),
          edits: 0,
        });
        return { message_id: messageId, date: 0, chat: { id: Number(body.chat_id), type: "private" } };
      }
      case "editMessageText": {
        const message = this.messages.get(Number(body.message_id));
        if (message) {
          const markup = body.reply_markup as { inline_keyboard?: InlineKeyboard } | undefined;
          message.text = String(body.text);
          message.keyboard = markup?.inline_keyboard ?? [];
          message.edits++;
        }
        return true;
      }
      case "getFile":
        return { file_id: String(body.file_id), file_path: `voice/${String(body.file_id)}.oga` };
      case "sendVoice": {
        const messageId = this.#nextMessage++;
        this.messages.set(messageId, {
          chatId: Number(body.chat_id),
          messageId,
          text: "",
          keyboard: [],
          edits: 0,
          voice: body.voice as Uint8Array,
        });
        return { message_id: messageId, date: 0, chat: { id: Number(body.chat_id), type: "private" } };
      }
      case "answerCallbackQuery":
        this.answered.push({
          id: String(body.callback_query_id),
          ...(body.text === undefined ? {} : { text: String(body.text) }),
        });
        return true;
      default:
        return true;
    }
  }
}
