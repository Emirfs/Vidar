/**
 * The Telegram gateway in the service: the bot token, the bot's life (polling, pairing) and the settings
 * page's view. What the paired chat is told and what it can ask is `Gateway` (gateway.ts), shared with
 * WhatsApp; the bot itself lives in @cockpit/gateways.
 *
 * The bot token is kept in the OS credential store under `gateway:telegram`, never in the database, logs or
 * frames. Without a token nothing here runs.
 *
 * Each ESP device gets its own topic in the paired chat (ADR 0017): a private chat has topics once the bot's
 * threaded mode is on in @BotFather. A topic is a `Gateway` of its own, limited to that device's chat;
 * messages written there go to it, and its answers, approvals and the device's news come back there. Without
 * topics, device news goes to the main conversation with a `[label]` prefix.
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
import type { TelegramTopic } from "./db.ts";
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

/** What the Telegram gateway needs to know about ESP devices to give each a topic. */
export interface TopicDevices {
  list(): readonly { id: string; label: string }[];
  topic(deviceId: string): TelegramTopic | undefined;
  setTopic(deviceId: string, topic: TelegramTopic): void;
  /** The device's chat, if it has one. */
  chatOf(deviceId: string): string | undefined;
  /** Starts the device's chat with its first message; returns the chat id. */
  startChat(deviceId: string, text: string): Promise<string>;
}

