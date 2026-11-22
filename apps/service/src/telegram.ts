/**
 * The Telegram gateway in the service: the bot token, the bot's life (polling, pairing) and the settings
 * page's view. What the paired chat is told and what it can ask is `Gateway` (gateway.ts), shared with
 * WhatsApp; the bot itself lives in @cockpit/gateways.
 *
 * The bot token is kept in the OS credential store under `gateway:telegram`, never in the database, logs or
 * frames. Without a token nothing here runs.
 */
import {
  type BotState,
  type IncomingCallback,
  type Messenger,
  TelegramApi,
  TelegramBot,
  TelegramError,
  type TelegramOwner,
  type TelegramUser,
} from "@cockpit/gateways";
import type { SecretStore } from "@cockpit/llm";
import type { GatewayNotify, TelegramView } from "@cockpit/protocol";
import {
  COMMANDS,
  errorText,
  Gateway,
  type GatewayServices,
  type GatewaySettings,
  helpText,
  PairingCode,
  readSettings,
} from "./gateway.ts";
import { RequestError } from "./runs.ts";

/** Name of the bot token in the OS credential store. */
export const TOKEN_SECRET = "gateway:telegram";
/** Row of the gateway's settings in the `gateways` table. */
const GATEWAY_ID = "telegram";

/** What the gateway keeps in the database. */
interface TelegramConfig extends GatewaySettings {
  /** The bot the token belongs to; a token of another bot starts over. */
  botId?: number;
  owner?: TelegramOwner;
  /** Next update to read from Telegram. */
  offset: number;
}

function readConfig(stored: unknown): TelegramConfig {
  const value = (typeof stored === "object" && stored !== null ? stored : {}) as Record<string, unknown>;
  const owner = value.owner as Record<string, unknown> | undefined;
  return {
    ...readSettings(value),
    ...(typeof value.botId === "number" ? { botId: value.botId } : {}),
    ...(owner && typeof owner.chatId === "number" && typeof owner.name === "string"
      ? { owner: { chatId: owner.chatId, name: owner.name } }
      : {}),
    offset: typeof value.offset === "number" ? value.offset : 0,
  };
}

export interface TelegramDeps {
  services: GatewayServices;
  secrets: SecretStore;
  /** The gateway's view or configuration changed. */
  changed(): void;
  /** Bot API address; a local fake in tests. */
  apiBase?: string;
  /** Long-poll timeout in seconds; short in tests. */
  pollSeconds?: number;
}

export class TelegramChannel {
  readonly gateway: Gateway;
  readonly #deps: TelegramDeps;
  #config: TelegramConfig;
  #bot: TelegramBot | undefined;
  #messenger: Messenger | undefined;
  #botState: BotState | undefined;
  #username: string | undefined;
  readonly #pairing: PairingCode;

