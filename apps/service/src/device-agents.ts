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
import type { ProtocolCardInput } from "@vidar/harness";
import {
  DEVICE_NOTES_CHARS,
  type DeviceAgentState,
  type DeviceAgentView,
  type DeviceEvent,
  type DeviceSummary,
  type ProtocolCard,
} from "@vidar/protocol";
import type { BotManager } from "./bots.ts";
import type { EspDeviceRow, ServiceDatabase } from "./db.ts";
import { RequestError } from "./runs.ts";

export { GOAL_STEP_MS, SLOW_AT_PERCENT } from "./agent-waker.ts";

export interface DeviceAgentDeps {
  db: ServiceDatabase;
  devices: {
    get(deviceId: string): EspDeviceRow | undefined;
    list(): EspDeviceRow[];
  };
  bots: BotManager;
  /** The model (and account) a new device bot uses: its device chat's, else the latest chat's, else any. */
  modelFor(deviceId: string): Promise<{ model: string; accountId?: string } | undefined>;
  changed(): void;
  now?: () => number;
}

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
        await this.adopt(device.id);
      } catch (error) {
        console.error(`The agent of device ${device.id} could not be made:`, error);
      }
    }
  }

  stop(): void {}

  /** The device's bot, made now when it has none; undefined while there is no model to give it. */
  async adopt(deviceId: string): Promise<string | undefined> {
    const existing = this.deps.bots.botOfDevice(deviceId);
    if (existing) return existing.id;
    const device = this.deps.devices.get(deviceId);
    if (!device) return undefined;
    const source = await this.deps.modelFor(deviceId);
    if (!source) return undefined;
    const old = this.deps.db.listDeviceAgents().find((row) => row.deviceId === deviceId);
    return this.deps.bots.createDeviceBot({
      deviceId,
      label: device.label,
      model: source.model,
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
    intervalMinutes?: number | null;
  }): Promise<void> {
    const botId = await this.#botOf(params.deviceId);
    this.deps.bots.set({
      botId,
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
   * using it); a paused agent gets it once it is unpaused. Resolves with the device's chat.
   */
  async message(deviceId: string, text: string): Promise<string> {
    return this.deps.bots.message(await this.#botOf(deviceId), text);
  }

  /** The agent says its goal is done (`device_goal`); false when it had none in progress. */
  finishGoal(deviceId: string, summary: string): boolean {
    const bot = this.deps.bots.botOfDevice(deviceId);
    return bot ? this.deps.bots.finishGoal(bot.id, summary) : false;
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
      ...(view.intervalMinutes ? { intervalMinutes: view.intervalMinutes } : {}),
      ...(view.slowedUntil ? { slowedUntil: view.slowedUntil } : {}),
      ...(view.waitUntil ? { waitUntil: view.waitUntil } : {}),
      ...(view.lastWakeAt ? { lastWakeAt: view.lastWakeAt } : {}),
      ...(view.lastTrigger ? { lastTrigger: view.lastTrigger } : {}),
      pending: view.pending,
    };
  }

  /** The device summary's agent, notebook and card fields. */
  summary(
    deviceId: string,
  ): Pick<DeviceSummary, "agent" | "notesRevision" | "protocolCards" | "cardsRevision"> {
    const cards = this.deps.db.listProtocolCards(deviceId).length;
    return {
      agent: this.view(deviceId),
      notesRevision: this.deps.db.getDeviceNotes(deviceId)?.revision ?? 0,
      protocolCards: cards,
      cardsRevision: this.#cardsRevision.get(deviceId) ?? cards,
    };
  }

  /** Added to a device chat's system prompt: its notebook and cards. */
  context(deviceId: string): string {
    const notes = this.deps.db.getDeviceNotes(deviceId);
    const cards = this.deps.db.listProtocolCards(deviceId);
    return [
      notes
        ? `Your notebook (device_notes) has ${notes.text.length} characters, revision ${notes.revision}; read it before you work.`
        : "Your notebook (device_notes) is empty: start it as you learn.",
      cards.length > 0
        ? `Protocol cards so far: ${cards.map((card) => `${card.title} (${card.confidence})`).join("; ")}.`
        : "No protocol cards yet.",
    ].join("\n");
  }

  // Notebook and cards.

  notes(deviceId: string): { text: string; revision: number } {
    const notes = this.deps.db.getDeviceNotes(deviceId);
    return { text: notes?.text ?? "", revision: notes?.revision ?? 0 };
  }

  writeNotes(deviceId: string, text: string): number {
    if (!this.deps.devices.get(deviceId)) throw new RequestError("This device was removed from Vidar.");
    if (text.length > DEVICE_NOTES_CHARS)
      throw new RequestError(
        `The notebook is longer than ${DEVICE_NOTES_CHARS} characters; keep it shorter.`,
      );
    const current = this.deps.db.getDeviceNotes(deviceId);
    if (current?.text === text) return current.revision;
    const revision = this.deps.db.addDeviceNotes(deviceId, text, new Date(this.#now()).toISOString());
    this.deps.changed();
    return revision;
  }

  readNotes(deviceId: string, revision?: number) {
    const notes = this.deps.db.getDeviceNotes(deviceId, revision);
    if (revision !== undefined && !notes) throw new RequestError("That notebook version is no longer kept.");
    return {
      deviceId,
      text: notes?.text ?? "",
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
    const card: ProtocolCard = {
      ...input,
      id: existing?.id ?? crypto.randomUUID().slice(0, 8),
      deviceId,
      examples: input.examples.slice(0, 50),
      updatedAt: new Date(this.#now()).toISOString(),
    };
    this.deps.db.saveProtocolCard(card);
    this.#cardsRevision.set(deviceId, (this.#cardsRevision.get(deviceId) ?? this.cards(deviceId).length) + 1);
    this.deps.changed();
    return card;
  }
}