const topicName = (label: string) => `📟 ${label}`;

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
  /** ESP devices, for one topic each; absent in services without devices. */
  devices?: TopicDevices;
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
  /** A gateway per device whose topic was opened in the paired chat. */
  readonly #topics = new Map<string, { threadId: number; gateway: Gateway }>();
  /** Why device topics cannot be opened (the bot's threaded mode is off), once Telegram said so. */
  #topicsError: string | undefined;
  #syncing: Promise<void> = Promise.resolve();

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
      elsewhere: (chatId) => [...this.#topics.keys()].some((id) => deps.devices?.chatOf(id) === chatId),
    });
  }

  /** The main conversation's gateway and every device topic's. */
  gateways(): Gateway[] {
    return [this.gateway, ...[...this.#topics.values()].map((topic) => topic.gateway)];
  }

  /**
   * Opens a topic for every device that has none in the paired chat yet. Without threaded mode Telegram
   * refuses, and the view says so; a later device or pairing tries again.
   */
  syncTopics(): Promise<void> {
    this.#syncing = this.#syncing
      .then(() => this.#syncTopics())
      .catch((error: unknown) => console.error("Opening device topics failed:", errorText(error)));
    return this.#syncing;
  }

  /** Gives a renamed device's topic its new name. */
  async renameTopic(deviceId: string): Promise<void> {
    const bot = this.#bot;
    const topic = this.#topics.get(deviceId);
    const device = this.#deps.devices?.list().find((d) => d.id === deviceId);
    if (!bot?.owner || !topic || !device) return;
    await bot.api
      .editForumTopic(bot.owner.chatId, topic.threadId, topicName(device.label))
      .catch((error: unknown) =>
        console.error("Renaming a device topic failed:", bot.api.redact(errorText(error))),
      );
  }

  /** A removed device's topic stays in Telegram but no longer hears or says anything. */
  forgetDevice(deviceId: string): void {
    this.#topics.delete(deviceId);
    this.#deps.changed();
  }

  /** Tells the owner what a device did: in its topic, else in the main conversation with its name in front. */
  async deviceNews(deviceId: string, label: string, text: string): Promise<void> {
    const topic = this.#topics.get(deviceId);
    if (topic) await topic.gateway.send(text);
    else await this.gateway.send(`[${label}] ${text}`);
  }

  async #syncTopics(): Promise<void> {
    const bot = this.#bot;
    const devices = this.#deps.devices;
    const owner = bot?.owner;
    if (!bot || !owner || !devices) return;
    this.#loadTopics();
    for (const device of devices.list()) {
      if (this.#topics.has(device.id) || this.#bot !== bot) continue;
      let threadId: number;
      try {
        threadId = await bot.api.createForumTopic(owner.chatId, topicName(device.label));
      } catch (error) {
        // Not reached (network) is tried again on the next sync; a refusal means no topics for this bot.
        if (
          error instanceof TelegramError &&
          error.status !== 0 &&
          error.status !== 429 &&
          error.status < 500
        ) {
          this.#topicsError =
            `Telegram refused a topic for ${device.label} (${bot.api.redact(error.message)}). Turn on the bot's ` +
            "threaded mode in @BotFather (Bot Settings › Threads Settings) for one topic per device; until then " +
            "device news comes to the main chat.";
          this.#deps.changed();
        } else console.error("Opening a device topic failed:", bot.api.redact(errorText(error)));
        return;
      }
      devices.setTopic(device.id, { chatId: owner.chatId, threadId });
      this.#topicsError = undefined;
      this.#addTopic(device.id, threadId);
      this.#deps.changed();
      await this.#topics
        .get(device.id)
        ?.gateway.send(
          `${topicName(device.label)}\nThis topic is ${device.label}'s chat (${device.id}). Its news lands here, and what you write here goes to its own cockpit chat, which can read and control it.`,
        );
    }
  }

  /** The topic gateways of the devices whose topic is in the paired chat. */
  #loadTopics(): void {
    const owner = this.#bot?.owner;
    const devices = this.#deps.devices;
    const current = new Set<string>();
    for (const device of devices?.list() ?? []) {
      const topic = devices?.topic(device.id);
      if (!owner || !topic || topic.chatId !== owner.chatId) continue;
      current.add(device.id);
      if (this.#topics.get(device.id)?.threadId !== topic.threadId) this.#addTopic(device.id, topic.threadId);
    }
    for (const id of [...this.#topics.keys()]) if (!current.has(id)) this.#topics.delete(id);
  }

  #addTopic(deviceId: string, threadId: number): void {
    const devices = this.#deps.devices as TopicDevices;
    const gateway = new Gateway({
      name: "Telegram",
      services: this.#deps.services,
      settings: () => this.#config,
      save: () => this.#save(),
      messenger: () => (this.#bot?.owner ? this.#bot.messenger(threadId) : undefined),
      device: {
        chatId: () => devices.chatOf(deviceId),
        startChat: (text) => devices.startChat(deviceId, text),
      },
    });
    this.#topics.set(deviceId, { threadId, gateway });
  }

  /** The gateway of the topic a message was written in; the main one for the main conversation. */
  #gatewayFor(threadId: number | undefined): Gateway {
    if (threadId === undefined) return this.gateway;
    for (const topic of this.#topics.values()) if (topic.threadId === threadId) return topic.gateway;
    return this.gateway;
  }

  /** Forgets the topic gateways: the paired chat changed or went. */
  #dropTopics(): void {
    this.#topics.clear();
    this.#topicsError = undefined;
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
      ...(this.#config.owner && this.#deps.devices?.list().length
        ? {
            deviceTopics: this.#topicsError
              ? { state: "unavailable" as const, error: this.#topicsError }
              : { state: "on" as const },
          }
        : {}),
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
      this.#dropTopics();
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
    this.#dropTopics();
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
    this.#dropTopics();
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
        this.#dropTopics();
        this.#save();
        this.#deps.changed();
        void this.gateway
          .send(`Paired with cockpit.\n\n${helpText("Telegram")}`)
          .then(() => this.syncTopics());
      },
      saveOffset: (offset) => {
        this.#config.offset = offset;
        this.#save();
      },
      status: (state) => {
        if (this.#bot !== bot) return;
        this.#botState = state;
        if (state.state === "connected") {
          this.#username = state.username;
          void this.syncTopics();
        }
        this.#deps.changed();
      },
      onText: (message) =>
        this.#gatewayFor(message.threadId).text({
          text: message.text,
          ...(message.replyTo === undefined ? {} : { replyTo: String(message.replyTo) }),
        }),
      onCallback: (query) => this.#onCallback(bot, query),
      onVoice: (voice) =>
        this.#gatewayFor(voice.threadId).voice({
          mime: voice.mime,
          load: voice.load,
          ...(voice.replyTo === undefined ? {} : { replyTo: String(voice.replyTo) }),
        }),
    });
    this.#bot = bot;
    this.#messenger = bot.messenger();
    this.#loadTopics();
    this.#botState = { state: "connecting" };
    bot.start();
  }

  #onCallback(bot: TelegramBot, query: IncomingCallback): Promise<void> {
    return this.#gatewayFor(query.threadId).picked({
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
