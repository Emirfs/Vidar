/**
 * What a gateway says and hears, whatever the platform. The service hands every gateway each run event,
 * chat message and new inbox item; `Gateway` decides what the owner is told (approvals and questions with
 * choices, finished and failed runs and chats that are forwarded, task and schedule results, budgets) and
 * what the owner's messages do (`/status`, `/runs`, `/stop`, `/ask`, `/new`, plain text and voice notes to a
 * chat of the gateway's own). The platform behind it is a `Messenger` (packages/gateways): Telegram shows
 * choices as buttons and edits a growing answer in place; WhatsApp numbers the choices ("1 = Allow, 2 =
 * Deny") and sends the answer once it is done.
 */
import { type Choices, excerpt, type Messenger, StreamedReply } from "@vidar/gateways";
import type { FieldAccess } from "@vidar/harness";
import {
  type ChatMessage,
  type GatewayNotify,
  type InboxItem,
  type InboxKind,
  isBusy,
  type RunEvent,
  type RunStatus,
} from "@vidar/protocol";
import type { ChatManager } from "./chats.ts";
import type { ServiceDatabase } from "./db.ts";
import { money } from "./inbox.ts";
import type { Ledger } from "./ledger.ts";
import { pathKey } from "./projects.ts";
import { RequestError, type RunManager } from "./runs.ts";
import type { Scheduler } from "./scheduler.ts";
import type { VoiceService } from "./voice.ts";

/** How much of an answer a notification shows. */
const ANSWER_CHARS = 1_500;
/** How much of a voice note's transcript is echoed back. */
const HEARD_CHARS = 300;
/** How long a pairing code stays valid, and how many wrong codes close it early. */
const PAIRING_MS = 10 * 60_000;
const PAIRING_ATTEMPTS = 10;

export const DEFAULT_NOTIFY: GatewayNotify = {
  approvals: true,
  finished: true,
  budgets: true,
  schedules: true,
  tasks: true,
  incidents: true,
  reports: true,
};

/**
 * The switch that lets an inbox item through. Approvals and questions are sent from the run or chat event
 * itself, with choices, so their items are not sent again.
 */
const ITEM_SWITCH: Record<InboxKind, keyof GatewayNotify | undefined> = {
  task: "tasks",
  schedule: "schedules",
  budget: "budgets",
  incident: "incidents",
  // A customer notice waits for the owner like an approval does.
  notice: "approvals",
  // A goal waits for the owner like an approval does (ADR 0038).
  goal: "approvals",
  report: "reports",
  // A held conversation between agents waits for the owner like an approval does.
  talk: "approvals",
  // A day summary goes where the reports go.
  day: "reports",
  approval: undefined,
};

/** The `gateways` row of the one setting every gateway shares: whether new runs and chats are forwarded. */
const FORWARDING_ID = "forwarding";

/** Whether new runs and chats are sent to the gateways; on until the owner turns it off. */
export function readForwardByDefault(db: ServiceDatabase): boolean {
  const stored = (db.getGatewayConfig(FORWARDING_ID) ?? {}) as { byDefault?: unknown };
  return stored.byDefault !== false;
}

export function saveForwardByDefault(db: ServiceDatabase, forward: boolean): void {
  db.setGatewayConfig(FORWARDING_ID, { byDefault: forward });
}

export const COMMANDS = [
  { command: "status", description: "Service, working runs and chats, today's spend" },
  { command: "runs", description: "Runs and chats on a turn, with their ids" },
  { command: "stop", description: "Stop the turn of a run or a chat: /stop <id>" },
  { command: "ask", description: "Write to Vidar's agent: /ask <text>" },
  { command: "new", description: "Start a new chat with the next message" },
  { command: "bots", description: "Your bots and what they are doing; write to one as @handle <text>" },
  { command: "feedback", description: "Teach a bot a rule: /feedback @handle <rule>" },
  { command: "incidents", description: "Open field incidents and who is on them" },
  {
    command: "maintenance",
    description:
      "Maintenance windows: /maintenance <site or box> <hours> [reason], /maintenance end <site, box or id>",
  },
  { command: "ack", description: "Take up a critical incident and stop its escalation: /ack <id>" },
  { command: "notices", description: "Customer notices waiting for you" },
  { command: "approve", description: "Approve a customer notice and get its send link: /approve <id>" },
  { command: "reject", description: "Reject a customer notice: /reject <id> [why]" },
  { command: "help", description: "What Vidar can do here" },
] as const;

/** What `/help` and pairing say, for a gateway called `name`. */
export function helpText(name: string): string {
  return [
    `Vidar on ${name}. Write any message, or send a voice note, to talk to Vidar's agent (the same tools and approvals as in the app).`,
    "Start a message with @handle to give it to one of your bots, e.g. @lead check the field boxes, or ask your lead about the field: @lead why did the AC box go offline yesterday?",
    "",
    ...COMMANDS.map((c) => `/${c.command}: ${c.description}`),
  ].join("\n");
}

/** The gateway's settings every platform keeps in its `gateways` row. */
export interface GatewaySettings {
  /** The Vidar chat that messages from the gateway go to. */
  chatId?: string;
  notify: GatewayNotify;
  voiceReplies: boolean;
}

