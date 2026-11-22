/**
 * The Telegram gateway in the service: what cockpit tells the paired chat (approvals and questions with
 * buttons, finished and failed runs and chats, budgets, schedule results) and what that chat can ask
 * (`/status`, `/runs`, `/stop`, `/ask` or plain text to the Telegram chat). The bot itself (polling,
 * pairing, sending) lives in @cockpit/gateways; this file decides what to say.
 *
 * The bot token is kept in the OS credential store under `gateway:telegram`, never in the database, logs or
 * frames. Without a token nothing here runs.
 */
import {
  type BotState,
  excerpt,
  type IncomingCallback,
  type IncomingText,
  type InlineKeyboard,
  type StreamedReply,
  TelegramApi,
  TelegramBot,
  TelegramError,
  type TelegramOwner,
  type TelegramUser,
} from "@cockpit/gateways";
import type { Llm, SecretStore } from "@cockpit/llm";
import {
  type BudgetView,
  type ChatMessage,
  FINAL_STATUSES,
  type RunEvent,
  type RunStatus,
  type Schedule,
  type ScheduleFire,
  type TelegramNotify,
  type TelegramView,
} from "@cockpit/protocol";
import type { ChatManager } from "./chats.ts";
import type { ServiceDatabase } from "./db.ts";
import { type Ledger, scopeLabel } from "./ledger.ts";
import { pathKey } from "./projects.ts";
import { RequestError, type RunManager } from "./runs.ts";
import type { Scheduler } from "./scheduler.ts";

/** Name of the bot token in the OS credential store. */
export const TOKEN_SECRET = "gateway:telegram";
/** Row of the gateway's settings in the `gateways` table. */
const GATEWAY_ID = "telegram";
/** How long a pairing code stays valid, and how many wrong codes close it early. */
const PAIRING_MS = 10 * 60_000;
const PAIRING_ATTEMPTS = 10;
/** How much of an answer a notification shows. */
const ANSWER_CHARS = 1_500;

const DEFAULT_NOTIFY: TelegramNotify = { approvals: true, finished: true, budgets: true, schedules: true };

const COMMANDS = [
  { command: "status", description: "Service, live runs and chats, today's spend" },
  { command: "runs", description: "Live runs and busy chats with their ids" },
  { command: "stop", description: "Stop a run or a chat's turn: /stop <id>" },
  { command: "ask", description: "Write to cockpit's agent: /ask <text>" },
  { command: "new", description: "Start a new chat with the next message" },
  { command: "help", description: "What this bot can do" },
] as const;

const HELP = [
  "cockpit on Telegram. Write any message to talk to cockpit's agent (the same tools and approvals as in the app).",
  "",
  ...COMMANDS.map((c) => `/${c.command}: ${c.description}`),
].join("\n");

/** What the gateway keeps in the database. */
interface TelegramConfig {
  /** The bot the token belongs to; a token of another bot starts over. */
  botId?: number;
  owner?: TelegramOwner;
  /** Next update to read from Telegram. */
  offset: number;
  /** The cockpit chat that messages from Telegram go to. */
  chatId?: string;
  notify: TelegramNotify;
}

function readConfig(stored: unknown): TelegramConfig {
  const value = (typeof stored === "object" && stored !== null ? stored : {}) as Record<string, unknown>;
  const owner = value.owner as Record<string, unknown> | undefined;
  const notify = (value.notify ?? {}) as Record<string, unknown>;
  return {
    ...(typeof value.botId === "number" ? { botId: value.botId } : {}),
    ...(owner && typeof owner.chatId === "number" && typeof owner.name === "string"
      ? { owner: { chatId: owner.chatId, name: owner.name } }
      : {}),
    offset: typeof value.offset === "number" ? value.offset : 0,
    ...(typeof value.chatId === "string" ? { chatId: value.chatId } : {}),
    notify: Object.fromEntries(
      Object.entries(DEFAULT_NOTIFY).map(([key, fallback]) => [
        key,
        typeof notify[key] === "boolean" ? notify[key] : fallback,
      ]),
    ) as TelegramNotify,
  };
}

