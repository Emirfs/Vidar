/**
 * Device agents (ADR 0021), now device bots (ADR 0032): a device's own agent is a bot with the role `device`
 * (`BotManager`), made with the device, whose chat is the device's chat. This class is what the Devices page,
 * the device tools and the agent directory reach it through: `device_agent_set`, a board event, a message
 * from another agent and the goal tools go to the device's bot; the view the Devices page shows is that bot's.
 * Its turns run in YOLO: the board is the agent's to work on (firmware included).
 *
 * It also keeps each device's notebook and protocol cards, which every agent of the owner reaches through
 * the device tools.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ProtocolCardInput } from "@vidar/harness";
import {
  DEVICE_NOTES_CHARS,
  type DeviceAgentState,
  type DeviceAgentView,
  type DeviceEvent,
  type DeviceSummary,
  ProtocolCard,
  type ProtocolCommand,
  type ProtocolField,
} from "@vidar/protocol";
import type { BotManager } from "./bots.ts";
import type { EspDeviceRow, ServiceDatabase } from "./db.ts";
import { BOARD_NAMES, type DeviceHomes } from "./device-homes.ts";
import { RequestError } from "./runs.ts";

export { GOAL_STEP_MS, SLOW_AT_PERCENT } from "./agent-waker.ts";

export interface DeviceAgentDeps {
  db: ServiceDatabase;
  devices: {
    get(deviceId: string): EspDeviceRow | undefined;
    list(): EspDeviceRow[];
  };
  bots: BotManager;
  /** Each device's home folder (ADR 0035): the notebook, cards, memory and the bot's folder live there. */
  homes?: DeviceHomes;
  /** Clears a chat's conversation for its agent (`ChatManager.clear`); the stored messages stay visible. */
  /** Clears the bot's conversation before a wake; its plan stays. */
  clearChat?(chatId: string): void;
  /** The model (and account) a new device bot uses: its device chat's, else the latest chat's, else any. */
  modelFor(deviceId: string): Promise<{ model: string; accountId?: string } | undefined>;
  /** The serial port a device is linked to on this computer (`COM8`), if any. */
  portOf?(deviceId: string): string | undefined;
  changed(): void;
  now?: () => number;
}

/**
 * How a device bot decodes a protocol (ADR 0038): the software that will drive the units is written from its
 * cards, so every finding goes into a card at once and is proven before it counts.
 */
const DECODING_RULES = [
  "Decoding a protocol: open a card for it (protocol_card save), then write every command and field you find into it at once (op command, op field) as a guess, with what it does on the unit. Prove it before you mark it verified: send it and see the unit answer on the bus, take a camera photo of the unit, or ask the owner. The card is confirmed only when every command is verified. The software that will drive these units is written from these cards (Excel and JSON in protocols/), so a wrong verified entry costs more than a guess.",
  "Do not stop at what you know: search the web (web_search, fetch) for the unit's protocol, manuals and other people's captures, and use the other boards: the device tools take any device by name (one board listens while another sends), and agent_send asks their bots.",
];

/** How long after the owner wrote in a device's chat its wakes keep that conversation going. */
export const OWNER_TALK_MS = 20 * 60_000;
/** How far back a wake looks for the owner's words and the last clear. */
const TAIL_MESSAGES = 200;

const isCleared = (payload: unknown) => {
  const change = payload as { kind?: unknown; messages?: unknown } | undefined;
  return change?.kind === "compacted" && Array.isArray(change.messages) && change.messages.length === 0;
};

export class DeviceAgents {
  readonly #cardsRevision = new Map<string, number>();
  readonly #now: () => number;

  constructor(private readonly deps: DeviceAgentDeps) {
    this.#now = deps.now ?? Date.now;
  }

  /**
   * Gives every device its bot. A device from before device bots carries its agent's settings over once
   * (`device_agents`); one with no model to use yet gets its bot later (a new account, `device_agent_set`).
   */
  async start(): Promise<void> {
    for (const device of this.deps.devices.list()) {
      try {
        this.#moveIn(device);
      } catch (error) {
        console.error(`The home folder of device ${device.id} could not be made:`, error);
      }
      try {
        await this.adopt(device.id);
      } catch (error) {
        console.error(`The agent of device ${device.id} could not be made:`, error);
      }
    }
  }

  stop(): void {}