/** Reads the shared settings from a stored row, with defaults for anything missing. */
export function readSettings(value: Record<string, unknown>): GatewaySettings {
  const notify = (value.notify ?? {}) as Record<string, unknown>;
  return {
    ...(typeof value.chatId === "string" ? { chatId: value.chatId } : {}),
    notify: Object.fromEntries(
      Object.entries(DEFAULT_NOTIFY).map(([key, fallback]) => [
        key,
        typeof notify[key] === "boolean" ? notify[key] : fallback,
      ]),
    ) as GatewayNotify,
    voiceReplies: value.voiceReplies === true,
  };
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The one-time code that pairs a chat: 12 random characters, valid for 10 minutes, closed after 10 wrong
 * tries, compared in constant time.
 */
export class PairingCode {
  #open: { code: string; expiresAt: number; attempts: number } | undefined;
  readonly #changed: () => void;

  constructor(changed: () => void) {
    this.#changed = changed;
  }

  open(): void {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const code = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
    this.#open = { code, expiresAt: Date.now() + PAIRING_MS, attempts: 0 };
    this.#changed();
  }

  close(): void {
    this.#open = undefined;
  }

  /** The open code for a view, if any. */
  view(): { pairingCode: string; pairingExpiresAt: string } | Record<string, never> {
    const open = this.#current();
    return open ? { pairingCode: open.code, pairingExpiresAt: new Date(open.expiresAt).toISOString() } : {};
  }

  /** Consumes the code: true only for the one open right now. */
  claim(code: string): boolean {
    const open = this.#current();
    if (!open) return false;
    const given = new TextEncoder().encode(code);
    const wanted = new TextEncoder().encode(open.code);
    let difference = given.length ^ wanted.length;
    for (let i = 0; i < wanted.length; i++) difference |= (given[i] ?? 0) ^ (wanted[i] ?? 0);
    if (difference === 0) {
      this.#open = undefined;
      return true;
    }
    if (++open.attempts >= PAIRING_ATTEMPTS) {
      this.#open = undefined;
      this.#changed();
    }
    return false;
  }

  #current() {
    if (this.#open && this.#open.expiresAt <= Date.now()) this.#open = undefined;
    return this.#open;
  }
}

export interface GatewayServices {
  db: ServiceDatabase;
  runs: RunManager;
  chats: ChatManager;
  ledger: Ledger;
  scheduler: Scheduler;
  voice: VoiceService;
  homeDir: string;
  version: string;
  startedAt: Date;
  /** The owner's bots (ADR 0022): reached from the phone as @handle. */
  bots?: GatewayBots;
  /** The field: incidents and maintenance windows, acting as the owner. */
  field?: FieldAccess;
  /** Customer notices the bots drafted, for the owner to approve from the phone. */
  notices?: GatewayNotices;
  /** Taking up a critical incident stops its escalation (phase 7). */
  reach?: { ack(incidentId: string): string };
}

/** What the gateway needs of the customer notices. */
export interface GatewayNotices {
  /** Drafts waiting for the owner. */
  drafts(): readonly { id: string; to: string; channel: string; body: string; site?: string }[];
  /** Approves or rejects one; an approval answers with the link that opens it ready to send. */
  decide(
    id: string,
    status: "approved" | "rejected",
    note?: string,
  ): { to: string; body: string; link?: string };
}

/** What the gateway needs of the bots. */
export interface GatewayBots {
  list(): readonly {
    id: string;
    name: string;
    handle: string;
    enabled: boolean;
    state: string;
    cards: number;
  }[];
  /** Wakes the bot with the owner's message; resolves with its chat. */
  phone(botId: string, text: string): Promise<string>;
  learn(botId: string, text: string): void;
  /** The owner's word on a goal in review or stuck (ADR 0038). */
  reviewGoal?(botId: string, decision: "approve" | "back", note?: string): void;
}

export interface GatewayOptions {
  /** The platform's name in messages and logs: "Telegram", "WhatsApp". */
  name: string;
  services: GatewayServices;
  settings(): GatewaySettings;
  save(): void;
  /** The owner's conversation, while the gateway is connected and paired. */
  messenger(): Messenger | undefined;
  /**
   * Makes this gateway one ESP device's topic (ADR 0017): it hears only that device's chat, reports no runs
   * and no inbox items, and the first message written there starts the device's chat.
   */
  device?: { chatId(): string | undefined; startChat(text: string): Promise<string> };
  /** Chats a device topic reports: the main conversation leaves them to it. */
  elsewhere?(chatId: string): boolean;
}

/** A choice the owner picked from buttons (Telegram). */
export interface Picked {
  data: string;
  /** Shows a short confirmation where the platform has one (Telegram's toast). */
  answer(toast: string): Promise<void>;
  /** The choice belongs to nothing that still waits: its buttons go. */
  expired(): Promise<void>;
}

/**
 * An approval or question sent with choices, waiting for an answer; or a bot's goal waiting for the owner's
 * review (ADR 0038), whose target is the bot.
 */
interface Prompt {
  target: { kind: "run" | "chat" | "goal"; id: string };
  kind: "approval" | "question" | "goal";
  itemId: string;
  options: string[];
  text: string;
  messageId?: string;
  /** Settles once the message is sent and `messageId` known: an answer can arrive before Telegram replied. */
  sent?: Promise<void>;
}

/** A chat turn asked from the gateway, answered into one reply. */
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

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

const shortId = (id: string) => id.slice(0, 8);

export class Gateway {
  readonly #options: GatewayOptions;
  readonly #services: GatewayServices;
  readonly #prompts = new Map<string, Prompt>();
  /** `run:<id>:<itemId>` → prompt token. */
  readonly #promptFor = new Map<string, string>();
  readonly #streams = new Map<string, Stream>();
  readonly #turns = new Map<string, Turn>();
  readonly #runAnswers = new Map<string, { answer?: string; error?: string }>();
  /** `/new` was sent: the next message starts a new chat. */
  #freshChat = false;
  /**
   * Bots the owner wrote to from here: once the bot's turn on it ends, its answers come back. `skip` counts
   * turns that were already under way when the message went (it reaches the bot after them).
   */
  readonly #botReplies = new Map<
    string,
    { afterSeq: number; started: boolean; skip: number; handle: string }
  >();

  constructor(options: GatewayOptions) {
    this.#options = options;
    this.#services = options.services;
  }

  get #settings(): GatewaySettings {
    return this.#options.settings();
  }

  /** The Vidar chat messages from the gateway go to (a device topic's: its device's), if it has one. */
  get chatId(): string | undefined {
    return this.#options.device ? this.#options.device.chatId() : this.#settings.chatId;
  }

  /** Sends text to the owner; errors are logged, not thrown. Returns the sent message ids. */
  async send(text: string, options: { choices?: Choices; replyTo?: string } = {}): Promise<string[]> {
    const messenger = this.#options.messenger();
    if (!messenger) return [];
    try {
      return await messenger.send(text, options);
    } catch (error) {
      console.error(`Sending a ${this.#options.name} message failed:`, messenger.redact(errorText(error)));
      return [];
    }
  }

  /** The owner's own gateway (not a device's topic): reports, digests and alerts go only here. */
  get forOwner(): boolean {
    return !this.#options.device;
  }

  /** Something that cannot wait: the text, then the same as a voice note (when voice works). */
  async alert(text: string): Promise<void> {
    await this.send(text);
    await this.#speak(text);
  }

  /** Sends the test message, or says why it cannot. */
  async test(): Promise<void> {
    const messenger = this.#options.messenger();
    if (!messenger) throw new RequestError(`Pair a ${this.#options.name} chat first.`);
    try {
      await messenger.send(`Test message from Vidar: notifications reach this chat.`);
    } catch (error) {
      throw new RequestError(messenger.redact(errorText(error)));
    }
  }

  /** Forgets every prompt and stream: the owner changed or the gateway stopped. */
  reset(): void {
    this.#prompts.clear();
    this.#promptFor.clear();
    this.#streams.clear();
  }

  // What the service reports.

  runEvent(runId: string, event: RunEvent): void {
    if (this.#options.device || !this.#options.messenger()) return;
    switch (event.kind) {
      case "approval":
      case "question":
        if (this.#settings.notify.approvals) this.#ask({ kind: "run", id: runId }, event);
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
    if (!this.#mine(chatId) || !this.#options.messenger()) return;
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
        if (this.#settings.notify.approvals || stream) this.#ask({ kind: "chat", id: chatId }, event);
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
    if (!this.#mine(chatId)) return;
    this.#botStatus(chatId, status);
    const stream = this.#streams.get(chatId);
    // A chat's agent reports `starting` and `idle` when it comes up, before the turn works.
    if (status === "working") {
      if (!this.#turns.has(chatId)) this.#turns.set(chatId, {});
      if (stream) stream.working = true;
      return;
    }
    if (status !== "idle" && status !== "failed") return;
    if (stream?.working) {
      this.#streams.delete(chatId);
      const answer = this.#render(stream, "(No answer.)");
      void stream.reply.finish(answer).then(() => {
        if (this.#settings.voiceReplies && stream.done) return this.#speak(stream.done);
      });
    }
    if (status === "failed") this.#settleAll("chat", chatId, "The chat's turn failed.");
    const turn = this.#turns.get(chatId);
    if (!turn) return;
    this.#turns.delete(chatId);
    if (stream || !this.#settings.notify.finished || this.#services.scheduler.watches(chatId)) return;
    // The gateway's own chat is its conversation, and a device topic's chat is that topic's: their answers
    // come here whatever their flag says.
    if (!this.#options.device && chatId !== this.#settings.chatId && !this.#services.chats.forwards(chatId))
      return;
    const title = this.#services.db.getChat(chatId)?.title ?? "Chat";
    void this.send(
      turn.error
        ? `Chat "${title}" failed: ${turn.error}`
        : `Chat "${title}" answered:\n\n${excerpt(turn.answer ?? "(No answer.)", ANSWER_CHARS)}`,
    );
  }

  /** A new inbox item: sent when its switch is on. */
  inboxItem(item: InboxItem): void {
    if (this.#options.device) return;
    const notify = ITEM_SWITCH[item.kind];
    if (notify === undefined || !this.#settings.notify[notify]) return;
    if (item.kind === "goal" && item.botId && item.tone !== "ok" && this.#services.bots?.reviewGoal) {
      this.#askGoal(item, item.botId);
      return;
    }
    const lines = [
      item.detail ? `${item.title}:\n\n${excerpt(item.detail, ANSWER_CHARS)}` : `${item.title}.`,
    ];
    const facts = [
      item.files?.length ? `Changed: ${item.files.join(", ")}` : "",
      item.costUsd === undefined ? "" : `Cost: ${item.costIsEstimate ? "≈" : ""}${money(item.costUsd)}`,
    ].filter(Boolean);
    if (facts.length > 0) lines.push(facts.join("\n"));
    void this.send(lines.join("\n\n"));
  }

  // What the owner sends.

  /** A choice picked from buttons. */
  async picked(pick: Picked): Promise<void> {
    const [token = "", indexText = ""] = pick.data.split(":");
    const prompt = this.#prompts.get(token);
    const index = Number(indexText);
    if (!prompt || !(index >= 0 && index < prompt.options.length)) {
      await pick.answer("This no longer waits for an answer.");
      await pick.expired().catch(() => {});
      return;
    }
    await pick.answer(this.#choose(prompt, index));
  }

  /** A text message from the owner. */
  async text(message: { text: string; replyTo?: string }): Promise<void> {
    const text = message.text.trim();
    const command = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
    if (!command) {
      if (await this.#numberedChoice(text, message.replyTo)) return;
      const toBot = /^@([a-z0-9][a-z0-9-]*)[\s,:]+([\s\S]+)$/i.exec(text);
      if (toBot && this.#services.bots) {
        await this.#toBot(toBot[1] as string, (toBot[2] as string).trim());
        return;
      }
      // A reply to a question that takes own words answers it.
      const prompt = [...this.#prompts.values()].find(
        (p) =>
          (p.kind === "question" || p.kind === "goal") &&
          message.replyTo !== undefined &&
          p.messageId === message.replyTo,
      );
      if (prompt) {
        try {
          this.#answerPrompt(prompt, { text });
        } catch (error) {
          await this.send(errorText(error));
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
        await this.send(helpText(this.#options.name));
        return;
      case "status":
        await this.send(this.#statusText());
        return;
      case "runs":
        await this.send(this.#runsText());
        return;
      case "stop":
        await this.send(await this.#stopCommand(argument));
        return;
      case "ask":
        if (!argument) await this.send("Write the message after /ask, e.g. /ask what changed today?");
        else await this.#converse(argument);
        return;
      case "new":
        this.#freshChat = true;
        await this.send("The next message starts a new chat.");
        return;
      case "bots":
        await this.send(this.#botsText());
        return;
      case "feedback":
        await this.send(this.#feedback(argument));
        return;
      case "incidents":
        await this.send(this.#incidentsText());
        return;
      case "maintenance":
        await this.send(this.#maintenanceCommand(argument));
        return;
      case "notices":
        await this.send(this.#noticesText());
        return;
      case "ack": {
        const { reach } = this.#services;
        if (!reach) await this.send("Escalation is not set up here.");
        else if (!argument) await this.send("Write it as /ack <id>. /incidents lists them.");
        else {
          try {
            await this.send(reach.ack(argument.split(/\s+/)[0] as string));
          } catch (error) {
            await this.send(errorText(error));
          }
        }
        return;
      }
      case "approve":
      case "reject":
        await this.send(
          this.#decideNotice(command[1]?.toLowerCase() === "approve" ? "approve" : "reject", argument),
        );
        return;
      default:
        await this.send("Unknown command. /help lists what Vidar can do here.");
    }
  }

  /** A voice note from the owner: transcribed on this machine, echoed briefly, then handled as text. */
  async voice(note: { mime: string; replyTo?: string; load(): Promise<Uint8Array> }): Promise<void> {
    const { voice } = this.#services;
    let heard: string;
    try {
      if (!voice.canTranscribe())
        await this.send("Getting speech to text ready (the first voice note downloads it)…");
      heard = await voice.transcribe(await note.load(), note.mime);
    } catch (error) {
      await this.send(`Could not turn the voice note into text: ${errorText(error)}`);
      return;
    }
    if (!heard) {
      await this.send("No words in that voice note.");
      return;
    }
    await this.send(`Heard: ${excerpt(heard, HEARD_CHARS)}`);
    await this.text({ text: heard, ...(note.replyTo === undefined ? {} : { replyTo: note.replyTo }) });
  }

  // Inside.

  #render(stream: Stream, empty = "Thinking…"): string {
    return [stream.done, stream.draft.trim()].filter(Boolean).join("\n\n") || empty;
  }

  /** Sends a finished answer again as a voice note. */
  async #speak(text: string): Promise<void> {
    const messenger = this.#options.messenger();
    if (!messenger) return;
    try {
      await messenger.sendVoice(await this.#services.voice.voiceNote(text));
    } catch (error) {
      console.error(`Sending a ${this.#options.name} voice note failed:`, messenger.redact(errorText(error)));
    }
  }

  #runStatus(runId: string, status: RunStatus, detail?: string): void {
    const answers = this.#runAnswers.get(runId);
    if (isBusy(status)) return;
    this.#runAnswers.delete(runId);
    // At rest nothing waits for an answer any more (an engine released mid-turn leaves its asks open).
    this.#settleAll("run", runId, "The turn ended.");
    // Stopped by the user or cut off (service stopped, worker offline): nothing to report.
    if (status === "cancelled" || status === "interrupted") return;
    // A schedule's or a task's run is reported by that schedule's or task's inbox item.
    const { scheduler, db, runs } = this.#services;
    if (
      !this.#settings.notify.finished ||
      !runs.forwards(runId) ||
      scheduler.watches(runId) ||
      db.taskForRun(runId) !== undefined
    )
      return;
    const title = db.getRun(runId)?.title ?? "Run";
    void this.send(
      status === "failed"
        ? `Run "${title}" failed: ${answers?.error ?? detail ?? "no reason given."}`
        : `Run "${title}" finished its turn${answers?.answer ? `:\n\n${excerpt(answers.answer, ANSWER_CHARS)}` : "."}`,
    );
  }

  /** Sends an approval or a question with its choices: buttons, or numbered where there are none. */
  #ask(
    target: Prompt["target"],
    event: Extract<RunEvent, { kind: "approval" } | { kind: "question" }>,
  ): void {
    const messenger = this.#options.messenger();
    if (!messenger) return;
    const { db } = this.#services;
    const name =
      target.kind === "run"
        ? `Run "${db.getRun(target.id)?.title ?? "run"}"`
        : `Chat "${db.getChat(target.id)?.title ?? "chat"}"`;
    const token = crypto.randomUUID().slice(0, 8);
    const ownWords = messenger.buttons
      ? "Reply to this message to answer in your own words."
      : "Or quote this message to answer in your own words.";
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
            text: `${name} asks${event.set ? ` (question ${event.set.index + 1} of ${event.set.count})` : ""}:\n${event.question}${event.allowText ? `\n\n${ownWords}` : ""}`,
          };
    this.#prompts.set(token, prompt);
    this.#promptFor.set(`${target.kind}:${target.id}:${prompt.itemId}`, token);
    let text = prompt.text;
    let choices: Choices | undefined;
    if (messenger.buttons) {
      // Telegram limits button data to 64 bytes, so buttons carry a short token instead of the ids.
      choices =
        prompt.kind === "approval"
          ? [prompt.options.map((option, index) => ({ text: option, data: `${token}:${index}` }))]
          : prompt.options.map((option, index) => [{ text: excerpt(option, 60), data: `${token}:${index}` }]);
    } else {
      const numbered = prompt.options.map((option, index) => `${index + 1} = ${option}`);
      text +=
        prompt.kind === "approval"
          ? `\n\nReply ${numbered.join(", ")}.`
          : `\n\n${numbered.join("\n")}\n\nReply with the number.`;
    }
    prompt.sent = this.send(text, choices ? { choices } : {}).then((ids) => {
      prompt.messageId = ids.at(-1);
    });
  }

  /**
   * A goal waits for the owner (ADR 0038): in review it gets Approve and Send back, stuck it gets Go on; a
   * reply in own words sends it back (or on) with them.
   */
  #askGoal(item: InboxItem, botId: string): void {
    const messenger = this.#options.messenger();
    if (!messenger) return;
    const review = item.tone === "waiting";
    const token = crypto.randomUUID().slice(0, 8);
    const reply = messenger.buttons ? "Reply to this message" : "Or quote this message";
    const prompt: Prompt = {
      target: { kind: "goal", id: botId },
      kind: "goal",
      itemId: item.id,
      options: review ? ["Approve", "Send back"] : ["Go on"],
      text: [
        item.title,
        item.detail ? excerpt(item.detail, ANSWER_CHARS) : "",
        review ? `${reply} to send it back with what is missing.` : `${reply} to say what it should try.`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    };
    this.#prompts.set(token, prompt);
    this.#promptFor.set(`goal:${botId}:${item.id}`, token);
    let text = prompt.text;
    let choices: Choices | undefined;
    if (messenger.buttons)
      choices = [prompt.options.map((option, index) => ({ text: option, data: `${token}:${index}` }))];
    else text += `\n\nReply ${prompt.options.map((option, index) => `${index + 1} = ${option}`).join(", ")}.`;
    prompt.sent = this.send(text, choices ? { choices } : {}).then((ids) => {
      prompt.messageId = ids.at(-1);
    });
  }

  /** On platforms without buttons, a bare number answers the quoted prompt, else the latest one. */
  async #numberedChoice(text: string, replyTo: string | undefined): Promise<boolean> {
    const messenger = this.#options.messenger();
    if (!messenger || messenger.buttons || !/^\d{1,2}$/.test(text) || this.#prompts.size === 0) return false;
    const prompts = [...this.#prompts.values()];
    const prompt = prompts.find((p) => replyTo !== undefined && p.messageId === replyTo) ?? prompts.at(-1);
    if (!prompt) return false;
    const index = Number(text) - 1;
    if (!(index >= 0 && index < prompt.options.length)) {
      await this.send(`Reply with a number from 1 to ${prompt.options.length}.`);
      return true;
    }
    await this.send(this.#choose(prompt, index));
    return true;
  }

  /** Answers a prompt with option `index`; returns what to tell the owner. */
  #choose(prompt: Prompt, index: number): string {
    const option = prompt.options[index] as string;
    if (prompt.kind === "goal") {
      const approve = prompt.options.length === 2 && index === 0;
      try {
        this.#answerGoal(prompt, approve ? "approve" : "back");
        return approve ? "Approved" : prompt.options.length === 2 ? "Sent back" : "It goes on";
      } catch (error) {
        this.#settle(`goal:${prompt.target.id}:${prompt.itemId}`, errorText(error));
        return excerpt(errorText(error), 180);
      }
    }
    try {
      this.#answerPrompt(prompt, prompt.kind === "approval" ? { allow: index === 0 } : { text: option });
      return prompt.kind === "question" ? `Answered: ${option}` : index === 0 ? "Allowed" : "Denied";
    } catch (error) {
      this.#settle(`${prompt.target.kind}:${prompt.target.id}:${prompt.itemId}`, errorText(error));
      return excerpt(errorText(error), 180);
    }
  }

  /** An approval or question was answered (from anywhere): its message loses its choices and says how. */
  #settle(key: string, outcome: string): void {
    const token = this.#promptFor.get(key);
    if (token === undefined) return;
    this.#promptFor.delete(key);
    const prompt = this.#prompts.get(token);
    this.#prompts.delete(token);
    const messenger = this.#options.messenger();
    if (!prompt || !messenger?.edit) return;
    const edit = messenger.edit.bind(messenger);
    void Promise.resolve(prompt.sent)
      .then(() =>
        prompt.messageId === undefined ? undefined : edit(prompt.messageId, `${prompt.text}\n\n${outcome}`),
      )
      .catch((error: unknown) => {
        console.error(`Updating a ${this.#options.name} message failed:`, messenger.redact(errorText(error)));
      });
  }

  /** The owner's word on a goal; the message loses its buttons and says what was decided. */
  #answerGoal(prompt: Prompt, decision: "approve" | "back", note?: string): void {
    this.#services.bots?.reviewGoal?.(prompt.target.id, decision, note);
    const outcome =
      decision === "approve" ? "Approved." : note ? `Sent back: ${excerpt(note, 200)}` : "Sent back.";
    this.#settle(`goal:${prompt.target.id}:${prompt.itemId}`, outcome);
  }

  #settleAll(kind: "run" | "chat", id: string, outcome: string): void {
    for (const key of [...this.#promptFor.keys()])
      if (key.startsWith(`${kind}:${id}:`)) this.#settle(key, outcome);
  }

  #answerPrompt(prompt: Prompt, answer: { allow: boolean } | { text: string }): void {
    const { target, itemId } = prompt;
    if (target.kind === "goal") {
      this.#answerGoal(prompt, "back", "text" in answer ? answer.text : undefined);
      return;
    }
    const { runs, chats } = this.#services;
    if ("allow" in answer) {
      if (target.kind === "run") runs.answer(target.id, itemId, { allow: answer.allow });
      else chats.answer(target.id, itemId, { allow: answer.allow });
    } else if (target.kind === "run") runs.reply(target.id, itemId, answer.text);
    else chats.reply(target.id, itemId, answer.text);
  }

  /** Whether this gateway reports a chat: a device topic its device's chat only, the main one the rest. */
  #mine(chatId: string): boolean {
    const { device, elsewhere } = this.#options;
    return device ? device.chatId() === chatId : !elsewhere?.(chatId);
  }

  #findBot(handle: string) {
    const wanted = handle.replace(/^@/, "").toLowerCase();
    return this.#services.bots?.list().find((bot) => bot.handle === wanted);
  }

  /** The owner wrote `@handle text`: the bot gets it, and its answer comes back once its turn ends. */
  async #toBot(handle: string, text: string): Promise<void> {
    const { bots, chats } = this.#services;
    const bot = this.#findBot(handle);
    if (!bots || !bot) {
      await this.send(`No bot is called @${handle}. /bots lists them.`);
      return;
    }
    try {
      const before = bots.list().find((b) => b.id === bot.id);
      const busy = before?.state === "thinking" || before?.state === "acting" || before?.state === "waiting";
      const chatId = await bots.phone(bot.id, text);
      this.#botReplies.set(chatId, {
        afterSeq: chats.lastSeq(chatId),
        started: false,
        skip: busy ? 1 : 0,
        handle: bot.handle,
      });
      await this.send(
        busy
          ? `@${bot.handle} is busy; it gets this when its current work is done, and its answer comes here.`
          : `@${bot.handle} is on it.`,
      );
    } catch (error) {
      await this.send(errorText(error));
    }
  }

  #botStatus(chatId: string, status: RunStatus): void {
    const waiting = this.#botReplies.get(chatId);
    if (!waiting) return;
    if (status === "working" || status === "waiting") {
      waiting.started = true;
      return;
    }
    if (status === "starting" || !waiting.started) return;
    if (waiting.skip > 0) {
      waiting.skip--;
      waiting.started = false;
      return;
    }
    this.#botReplies.delete(chatId);
    const answer = this.#services.chats.answersAfter(chatId, waiting.afterSeq).trim();
    void this.send(
      status === "failed"
        ? `@${waiting.handle} could not finish: its turn failed. Open it in Vidar to see why.`
        : `@${waiting.handle}: ${excerpt(answer || "(No answer.)", ANSWER_CHARS)}`,
    );
  }

  #botsText(): string {
    const list = this.#services.bots?.list() ?? [];
    if (list.length === 0) return "No bots yet. Add them on the Bots page in Vidar.";
    return [
      "Your bots (write to one as @handle <text>):",
      ...list.map(
        (bot) =>
          `@${bot.handle} · ${bot.name}: ${bot.enabled ? bot.state : "off"}${bot.cards > 0 ? `, ${bot.cards} card${bot.cards === 1 ? "" : "s"}` : ""}`,
      ),
    ].join("\n");
  }

  #incidentsText(): string {
    const { field } = this.#services;
    if (!field) return "The field is not set up here.";
    const open = field.incidents({ all: false });
    if (open.length === 0) return "No open incidents.";
    return [
      "Open incidents:",
      ...open.map((i) => {
        const where = typeof i.where === "string" && i.where ? ` · ${i.where}` : "";
        const bot = typeof i.bot === "string" ? ` · @${i.bot}` : "";
        return `${String(i.id)} · ${String(i.severity)} · ${String(i.status)}: ${String(i.title)}${where}${bot}`;
      }),
    ].join("\n");
  }

  #maintenanceCommand(argument: string): string {
    const { field } = this.#services;
    if (!field) return "The field is not set up here.";
    try {
      if (!argument) {
        const windows = field.maintenance();
        if (windows.length === 0)
          return "Nothing is in maintenance. Start one with /maintenance <site or box> <hours> [reason].";
        return [
          "In maintenance:",
          ...windows.map(
            (m) =>
              `${String(m.id)} · ${String(m.title)} until ${new Date(String(m.until)).toLocaleString()}${m.reason ? ` (${String(m.reason)})` : ""}`,
          ),
        ].join("\n");
      }
      const end = /^end\s+(.+)$/i.exec(argument);
      if (end) {
        const wanted = (end[1] as string).trim().toLocaleLowerCase();
        const window = field
          .maintenance()
          .find((m) => String(m.id) === wanted || String(m.title).toLocaleLowerCase() === wanted);
        if (!window) return `Nothing called "${end[1]}" is in maintenance. /maintenance lists the windows.`;
        field.endMaintenance(String(window.id));
        return `Maintenance on ${String(window.title)} ended.`;
      }
      const start = /^(.+?)\s+(\d+(?:[.,]\d+)?)\s*h?(?:\s+([\s\S]+))?$/i.exec(argument);
      if (!start)
        return "Write it as /maintenance <site or box> <hours> [reason], e.g. /maintenance North site 2 filter change.";
      const hours = Number((start[2] as string).replace(",", "."));
      const window = field.startMaintenance((start[1] as string).trim(), hours, (start[3] ?? "").trim());
      return `${String(window.title)} is in maintenance until ${new Date(String(window.until)).toLocaleString()}: nothing is raised for it and the bots leave it alone.`;
    } catch (error) {
      return errorText(error);
    }
  }

  #noticesText(): string {
    const { notices } = this.#services;
    if (!notices) return "Customer notices are not set up here.";
    const drafts = notices.drafts();
    if (drafts.length === 0) return "No customer notices are waiting.";
    return [
      "Customer notices waiting for you (/approve <id> or /reject <id> [why]):",
      ...drafts.map(
        (n) =>
          `${n.id} · ${n.channel} to ${n.to}${n.site ? ` (${n.site})` : ""}:\n${excerpt(n.body, ANSWER_CHARS)}`,
      ),
    ].join("\n\n");
  }

  #decideNotice(command: "approve" | "reject", argument: string): string {
    const { notices } = this.#services;
    if (!notices) return "Customer notices are not set up here.";
    const parsed = /^(\S+)(?:\s+([\s\S]+))?$/.exec(argument.trim());
    if (!parsed) return `Write it as /${command} <id>. /notices lists them.`;
    try {
      const notice = notices.decide(
        parsed[1] as string,
        command === "approve" ? "approved" : "rejected",
        parsed[2]?.trim(),
      );
      if (command === "reject") return `The notice to ${notice.to} is rejected; its bot is told.`;
      // Vidar never writes to the customer itself: the owner sends it from their own app.
      return [
        `Approved. Send it to ${notice.to} yourself${notice.link ? ` from this link:\n${notice.link}` : ":"}`,
        "",
        notice.body,
        "",
        "Mark it sent on the Field page afterwards.",
      ].join("\n");
    } catch (error) {
      return errorText(error);
    }
  }

  #feedback(argument: string): string {
    const parsed = /^@?([a-z0-9][a-z0-9-]*)\s+([\s\S]+)$/i.exec(argument);
    if (!parsed)
      return "Write it as /feedback @handle <the rule>, e.g. /feedback @tech call me before restarting a box.";
    const bot = this.#findBot(parsed[1] as string);
    if (!bot || !this.#services.bots) return `No bot is called @${parsed[1]}. /bots lists them.`;
    this.#services.bots.learn(bot.id, (parsed[2] as string).trim());
    return `@${bot.handle} will follow that from now on.`;
  }

  /** Sends text to the gateway's chat (a Vidar chat), and answers with what the agent says. */
  async #converse(text: string): Promise<void> {
    const messenger = this.#options.messenger();
    if (!messenger) return;
    const { chats, db } = this.#services;
    const settings = this.#settings;
    const device = this.#options.device;
    const chatId = this.#freshChat ? undefined : device ? device.chatId() : settings.chatId;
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
        await this.send(errorText(error));
      }
      return;
    }
    if (current && current.status !== "idle") {
      await this.send(
        current.status === "waiting"
          ? "The chat waits for an approval above."
          : `The chat is still working. /stop ${shortId(current.id)} ends its turn.`,
      );
      return;
    }
    const stream: Stream = { reply: new StreamedReply(messenger), done: "", draft: "", working: false };
    stream.reply.set("Thinking…");
    try {
      if (current) {
        this.#streams.set(current.id, stream);
        await chats.send({ chatId: current.id, text });
        return;
      }
      let created: string;
      if (device) {
        created = await device.startChat(text);
      } else {
        const own = settings.chatId ? db.getChat(settings.chatId) : undefined;
        // The gateway's own earlier chat keeps its account; another chat's was picked for that chat only.
        const latest = db.listChats(1)[0];
        const source: { model: string; accountId?: string } | undefined =
          own ?? (latest ? { model: latest.model } : undefined);
        if (!source) {
          await stream.reply.finish(
            "No model to use yet: start one chat in Vidar first, then this chat uses the same model.",
          );
          return;
        }
        created = chats.create({
          model: source.model,
          text,
          ...(source.accountId ? { accountId: source.accountId } : {}),
          // What is written from the gateway is answered there, whatever the default for new chats.
          forward: true,
        });
        settings.chatId = created;
        this.#options.save();
      }
      // The new chat started working inside `create`.
      stream.working = true;
      this.#streams.set(created, stream);
      this.#freshChat = false;
    } catch (error) {
      for (const [id, s] of this.#streams) if (s === stream) this.#streams.delete(id);
      await stream.reply.finish(errorText(error));
    }
  }

  #folder(path: string): string {
    const home = this.#services.homeDir;
    if (pathKey(path) === pathKey(home)) return "~";
    return pathKey(path).startsWith(`${pathKey(home)}${path.includes("\\") ? "\\" : "/"}`)
      ? `~${path.slice(home.length)}`
      : path;
  }

  #statusText(): string {
    const { runs, chats, ledger, scheduler, version, startedAt } = this.#services;
    const live = runs.summaries().filter((r) => isBusy(r.status));
    const waiting = live.filter((r) => r.status === "waiting").length;
    const busyChats = chats.summaries().filter((c) => c.status !== "idle");
    const spend = ledger.spendToday();
    const next = scheduler.upcoming();
    return [
      `Vidar service ${version}, up ${duration(Date.now() - startedAt.getTime())}.`,
      `Runs: ${live.length} working${waiting > 0 ? `, ${waiting} waiting for you` : ""}.`,
      `Chats: ${busyChats.length} working${busyChats.some((c) => c.status === "waiting") ? " (some wait for you)" : ""}.`,
      `Today: ${money(spend.billedUsd)} billed, ≈${money(spend.estimatedUsd)} estimated.`,
      next
        ? `Next schedule: ${next.name} at ${new Date(next.at).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}.`
        : "No schedule is on.",
    ].join("\n");
  }

  #runsText(): string {
    const { runs, chats } = this.#services;
    const live = runs.summaries().filter((r) => isBusy(r.status));
    const busy = chats.summaries().filter((c) => c.status !== "idle");
    if (live.length === 0 && busy.length === 0) return "No run or chat is on a turn.";
    const lines = [
      ...live.map((r) => `${shortId(r.id)} · ${r.status} · ${r.title} · ${this.#folder(r.cwd)}`),
      ...busy.map((c) => `${shortId(c.id)} · chat ${c.status} · ${c.title}`),
    ];
    return `${lines.join("\n")}\n\n/stop <id> stops one's turn.`;
  }

  async #stopCommand(prefix: string): Promise<string> {
    if (prefix.length < 4) return "Give at least 4 characters of the id: /stop <id>. /runs lists them.";
    const { runs, chats } = this.#services;
    const key = prefix.toLowerCase();
    const matches = [
      ...runs
        .summaries()
        .filter((r) => isBusy(r.status) && r.id.startsWith(key))
        .map((r) => ({ kind: "run" as const, id: r.id, title: r.title })),
      ...chats
        .summaries()
        .filter((c) => c.status !== "idle" && c.id.startsWith(key))
        .map((c) => ({ kind: "chat" as const, id: c.id, title: c.title })),
    ];
    const [match] = matches;
    if (!match) return `No run or chat on a turn has an id starting with ${prefix}.`;
    if (matches.length > 1) return `${matches.length} match ${prefix}; give more of the id.`;
    try {
      if (match.kind === "run") await runs.stop(match.id);
      else await chats.stop(match.id);
    } catch (error) {
      return errorText(error);
    }
    return `Stopped the turn of ${match.kind} "${match.title}".`;
  }
}