  constructor(deps: TelegramDeps) {
    this.#deps = deps;
    this.#config = readConfig(deps.services.db.getGatewayConfig(GATEWAY_ID));
    this.#pairing = new PairingCode(deps.changed);
    this.gateway = new Gateway({
      name: "Telegram",
      services: deps.services,
      settings: () => this.#config,
      save: () => this.#save(),
      messenger: () => (this.#bot?.owner ? this.#messenger : undefined),
    });
  }

  /** Starts the bot if a token is stored. */
  async start(): Promise<void> {
    let token: string | null = null;
    try {
      token = await this.#deps.secrets.get(TOKEN_SECRET);
    } catch (error) {
      console.error("Reading the Telegram bot token from the credential store failed:", errorText(error));
    }
    if (token) this.#launch(token);
  }

  async stop(): Promise<void> {
    const bot = this.#bot;
    this.#bot = undefined;
    this.#messenger = undefined;
    await bot?.stop();
  }

  get configured(): boolean {
    return this.#bot !== undefined;
  }

  view(): TelegramView {
    const state = this.#botState;
    return {
      state: !this.#bot || !state ? "not_configured" : state.state,
      ...(this.#username ? { botUsername: this.#username } : {}),
      ...(state?.state === "error" ? { error: state.error } : {}),
      ...(this.#config.owner ? { owner: this.#config.owner.name } : {}),
      ...this.#pairing.view(),
      notify: this.#config.notify,
      voiceReplies: this.#config.voiceReplies,
    };
  }

  async setToken(token: string): Promise<void> {
    const api = new TelegramApi(token, this.#deps.apiBase);
    let me: TelegramUser;
    try {
      me = await api.getMe();
    } catch (error) {
      if (error instanceof TelegramError && (error.status === 401 || error.status === 404))
        throw new RequestError("Telegram did not accept this token. Copy it again from @BotFather.");
      throw new RequestError(api.redact(errorText(error)));
    }
    try {
      await this.#deps.secrets.set(TOKEN_SECRET, token);
    } catch (error) {
      throw new RequestError(`The credential store refused the token: ${api.redact(errorText(error))}`);
    }
    if (this.#config.botId !== me.id) {
      // Another bot: its updates, chats and pairing are not this one's.
      this.#config = {
        botId: me.id,
        offset: 0,
        notify: this.#config.notify,
        voiceReplies: this.#config.voiceReplies,
      };
      this.#save();
      this.gateway.reset();
    }
    await this.stop();
    this.#username = me.username ?? me.first_name;
    this.#launch(token);
    this.#deps.changed();
  }

  async remove(): Promise<void> {
    await this.stop();
    await this.#deps.secrets.delete(TOKEN_SECRET);
    this.#config = { offset: 0, notify: this.#config.notify, voiceReplies: this.#config.voiceReplies };
    this.#save();
    this.gateway.reset();
    this.#pairing.close();
    this.#botState = undefined;
    this.#username = undefined;
    this.#deps.changed();
  }

  pair(): void {
    if (!this.#bot) throw new RequestError("Add the bot token first.");
    this.#pairing.open();
  }

  unpair(): void {
    delete this.#config.owner;
    this.#bot?.unpair();
    this.gateway.reset();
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

  #launch(token: string): void {
    const bot: TelegramBot = new TelegramBot({
      token,
      ...(this.#deps.apiBase === undefined ? {} : { apiBase: this.#deps.apiBase }),
      ...(this.#deps.pollSeconds === undefined ? {} : { pollSeconds: this.#deps.pollSeconds }),
      offset: this.#config.offset,
      ...(this.#config.owner ? { owner: this.#config.owner } : {}),
      commands: COMMANDS,
      claimPairing: (code) => this.#pairing.claim(code),
      paired: (owner) => {
        this.#config.owner = owner;
        this.gateway.reset();
        this.#save();
        this.#deps.changed();
        void this.gateway.send(`Paired with cockpit.\n\n${helpText("Telegram")}`);
      },
      saveOffset: (offset) => {
        this.#config.offset = offset;
        this.#save();
      },
      status: (state) => {
        if (this.#bot !== bot) return;
        this.#botState = state;
        if (state.state === "connected") this.#username = state.username;
        this.#deps.changed();
      },
      onText: (message) =>
        this.gateway.text({
          text: message.text,
          ...(message.replyTo === undefined ? {} : { replyTo: String(message.replyTo) }),
        }),
      onCallback: (query) => this.#onCallback(bot, query),
      onVoice: (voice) =>
        this.gateway.voice({
          mime: voice.mime,
          load: voice.load,
          ...(voice.replyTo === undefined ? {} : { replyTo: String(voice.replyTo) }),
        }),
    });
    this.#bot = bot;
    this.#messenger = bot.messenger();
    this.#botState = { state: "connecting" };
    bot.start();
  }

  #onCallback(bot: TelegramBot, query: IncomingCallback): Promise<void> {
    return this.gateway.picked({
      data: query.data,
      answer: (toast) => bot.api.answerCallbackQuery(query.id, toast),
      expired: async () => {
        if (query.messageId !== undefined && bot.owner)
          await bot.api.removeKeyboard(bot.owner.chatId, query.messageId);
      },
    });
  }

  #save(): void {
    this.#deps.services.db.setGatewayConfig(GATEWAY_ID, this.#config);
  }
}