/** An approval or question sent with buttons, waiting for a press. */
interface Prompt {
  target: { kind: "run" | "chat"; id: string };
  kind: "approval" | "question";
  itemId: string;
  options: string[];
  text: string;
  messageId?: number;
}

/** A chat turn asked from Telegram, streamed back into one growing reply. */
interface Stream {
  reply: StreamedReply;
  /** Answers stored so far in this turn. */
  done: string;
  /** The answer being written. */
  draft: string;
  working: boolean;
}

/** What a chat's working turn said, for its "answered" notification; kept from `working` to `idle`. */
interface Turn {
  answer?: string;
  error?: string;
}

const STATE_RANK: Record<BudgetView["state"], number> = { ok: 0, warning: 1, reached: 2 };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

const money = (usd: number) => (usd === 0 ? "$0" : usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`);

const shortId = (id: string) => id.slice(0, 8);

export interface TelegramDeps {
  db: ServiceDatabase;
  secrets: SecretStore;
  llm: Llm;
  runs: RunManager;
  chats: ChatManager;
  ledger: Ledger;
  scheduler: Scheduler;
  homeDir: string;
  version: string;
  startedAt: Date;
  /** The gateway's view or configuration changed. */
  changed(): void;
  /** Bot API address; a local fake in tests. */
  apiBase?: string;
  /** Long-poll timeout in seconds; short in tests. */
  pollSeconds?: number;
}

export class TelegramChannel {
  readonly #deps: TelegramDeps;
  #config: TelegramConfig;
  #bot: TelegramBot | undefined;
  #botState: BotState | undefined;
  #username: string | undefined;
  #pairing: { code: string; expiresAt: number; attempts: number } | undefined;
  readonly #prompts = new Map<string, Prompt>();
  /** `run:<id>:<itemId>` → prompt token. */
  readonly #promptFor = new Map<string, string>();
  readonly #streams = new Map<string, Stream>();
  readonly #turns = new Map<string, Turn>();
  readonly #runAnswers = new Map<string, { answer?: string; error?: string }>();
  readonly #budgetStates = new Map<string, BudgetView["state"]>();
  /** `/new` was sent: the next message starts a new chat. */
  #freshChat = false;

  constructor(deps: TelegramDeps) {
    this.#deps = deps;
    this.#config = readConfig(deps.db.getGatewayConfig(GATEWAY_ID));
    for (const view of deps.ledger.budgets()) this.#budgetStates.set(view.budget.id, view.state);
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
    await bot?.stop();
  }

  get configured(): boolean {
    return this.#bot !== undefined;
  }

  view(): TelegramView {
    const pairing = this.#openPairing();
    const state = this.#botState;
    return {
      state: !this.#bot || !state ? "not_configured" : state.state,
      ...(this.#username ? { botUsername: this.#username } : {}),
      ...(state?.state === "error" ? { error: state.error } : {}),
      ...(this.#config.owner ? { owner: this.#config.owner.name } : {}),
      ...(pairing
        ? { pairingCode: pairing.code, pairingExpiresAt: new Date(pairing.expiresAt).toISOString() }
        : {}),
      notify: this.#config.notify,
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
      this.#config = { botId: me.id, offset: 0, notify: this.#config.notify };
      this.#save();
    }
    await this.stop();
    this.#username = me.username ?? me.first_name;
    this.#launch(token);
    this.#deps.changed();
  }

  async remove(): Promise<void> {
    await this.stop();
    await this.#deps.secrets.delete(TOKEN_SECRET);
    this.#config = { offset: 0, notify: this.#config.notify };
    this.#save();
    this.#pairing = undefined;
    this.#botState = undefined;
    this.#username = undefined;
    this.#deps.changed();
  }

  pair(): void {
    if (!this.#bot) throw new RequestError("Add the bot token first.");
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const code = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
    this.#pairing = { code, expiresAt: Date.now() + PAIRING_MS, attempts: 0 };
    this.#deps.changed();
  }

  unpair(): void {
    delete this.#config.owner;
    this.#bot?.unpair();
    this.#save();
    this.#deps.changed();
  }

  async test(): Promise<void> {
    if (!this.#bot?.owner) throw new RequestError("Pair a Telegram chat first.");
    try {
      await this.#bot.send("Test message from cockpit: notifications reach this chat.");
    } catch (error) {
      throw new RequestError(this.#bot.api.redact(errorText(error)));
    }
  }

  setNotify(notify: TelegramNotify): void {
    this.#config.notify = notify;
    this.#save();
    this.#deps.changed();
  }

  // What the service reports.

  runEvent(runId: string, event: RunEvent): void {
    if (!this.#bot?.owner) return;
    switch (event.kind) {
      case "approval":
      case "question":
        if (this.#config.notify.approvals) this.#ask({ kind: "run", id: runId }, event);
        return;
      case "approval_resolved":
        this.#settle(`run:${runId}:${event.approvalId}`, event.allowed ? "Allowed." : "Denied.");
        return;
      case "question_answered":
        this.#settle(
          `run:${runId}:${event.questionId}`,
          event.answer === undefined ? "No longer waiting." : `Answered: ${event.answer}`,
        );
        return;
      case "message":
        if (event.role === "assistant" && event.text.trim())
          this.#runAnswers.set(runId, { ...this.#runAnswers.get(runId), answer: event.text });
        return;
      case "error":
        this.#runAnswers.set(runId, { ...this.#runAnswers.get(runId), error: event.message });
        return;
      case "status":
        this.#runStatus(runId, event.status, event.detail);
        return;
    }
  }

  chatMessage(chatId: string, message: ChatMessage): void {
    if (!this.#bot?.owner) return;
    const stream = this.#streams.get(chatId);
    const turn = this.#turns.get(chatId);
    if (message.role === "assistant" && message.text.trim()) {
      if (turn) turn.answer = message.text;
      if (stream) {
        stream.done = [stream.done, message.text.trim()].filter(Boolean).join("\n\n");
        stream.draft = "";
        stream.reply.set(this.#render(stream));
      }
    } else if (message.role === "error" || message.role === "note") {
      if (message.role === "error" && turn) turn.error = message.text;
      if (stream) {
        const line = message.role === "error" ? `Error: ${message.text}` : message.text;
        stream.done = [stream.done, line].filter(Boolean).join("\n\n");
        stream.reply.set(this.#render(stream));
      }
    } else if (message.role === "event" && message.event) {
      const { event } = message;
      if (event.kind === "approval" || event.kind === "question") {
        if (this.#config.notify.approvals || stream) this.#ask({ kind: "chat", id: chatId }, event);
      } else if (event.kind === "approval_resolved") {
        this.#settle(`chat:${chatId}:${event.approvalId}`, event.allowed ? "Allowed." : "Denied.");
      } else if (event.kind === "question_answered") {
        this.#settle(
          `chat:${chatId}:${event.questionId}`,
          event.answer === undefined ? "No longer waiting." : `Answered: ${event.answer}`,
        );
      }
    }
  }

  chatDelta(chatId: string, text: string): void {
    const stream = this.#streams.get(chatId);
    if (!stream) return;
    stream.draft += text;
    stream.reply.set(this.#render(stream));
  }

  chatStatus(chatId: string, status: RunStatus): void {
    const stream = this.#streams.get(chatId);
    // A chat's agent reports `starting` and `idle` when it comes up, before the turn works.
    if (status === "working") {
      if (!this.#turns.has(chatId)) this.#turns.set(chatId, {});
      if (stream) stream.working = true;
      return;
    }
    if (status !== "idle" && !FINAL_STATUSES.includes(status)) return;
    if (stream?.working) {
      this.#streams.delete(chatId);
      void stream.reply.finish(this.#render(stream, "(No answer.)"));
    }
    if (FINAL_STATUSES.includes(status)) this.#settleAll("chat", chatId, "The chat stopped.");
    const turn = this.#turns.get(chatId);
    if (!turn) return;
    this.#turns.delete(chatId);
    if (stream || !this.#config.notify.finished || this.#deps.scheduler.watches(chatId)) return;
    const title = this.#deps.db.getChat(chatId)?.title ?? "Chat";
    void this.#send(
      turn.error
        ? `Chat "${title}" failed: ${turn.error}`
        : `Chat "${title}" answered:\n\n${excerpt(turn.answer ?? "(No answer.)", ANSWER_CHARS)}`,
    );
  }

  /** Budgets after any change in spend: tells when one passes 80% or 100%. */
  budgetsChanged(views: readonly BudgetView[]): void {
    for (const view of views) {
      const before = this.#budgetStates.get(view.budget.id) ?? "ok";
      this.#budgetStates.set(view.budget.id, view.state);
      if (STATE_RANK[view.state] <= STATE_RANK[before] || !this.#config.notify.budgets) continue;
      const { budget } = view;
      const spent = `${money(view.spentUsd)} of ${money(budget.dailyUsd)} today`;
      const then =
        view.state === "warning"
          ? ""
          : budget.action === "block"
            ? " cockpit's calls in its scope wait until midnight."
            : budget.action === "fallback"
              ? ` Calls switch to ${budget.fallbackModel}.`
              : "";
      void this.#send(
        `The daily budget for ${scopeLabel(budget, this.#deps.llm)} is ${view.state === "reached" ? "used up" : "over 80%"}: ${spent}.${then}`,
      );
    }
  }

  scheduleResult(schedule: Schedule, fire: ScheduleFire): void {
    if (!this.#config.notify.schedules) return;
    const late = fire.trigger === "missed" ? " (late: the service was off at its time)" : "";
    void this.#send(
      fire.status === "failed"
        ? `Schedule "${schedule.name}"${late} failed: ${fire.detail ?? "it could not start."}`
        : `Schedule "${schedule.name}"${late}:\n\n${fire.detail ?? "Done."}`,
    );
  }

  // The bot.

  #launch(token: string): void {
    const bot = new TelegramBot({
      token,
      ...(this.#deps.apiBase === undefined ? {} : { apiBase: this.#deps.apiBase }),
      ...(this.#deps.pollSeconds === undefined ? {} : { pollSeconds: this.#deps.pollSeconds }),
      offset: this.#config.offset,
      ...(this.#config.owner ? { owner: this.#config.owner } : {}),
      commands: COMMANDS,
      claimPairing: (code) => this.#claim(code),
      paired: (owner) => {
        this.#config.owner = owner;
        this.#save();
        this.#deps.changed();
        void this.#send(`Paired with cockpit.\n\n${HELP}`);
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
      onText: (message) => this.#onText(message),
      onCallback: (query) => this.#onCallback(query),
    });
    this.#bot = bot;
    this.#botState = { state: "connecting" };
    bot.start();
  }

  #openPairing() {
    if (this.#pairing && this.#pairing.expiresAt <= Date.now()) this.#pairing = undefined;
    return this.#pairing;
  }

  #claim(code: string): boolean {
    const pairing = this.#openPairing();
    if (!pairing) return false;
    const given = new TextEncoder().encode(code);
    const wanted = new TextEncoder().encode(pairing.code);
    let difference = given.length ^ wanted.length;
    for (let i = 0; i < wanted.length; i++) difference |= (given[i] ?? 0) ^ (wanted[i] ?? 0);
    if (difference === 0) {
      this.#pairing = undefined;
      return true;
    }
    if (++pairing.attempts >= PAIRING_ATTEMPTS) {
      this.#pairing = undefined;
      this.#deps.changed();
    }
    return false;
  }

  #save(): void {
    this.#deps.db.setGatewayConfig(GATEWAY_ID, this.#config);
  }

  async #send(
    text: string,
    options: { keyboard?: InlineKeyboard; replyTo?: number } = {},
  ): Promise<number[]> {
    const bot = this.#bot;
    if (!bot) return [];
    try {
      return await bot.send(text, options);
    } catch (error) {
      console.error("Sending a Telegram message failed:", bot.api.redact(errorText(error)));
      return [];
    }
  }

  #render(stream: Stream, empty = "Thinking…"): string {
    return [stream.done, stream.draft.trim()].filter(Boolean).join("\n\n") || empty;
  }

  #runStatus(runId: string, status: RunStatus, detail?: string): void {
    const answers = this.#runAnswers.get(runId);
    const ended = status === "idle" || FINAL_STATUSES.includes(status);
    if (!ended) return;
    this.#runAnswers.delete(runId);
    if (FINAL_STATUSES.includes(status)) this.#settleAll("run", runId, "The run ended.");
    if (status === "done" || status === "cancelled" || status === "interrupted") return;
    if (!this.#config.notify.finished || this.#deps.scheduler.watches(runId)) return;
    const title = this.#deps.db.getRun(runId)?.title ?? "Run";
    void this.#send(
      status === "failed"
        ? `Run "${title}" failed: ${answers?.error ?? detail ?? "no reason given."}`
        : `Run "${title}" finished its turn${answers?.answer ? `:\n\n${excerpt(answers.answer, ANSWER_CHARS)}` : "."}`,
    );
  }

  /** Sends an approval or a question with buttons to answer it. */
  #ask(
    target: Prompt["target"],
    event: Extract<RunEvent, { kind: "approval" } | { kind: "question" }>,
  ): void {
    const name =
      target.kind === "run"
        ? `Run "${this.#deps.db.getRun(target.id)?.title ?? "run"}"`
        : `Chat "${this.#deps.db.getChat(target.id)?.title ?? "chat"}"`;
    const token = crypto.randomUUID().slice(0, 8);
    const prompt: Prompt =
      event.kind === "approval"
        ? {
            target,
            kind: "approval",
            itemId: event.approvalId,
            options: ["Allow", "Deny"],
            text: `${name} needs approval${event.agent ? ` (helper ${event.agent})` : ""}:\n${event.tool}: ${event.summary}`,
          }
        : {
            target,
            kind: "question",
            itemId: event.questionId,
            options: event.options,
            text: `${name} asks:\n${event.question}${event.allowText ? "\n\nReply to this message to answer in your own words." : ""}`,
          };
    this.#prompts.set(token, prompt);
    this.#promptFor.set(`${target.kind}:${target.id}:${prompt.itemId}`, token);
    // callback_data is limited to 64 bytes, so buttons carry a short token instead of the ids.
    const keyboard: InlineKeyboard =
      prompt.kind === "approval"
        ? [prompt.options.map((text, index) => ({ text, callback_data: `${token}:${index}` }))]
        : prompt.options.map((text, index) => [
            { text: excerpt(text, 60), callback_data: `${token}:${index}` },
          ]);
    void this.#send(prompt.text, { keyboard }).then((ids) => {
      prompt.messageId = ids.at(-1);
    });
  }

  /** An approval or question was answered (from anywhere): its message loses its buttons and says how. */
  #settle(key: string, outcome: string): void {
    const token = this.#promptFor.get(key);
    if (token === undefined) return;
    this.#promptFor.delete(key);
    const prompt = this.#prompts.get(token);
    this.#prompts.delete(token);
    const bot = this.#bot;
    if (!prompt || prompt.messageId === undefined || !bot) return;
    bot.edit(prompt.messageId, `${prompt.text}\n\n${outcome}`).catch((error: unknown) => {
      console.error("Updating a Telegram message failed:", bot.api.redact(errorText(error)));
    });
  }

  #settleAll(kind: "run" | "chat", id: string, outcome: string): void {
    for (const key of [...this.#promptFor.keys()])
      if (key.startsWith(`${kind}:${id}:`)) this.#settle(key, outcome);
  }

  #answerPrompt(prompt: Prompt, answer: { allow: boolean } | { text: string }): void {
    const { target, itemId } = prompt;
    if ("allow" in answer) {
      if (target.kind === "run") this.#deps.runs.answer(target.id, itemId, { allow: answer.allow });
      else this.#deps.chats.answer(target.id, itemId, { allow: answer.allow });
    } else if (target.kind === "run") this.#deps.runs.reply(target.id, itemId, answer.text);
    else this.#deps.chats.reply(target.id, itemId, answer.text);
  }

  async #onCallback(query: IncomingCallback): Promise<void> {
    const bot = this.#bot;
    if (!bot) return;
    const [token = "", indexText = ""] = query.data.split(":");
    const prompt = this.#prompts.get(token);
    const index = Number(indexText);
    if (!prompt || !(index >= 0 && index < prompt.options.length)) {
      await bot.api.answerCallbackQuery(query.id, "This no longer waits for an answer.");
      if (query.messageId !== undefined && bot.owner)
        await bot.api.removeKeyboard(bot.owner.chatId, query.messageId).catch(() => {});
      return;
    }
    const option = prompt.options[index] as string;
    try {
      this.#answerPrompt(prompt, prompt.kind === "approval" ? { allow: index === 0 } : { text: option });
      const toast = prompt.kind === "question" ? `Answered: ${option}` : index === 0 ? "Allowed" : "Denied";
      await bot.api.answerCallbackQuery(query.id, toast);
    } catch (error) {
      await bot.api.answerCallbackQuery(query.id, excerpt(errorText(error), 180));
      this.#settle(`${prompt.target.kind}:${prompt.target.id}:${prompt.itemId}`, errorText(error));
    }
  }

  async #onText(message: IncomingText): Promise<void> {
    const text = message.text.trim();
    const command = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
    if (!command) {
      // A reply to a question that takes own words answers it.
      const token = [...this.#prompts.entries()].find(
        ([, p]) => p.kind === "question" && message.replyTo !== undefined && p.messageId === message.replyTo,
      )?.[0];
      const prompt = token === undefined ? undefined : this.#prompts.get(token);
      if (prompt) {
        try {
          this.#answerPrompt(prompt, { text });
        } catch (error) {
          await this.#send(errorText(error));
        }
        return;
      }
      await this.#converse(text);
      return;
    }
    const argument = command[2]?.trim() ?? "";
    switch (command[1]?.toLowerCase()) {
      case "start":
      case "help":
        await this.#send(HELP);
        return;
      case "status":
        await this.#send(this.#statusText());
        return;
      case "runs":
        await this.#send(this.#runsText());
        return;
      case "stop":
        await this.#send(await this.#stopCommand(argument));
        return;
      case "ask":
        if (!argument) await this.#send("Write the message after /ask, e.g. /ask what changed today?");
        else await this.#converse(argument);
        return;
      case "new":
        this.#freshChat = true;
        await this.#send("The next message starts a new chat.");
        return;
      default:
        await this.#send("Unknown command. /help lists what this bot can do.");
    }
  }

  /** Sends text to the Telegram chat (a cockpit chat), and streams the answer back. */
  async #converse(text: string): Promise<void> {
    const bot = this.#bot;
    if (!bot) return;
    const { chats, db } = this.#deps;
    const chatId = this.#freshChat ? undefined : this.#config.chatId;
    const row = chatId === undefined ? undefined : db.getChat(chatId);
    // A chat whose agent is not alive in this service is idle; the list knows the live ones.
    const current = row && {
      id: row.id,
      status: "idle" as const,
      pendingQuestions: [],
      ...chats.summaries().find((c) => c.id === row.id),
    };
    const question = current?.pendingQuestions[0];
    if (current && question) {
      try {
        chats.reply(current.id, question.questionId, text);
      } catch (error) {
        await this.#send(errorText(error));
      }
      return;
    }
    if (current && current.status !== "idle") {
      await this.#send(
        current.status === "waiting"
          ? "The chat waits for an approval above."
          : `The chat is still working. /stop ${shortId(current.id)} ends its turn.`,
      );
      return;
    }
    const stream: Stream = { reply: bot.reply(), done: "", draft: "", working: false };
    stream.reply.set("Thinking…");
    try {
      if (current) {
        this.#streams.set(current.id, stream);
        await chats.send({ chatId: current.id, text });
        return;
      }
      const source =
        (this.#config.chatId ? db.getChat(this.#config.chatId) : undefined) ?? db.listChats(1)[0];
      if (!source) {
        await stream.reply.finish(
          "No model to use yet: start one chat in cockpit first, then this chat uses the same model.",
        );
        return;
      }
      const chatId = chats.create({
        model: source.model,
        text,
        ...(source.accountId ? { accountId: source.accountId } : {}),
      });
      // The new chat started working inside `create`.
      stream.working = true;
      this.#streams.set(chatId, stream);
      this.#config.chatId = chatId;
      this.#freshChat = false;
      this.#save();
    } catch (error) {
      for (const [id, s] of this.#streams) if (s === stream) this.#streams.delete(id);
      await stream.reply.finish(errorText(error));
    }
  }

  #folder(path: string): string {
    const home = this.#deps.homeDir;
    if (pathKey(path) === pathKey(home)) return "~";
    return pathKey(path).startsWith(`${pathKey(home)}${path.includes("\\") ? "\\" : "/"}`)
      ? `~${path.slice(home.length)}`
      : path;
  }

  #statusText(): string {
    const { runs, chats, ledger, scheduler, version, startedAt } = this.#deps;
    const live = runs.summaries().filter((r) => !FINAL_STATUSES.includes(r.status));
    const waiting = live.filter((r) => r.status === "waiting").length;
    const busyChats = chats.summaries().filter((c) => c.status !== "idle");
    const spend = ledger.spendToday();
    const next = scheduler.upcoming();
    return [
      `cockpit service ${version}, up ${duration(Date.now() - startedAt.getTime())}.`,
      `Runs: ${live.length} live${waiting > 0 ? `, ${waiting} waiting for you` : ""}.`,
      `Chats: ${busyChats.length} working${busyChats.some((c) => c.status === "waiting") ? " (some wait for you)" : ""}.`,
      `Today: ${money(spend.billedUsd)} billed, ≈${money(spend.estimatedUsd)} estimated.`,
      next
        ? `Next schedule: ${next.name} at ${new Date(next.at).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}.`
        : "No schedule is on.",
    ].join("\n");
  }

  #runsText(): string {
    const { runs, chats } = this.#deps;
    const live = runs.summaries().filter((r) => !FINAL_STATUSES.includes(r.status));
    const busy = chats.summaries().filter((c) => c.status !== "idle");
    if (live.length === 0 && busy.length === 0) return "No live runs and no busy chats.";
    const lines = [
      ...live.map((r) => `${shortId(r.id)} · ${r.status} · ${r.title} · ${this.#folder(r.cwd)}`),
      ...busy.map((c) => `${shortId(c.id)} · chat ${c.status} · ${c.title}`),
    ];
    return `${lines.join("\n")}\n\n/stop <id> stops one.`;
  }

  async #stopCommand(prefix: string): Promise<string> {
    if (prefix.length < 4) return "Give at least 4 characters of the id: /stop <id>. /runs lists them.";
    const { runs, chats } = this.#deps;
    const key = prefix.toLowerCase();
    const matches = [
      ...runs
        .summaries()
        .filter((r) => !FINAL_STATUSES.includes(r.status) && r.id.startsWith(key))
        .map((r) => ({ kind: "run" as const, id: r.id, title: r.title })),
      ...chats
        .summaries()
        .filter((c) => c.status !== "idle" && c.id.startsWith(key))
        .map((c) => ({ kind: "chat" as const, id: c.id, title: c.title })),
    ];
    const [match] = matches;
    if (!match) return `No live run or busy chat has an id starting with ${prefix}.`;
    if (matches.length > 1) return `${matches.length} match ${prefix}; give more of the id.`;
    try {
      if (match.kind === "run") await runs.stop(match.id);
      else await chats.stop(match.id);
    } catch (error) {
      return errorText(error);
    }
    return `Stopped ${match.kind} "${match.title}".`;
  }
}