  /**
   * The device's home (ADR 0035), made when it has none. A device from before homes writes its notebook
   * and cards there once, and its bot's old folder is copied in and the bot works there from now on.
   */
  #moveIn(device: EspDeviceRow): string | undefined {
    const homes = this.deps.homes;
    if (!homes) return undefined;
    const home = homes.ensure(device);
    const notes = this.deps.db.getDeviceNotes(device.id);
    if (notes?.text && homes.notes(device.id) === undefined) homes.writeNotes(device.id, notes.text);
    const cards = this.deps.db.listProtocolCards(device.id);
    if (cards.length > 0 && !existsSync(join(home, "protocols", "protocols.xlsx")))
      homes.writeProtocols(device.id, device.label, cards);
    const bot = this.deps.bots.botOfDevice(device.id);
    if (bot && bot.workspace !== home) {
      homes.adopt(device.id, bot.workspace);
      this.deps.bots.set({ botId: bot.id, workspace: home });
    }
    return home;
  }

  /** The device's home, made now when it has none (a device just added); undefined without homes. */
  home(deviceId: string): string | undefined {
    const device = this.deps.devices.get(deviceId);
    return device ? this.#moveIn(device) : undefined;
  }

  /**
   * Right before a device bot's wake goes out (ADR 0035 phase 2): its conversation is cleared and the wake
   * brings its home's memory, journal and events instead, so a wake costs about the same on the hundredth
   * day as on the first. Not while the owner is talking with it: within `OWNER_TALK_MS` of their last
   * message in the chat the conversation goes on. Undefined: the wake goes as it is.
   */
  prepareWake(botId: string, chatId: string): string | undefined {
    const homes = this.deps.homes;
    const bot = this.deps.bots.botOfChat(chatId);
    if (!homes || !this.deps.clearChat || !bot?.deviceId || bot.id !== botId) return undefined;
    if (!this.home(bot.deviceId)) return undefined;
    const tail = this.deps.db.listChatMessagesTail(chatId, TAIL_MESSAGES);
    let talked = false;
    let ownerAt: number | undefined;
    for (let i = tail.length - 1; i >= 0; i--) {
      const message = tail[i];
      if (!message) continue;
      if (message.role === "context" && isCleared(message.payload)) break;
      if (message.role === "user" || message.role === "assistant") talked = true;
      // A wake is stored as its event and then its message; a user message with no wake before it is the owner's.
      const before = tail[i - 1];
      const woken = before?.role === "event" && before.event?.kind === "wake";
      if (message.role === "user" && !woken && ownerAt === undefined) ownerAt = Date.parse(message.at);
    }
    if (ownerAt !== undefined && this.#now() - ownerAt < OWNER_TALK_MS) return undefined;
    if (talked) this.deps.clearChat(chatId);
    const briefing = [this.identity(bot.deviceId), homes.briefing(bot.deviceId)].filter(Boolean);
    return briefing.length > 0 ? briefing.join("\n\n") : undefined;
  }

  /**
   * Who the device is, at the top of each wake that starts from its home: its name, its board, where it
   * sits, what it drives, its USB port and the owner's notes (Field records' identity card). A bot that
   * starts from a cleared conversation knows what it looks after before it reads its memory.
   */
  identity(deviceId: string): string | undefined {
    const device = this.deps.devices.get(deviceId);
    if (!device) return undefined;
    const profile = this.deps.db.listBoxProfiles().find((p) => p.deviceId === deviceId);
    const site = profile?.siteId ? this.deps.db.listSites().find((s) => s.id === profile.siteId) : undefined;
    const kind = device.info?.board;
    const port = this.deps.portOf?.(deviceId);
    const notes = profile?.notes.replace(/\s+/g, " ").trim();
    const lines = [
      `You are ${device.label}${device.aliases.length > 0 ? ` (also called ${device.aliases.join(", ")})` : ""}, device:${device.id}.`,
      kind && `Board: ${BOARD_NAMES[kind] ?? kind} (${kind}).`,
      site && `Site: ${site.name}${site.customer ? `, ${site.customer}` : ""}.`,
      profile?.system && `It drives: ${profile.system}.`,
      profile?.installedAt && `Installed: ${profile.installedAt}.`,
      port && `Its USB serial port on the service computer: ${port}.`,
      notes && `The owner's notes about it: ${notes.length > 600 ? `${notes.slice(0, 600)}…` : notes}`,
    ].filter(Boolean);
    return [
      "--- Who you are ---",
      ...lines,
      "What you check, try and change fits this board and the system it drives.",
    ].join("\n");
  }

  /** The device's bot, made now when it has none; undefined while there is no model to give it. */
  async adopt(deviceId: string): Promise<string | undefined> {
    const existing = this.deps.bots.botOfDevice(deviceId);
    if (existing) return existing.id;
    const device = this.deps.devices.get(deviceId);
    if (!device) return undefined;
    const source = await this.deps.modelFor(deviceId);
    if (!source) return undefined;
    const old = this.deps.db.listDeviceAgents().find((row) => row.deviceId === deviceId);
    const workspace = this.deps.homes?.ensure(device);
    return this.deps.bots.createDeviceBot({
      deviceId,
      label: device.label,
      model: source.model,
      ...(workspace ? { workspace } : {}),
      ...(source.accountId ? { accountId: source.accountId } : {}),
      ...(old
        ? {
            carried: {
              enabled: old.enabled,
              paused: old.paused,
              ...(old.goal ? { goal: old.goal } : {}),
              ...(old.goalState ? { goalState: old.goalState } : {}),
              ...(old.goalSummary ? { goalSummary: old.goalSummary } : {}),
              ...(old.intervalMinutes ? { intervalMinutes: Math.min(old.intervalMinutes, 10_080) } : {}),
            },
          }
        : {}),
    });
  }

  async #botOf(deviceId: string): Promise<string> {
    if (!this.deps.devices.get(deviceId)) throw new RequestError("This device was removed from Vidar.");
    const botId = await this.adopt(deviceId);
    if (!botId)
      throw new RequestError(
        "No model to use yet: add an account in Settings › Accounts, then turn the device's agent on again.",
      );
    return botId;
  }

  // Settings.

  /** `device_agent_set`: on or off, paused, a new goal (null clears), the periodic check (null: none). */
  async set(params: {
    deviceId: string;
    enabled?: boolean;
    paused?: boolean;
    goal?: string | null;
    criteria?: string[];
    test?: boolean;
    intervalMinutes?: number | null;
  }): Promise<void> {
    const botId = await this.#botOf(params.deviceId);
    this.deps.bots.set({
      botId,
      ...(params.criteria === undefined ? {} : { criteria: params.criteria }),
      ...(params.test === undefined ? {} : { test: params.test }),
      ...(params.enabled === undefined ? {} : { enabled: params.enabled }),
      ...(params.paused === undefined ? {} : { paused: params.paused }),
      ...(params.goal === undefined ? {} : { goal: params.goal }),
      ...(params.intervalMinutes === undefined ? {} : { intervalMinutes: params.intervalMinutes }),
    });
  }

  /** The device was removed: its bot goes, and its notebook and cards with it. */
  forget(deviceId: string): void {
    this.deps.bots.deviceRemoved(deviceId);
    this.#cardsRevision.delete(deviceId);
    this.deps.db.removeDeviceAgentData(deviceId);
  }

  // Triggers.

  /** A board event: wakes the device's bot when it is on, unless it only says the board is alive. */
  event(deviceId: string, event: DeviceEvent): void {
    this.deps.bots.deviceEvent(deviceId, event.name, event.data);
  }

  /**
   * A message from another agent: it reaches the device's agent even while that agent is off (asking it is
   * using it); a paused agent gets it once it is unpaused. Resolves with the device's chat; `reached` hears
   * whether it was handed to that chat.
   */
  async message(deviceId: string, text: string, reached?: (reached: boolean) => void): Promise<string> {
    return this.deps.bots.message(await this.#botOf(deviceId), text, reached);
  }

  /** The agent says its goal is done (`device_goal`); false when it had none in progress. */
  finishGoal(
    deviceId: string,
    summary: string,
    proof: readonly { criterion: number; evidence: string }[],
  ): string {
    const bot = this.deps.bots.botOfDevice(deviceId);
    if (!bot) throw new RequestError("This device has no agent.");
    return this.deps.bots.finishGoal(bot.id, summary, proof);
  }

  /**
   * The agent has nothing to do for now (`device_goal` wait): the next goal step waits `minutes`; a board
   * event or a message still wakes it sooner. False when it has no goal in progress.
   */
  waitGoal(deviceId: string, minutes: number, _reason: string): boolean {
    const bot = this.deps.bots.botOfDevice(deviceId);
    return bot ? this.deps.bots.waitGoal(bot.id, minutes) : false;
  }

  // Views.

  view(deviceId: string): DeviceAgentView {
    const bot = this.deps.bots.botOfDevice(deviceId);
    if (!bot) return { enabled: false, paused: false, state: "off", pending: 0 };
    const view = this.deps.bots.view(bot.id);
    return {
      botId: view.id,
      enabled: view.enabled,
      paused: view.paused,
      state: view.state as DeviceAgentState,
      ...(view.goal ? { goal: view.goal } : {}),
      ...(view.goalState ? { goalState: view.goalState } : {}),
      ...(view.goalSummary ? { goalSummary: view.goalSummary } : {}),
      ...(view.goalCriteria ? { goalCriteria: view.goalCriteria } : {}),
      ...(view.goalTest ? { goalTest: view.goalTest } : {}),
      ...(view.goalProof ? { goalProof: view.goalProof } : {}),
      ...(view.goalReport ? { goalReport: view.goalReport } : {}),
      ...(view.goalNote ? { goalNote: view.goalNote } : {}),
      ...(view.intervalMinutes ? { intervalMinutes: view.intervalMinutes } : {}),
      ...(view.slowedUntil ? { slowedUntil: view.slowedUntil } : {}),
      ...(view.waitUntil ? { waitUntil: view.waitUntil } : {}),
      ...(view.lastWakeAt ? { lastWakeAt: view.lastWakeAt } : {}),
      ...(view.lastTrigger ? { lastTrigger: view.lastTrigger } : {}),
      pending: view.pending,
    };
  }

  /** The device summary's agent, notebook, card and home fields. */
  summary(
    deviceId: string,
  ): Pick<DeviceSummary, "agent" | "notesRevision" | "protocolCards" | "cardsRevision" | "home"> {
    const cards = this.deps.db.listProtocolCards(deviceId).length;
    const home = this.deps.homes?.pathOf(deviceId);
    return {
      ...(home ? { home } : {}),
      agent: this.view(deviceId),
      notesRevision: this.deps.db.getDeviceNotes(deviceId)?.revision ?? 0,
      protocolCards: cards,
      cardsRevision: this.#cardsRevision.get(deviceId) ?? cards,
    };
  }

  /** Added to a device chat's system prompt: its home folder with its memory (ADR 0035), notebook and cards. */
  context(deviceId: string): string {
    const notes = this.notes(deviceId);
    const cards = this.deps.db.listProtocolCards(deviceId);
    const home = this.deps.homes?.pathOf(deviceId) ? this.deps.homes.context(deviceId) : "";
    return [
      ...(home ? [home, ""] : []),
      notes.text
        ? `Your notebook (device_notes) has ${notes.text.length} characters, revision ${notes.revision}; read it before you work.`
        : "Your notebook (device_notes) is empty: start it as you learn.",
      cards.length > 0
        ? `Protocol cards so far: ${cards.map((card) => `${card.title} (${card.confidence}, ${card.commands?.filter((c) => c.status === "verified").length ?? 0} of ${card.commands?.length ?? 0} commands verified)`).join("; ")}.`
        : "No protocol cards yet.",
      ...DECODING_RULES,
    ].join("\n");
  }

  // Notebook and cards.

  /** The notebook: `NOTES.md` in the device's home (the bot may edit it as a file too), else the last version kept. */
  notes(deviceId: string): { text: string; revision: number } {
    const notes = this.deps.db.getDeviceNotes(deviceId);
    const file = this.deps.homes?.notes(deviceId);
    return { text: file ?? notes?.text ?? "", revision: notes?.revision ?? 0 };
  }

  writeNotes(deviceId: string, text: string): number {
    if (!this.deps.devices.get(deviceId)) throw new RequestError("This device was removed from Vidar.");
    if (text.length > DEVICE_NOTES_CHARS)
      throw new RequestError(
        `The notebook is longer than ${DEVICE_NOTES_CHARS} characters; keep it shorter.`,
      );
    if (this.deps.homes?.pathOf(deviceId)) this.deps.homes.writeNotes(deviceId, text);
    const current = this.deps.db.getDeviceNotes(deviceId);
    if (current?.text === text) return current.revision;
    const revision = this.deps.db.addDeviceNotes(deviceId, text, new Date(this.#now()).toISOString());
    this.deps.changed();
    return revision;
  }

  readNotes(deviceId: string, revision?: number) {
    const notes = this.deps.db.getDeviceNotes(deviceId, revision);
    if (revision !== undefined && !notes) throw new RequestError("That notebook version is no longer kept.");
    const file = revision === undefined ? this.deps.homes?.notes(deviceId) : undefined;
    return {
      deviceId,
      text: file ?? notes?.text ?? "",
      revision: notes?.revision ?? 0,
      ...(notes ? { updatedAt: notes.at } : {}),
      versions: this.deps.db.listDeviceNoteVersions(deviceId),
    };
  }

  cards(deviceId: string): ProtocolCard[] {
    return this.deps.db.listProtocolCards(deviceId);
  }

  saveCard(deviceId: string, input: ProtocolCardInput): ProtocolCard {
    if (!this.deps.devices.get(deviceId)) throw new RequestError("This device was removed from Vidar.");
    const existing = input.id ? this.cards(deviceId).find((card) => card.id === input.id) : undefined;
    if (input.id && !existing) throw new RequestError(`No protocol card ${input.id} on this device.`);
    // A save that leaves the tables out keeps the ones the card has.
    const commands = input.commands ?? existing?.commands ?? [];
    const fields = input.fields ?? existing?.fields ?? [];
    checkFindings(commands, fields, input.confidence);
    const card: ProtocolCard = {
      ...input,
      id: existing?.id ?? crypto.randomUUID().slice(0, 8),
      deviceId,
      examples: input.examples.slice(0, 50),
      ...(commands.length > 0 ? { commands } : {}),
      ...(fields.length > 0 ? { fields } : {}),
      updatedAt: new Date(this.#now()).toISOString(),
    };
    if (commands.length === 0) delete card.commands;
    if (fields.length === 0) delete card.fields;
    // The list drops a stored card that does not fit the protocol, so one that does not is refused here.
    const checked = ProtocolCard.safeParse(card);
    if (!checked.success)
      throw new RequestError(
        `The card does not fit: ${checked.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      );
    this.deps.db.saveProtocolCard(card);
    // Its report and sheet in the device's home, and the index of them all (ADR 0035).
    const device = this.deps.devices.get(deviceId);
    if (device && this.deps.homes?.pathOf(deviceId))
      this.deps.homes.writeProtocols(deviceId, device.label, this.cards(deviceId));
    this.#cardsRevision.set(deviceId, (this.#cardsRevision.get(deviceId) ?? this.cards(deviceId).length) + 1);
    this.deps.changed();
    return card;
  }

  /**
   * Writes one command or one field into a card at once (ADR 0038): one with the same name (a field: the same
   * name and byte) is replaced, else it is added. A card that was confirmed falls back to partial when a guess
   * joins it.
   */
  saveFinding(
    deviceId: string,
    cardId: string,
    finding: { command: ProtocolCommand } | { field: ProtocolField },
  ): ProtocolCard {
    const card = this.cards(deviceId).find((c) => c.id === cardId);
    if (!card)
      throw new RequestError(`No protocol card ${cardId} on this device; protocol_card list shows them.`);
    const key = (text: string) => text.trim().toLowerCase();
    let commands = card.commands ?? [];
    let fields = card.fields ?? [];
    let guess: boolean;
    if ("command" in finding) {
      const next = finding.command;
      const at = commands.findIndex((c) => key(c.name) === key(next.name));
      commands = at < 0 ? [...commands, next] : commands.map((c, i) => (i === at ? next : c));
      guess = next.status !== "verified";
    } else {
      const next = finding.field;
      const at = fields.findIndex((f) => key(f.name) === key(next.name) && key(f.byte) === key(next.byte));
      fields = at < 0 ? [...fields, next] : fields.map((f, i) => (i === at ? next : f));
      guess = next.status !== "verified";
    }
    const { deviceId: _device, updatedAt: _at, ...input } = card;
    return this.saveCard(deviceId, {
      ...input,
      commands,
      fields,
      confidence: guess && card.confidence === "confirmed" ? "partial" : card.confidence,
    });
  }
}

/**
 * The rules of a card's tables (ADR 0038): a verified finding names its evidence, and a card is confirmed only
 * when it has commands and every one of them is verified.
 */
function checkFindings(
  commands: readonly ProtocolCommand[],
  fields: readonly ProtocolField[],
  confidence: ProtocolCard["confidence"],
): void {
  const unproven = [
    ...commands
      .filter((c) => c.status === "verified" && !c.evidence?.length)
      .map((c) => `command "${c.name}"`),
    ...fields.filter((f) => f.status === "verified" && !f.evidence?.length).map((f) => `field "${f.name}"`),
  ];
  if (unproven.length > 0)
    throw new RequestError(
      `Verified needs evidence (the unit's answer on the bus, a camera photo, the owner's word): ${unproven.join(", ")}. Give its evidence, or keep it a guess.`,
    );
  if (confidence !== "confirmed") return;
  if (commands.length === 0)
    throw new RequestError(
      "A card is confirmed only with its commands, each verified. Add them, or say partial.",
    );
  const guesses = commands.filter((c) => c.status !== "verified").map((c) => c.name);
  if (guesses.length > 0)
    throw new RequestError(
      `A card is confirmed only when every command is verified; still guesses: ${guesses.join(", ")}. Say partial until then.`,
    );
}
