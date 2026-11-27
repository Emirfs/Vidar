/**
 * Device agents (ADR 0021): a device's own chat, woken by the service instead of the user. It wakes on a
 * board event, works on its goal turn after turn until it calls `device_goal`, checks the board every N
 * minutes, and answers other agents. Triggers that arrive while it works are gathered and reach it together
 * once its turn ends, so turns never pile up. Its turns run in YOLO: the board is the agent's to work on
 * (firmware included). When the plan's 5-hour window passes 80 %, goal steps and checks wait for the
 * window's reset; board events and messages still wake it.
 *
 * It also keeps each device's notebook and protocol cards, which every agent of the owner reaches through
 * the device tools.
 */
import type { ProtocolCardInput } from "@cockpit/harness";
import {
  type AccountView,
  DEVICE_NOTES_CHARS,
  type DeviceAgentState,
  type DeviceAgentView,
  type DeviceEvent,
  type DeviceSummary,
  type ProtocolCard,
  type RunEvent,
  type RunStatus,
  type WakeTrigger,
} from "@cockpit/protocol";
import { AgentWaker } from "./agent-waker.ts";
import type { DeviceAgentRow, EspDeviceRow, ServiceDatabase } from "./db.ts";
import { RequestError } from "./runs.ts";

type PlanQuota = NonNullable<AccountView["quota"]>;

export { GOAL_STEP_MS, SLOW_AT_PERCENT } from "./agent-waker.ts";

/** Board events that only say it is alive: they wake nobody. */
const QUIET_EVENTS = new Set(["heartbeat"]);

const TRIGGER_TITLE: Partial<Record<WakeTrigger, string>> = {
  event: "Board event",
  goal: "Goal",
  interval: "Periodic check",
  agent: "Message",
};
const SLOW_TRIGGERS: ReadonlySet<WakeTrigger> = new Set(["goal", "interval"]);
const CHECK_TEXT =
  "Check the board: read its status, compare with your notebook, and act if something needs it. Say nothing new if all is well.";

export interface DeviceAgentDeps {
  db: ServiceDatabase;
  devices: {
    get(deviceId: string): EspDeviceRow | undefined;
    list(): EspDeviceRow[];
    deviceOfChat(chatId: string): EspDeviceRow | undefined;
  };
  chats: {
    send(params: {
      chatId: string;
      text: string;
      controls?: { approvals: "always-ask" | "write" | "yolo" };
    }): Promise<void>;
    record(chatId: string, event: RunEvent): void;
    statusOf(chatId: string): RunStatus | undefined;
  };
  /** The device's chat, created (empty) when it has none yet. */
  chatOf(deviceId: string): Promise<string>;
  /** The plan quota the chat spends: its account's, else its provider's freshest. */
  quotaOf(chatId: string): PlanQuota | undefined;
  changed(): void;
  now?: () => number;
  goalStepMs?: number;
}

export class DeviceAgents {
  readonly #rows = new Map<string, DeviceAgentRow>();
  readonly #cardsRevision = new Map<string, number>();
  readonly #now: () => number;
  /** Wakes, gathering, goal steps and slowing down, keyed by device id. */
  readonly #waker: AgentWaker;

  constructor(private readonly deps: DeviceAgentDeps) {
    this.#now = deps.now ?? Date.now;
    this.#waker = new AgentWaker({
      chats: deps.chats,
      target: (deviceId) => {
        const device = deps.devices.get(deviceId);
        if (!device) return undefined;
        const row = this.#row(deviceId);
        return {
          enabled: row.enabled,
          paused: row.paused,
          ...(row.goalState === "active" && row.goal ? { goal: row.goal } : {}),
          unreachable: device.online === false,
        };
      },
      chatOf: async (deviceId) => deps.devices.get(deviceId)?.chatId ?? (await deps.chatOf(deviceId)),
      quotaOf: deps.quotaOf,
      title: (trigger) => TRIGGER_TITLE[trigger] ?? trigger,
      slow: SLOW_TRIGGERS,
      goalReminder: (goal) =>
        `\n\nYour goal, until it is done: ${goal}\nWhen it is done (or cannot be done), call device_goal with a summary; until then you go on after each turn.`,
      changed: deps.changed,
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.goalStepMs !== undefined ? { goalStepMs: deps.goalStepMs } : {}),
    });
  }

  /** Loads the settings and starts the periodic checks; a goal in progress goes on. */
  start(): void {
    for (const row of this.deps.db.listDeviceAgents()) this.#rows.set(row.deviceId, row);
    for (const row of this.#rows.values()) {
      this.#arm(row);
      if (row.enabled && !row.paused && row.goalState === "active") this.#waker.scheduleGoal(row.deviceId);
    }
  }

  stop(): void {
    this.#waker.stop();
  }

  // Settings.

  #row(deviceId: string): DeviceAgentRow {
    return (
      this.#rows.get(deviceId) ?? {
        deviceId,
        enabled: false,
        paused: false,
        updatedAt: new Date(this.#now()).toISOString(),
      }
    );
  }

  #save(row: DeviceAgentRow): void {
    row.updatedAt = new Date(this.#now()).toISOString();
    this.#rows.set(row.deviceId, row);
    this.deps.db.saveDeviceAgent(row);
    this.deps.changed();
  }

  /** `device_agent_set`: on or off, paused, a new goal (null clears), the periodic check (null: none). */
  set(params: {
    deviceId: string;
    enabled?: boolean;
    paused?: boolean;
    goal?: string | null;
    intervalMinutes?: number | null;
  }): void {
    if (!this.deps.devices.get(params.deviceId))
      throw new RequestError("This device was removed from cockpit.");
    const row = { ...this.#row(params.deviceId) };
    const newGoal = typeof params.goal === "string" && params.goal !== row.goal;
    if (params.enabled !== undefined) row.enabled = params.enabled;
    if (params.paused !== undefined) row.paused = params.paused;
    if (params.goal === null) {
      delete row.goal;
      delete row.goalState;
      delete row.goalSummary;
    } else if (typeof params.goal === "string") {
      row.goal = params.goal;
      row.goalState = "active";
      delete row.goalSummary;
      this.#waker.clearGoal(row.deviceId);
      // Giving a goal is asking the agent to work: it turns on.
      if (params.enabled === undefined) row.enabled = true;
    }
    if (params.intervalMinutes === null) delete row.intervalMinutes;
    else if (params.intervalMinutes !== undefined) row.intervalMinutes = params.intervalMinutes;
    this.#save(row);
    this.#arm(row);
    if (!row.enabled || row.paused) {
      this.#waker.hold(row.deviceId);
      return;
    }
    if (newGoal && row.goal) void this.#waker.wake(row.deviceId, "goal", `New goal: ${row.goal}`);
    // Unpaused or turned on: what waited goes now, and a goal in progress goes on.
    else this.#waker.resume(row.deviceId);
  }

  /** The device was removed: its agent stops and its notebook and cards go. */
  forget(deviceId: string): void {
    this.#waker.forget(deviceId);
    this.#rows.delete(deviceId);
    this.#cardsRevision.delete(deviceId);
    this.deps.db.removeDeviceAgentData(deviceId);
  }

  #arm(row: DeviceAgentRow): void {
    this.#waker.every(row.deviceId, row.intervalMinutes, "interval", CHECK_TEXT);
  }

  // Triggers.

  /** A board event: wakes the device's agent, unless it only says the board is alive. */
  event(deviceId: string, event: DeviceEvent): void {
    if (QUIET_EVENTS.has(event.name)) return;
    const row = this.#rows.get(deviceId);
    if (!row?.enabled) return;
    void this.#waker.wake(deviceId, "event", `${event.name}: ${JSON.stringify(event.data)}`);
  }

  /**
   * A message from another agent: it reaches the device's agent even while that agent is off (asking it is
   * using it); a paused agent gets it once it is unpaused. Resolves with the device's chat.
   */
  async message(deviceId: string, text: string): Promise<string> {
    if (!this.deps.devices.get(deviceId)) throw new RequestError("This device was removed from cockpit.");
    const chatId = await this.deps.chatOf(deviceId);
    await this.#waker.wake(deviceId, "agent", text, true);
    return chatId;
  }

  /** The agent says its goal is done (`device_goal`); false when it had none in progress. */
  finishGoal(deviceId: string, summary: string): boolean {
    const row = this.#rows.get(deviceId);
    if (row?.goalState !== "active") return false;
    this.#waker.clearGoal(deviceId);
    this.#save({ ...row, goalState: "done", goalSummary: summary });
    return true;
  }

  /**
   * The agent has nothing to do for now (`device_goal` wait): the next goal step waits `minutes`; a board
   * event or a message still wakes it sooner. False when it has no goal in progress.
   */
  waitGoal(deviceId: string, minutes: number, _reason: string): boolean {
    const row = this.#rows.get(deviceId);
    if (row?.goalState !== "active") return false;
    this.#waker.waitGoal(deviceId, minutes);
    return true;
  }

  /** The board is offline: goal steps and checks would only fail, so they wait for its `online` event. */
  #offline(deviceId: string): boolean {
    return this.deps.devices.get(deviceId)?.online === false;
  }

  /** The device's chat changed status: its turn ended (deliver what waited, or the goal's next step). */
  chatStatus(chatId: string, status: RunStatus): void {
    const device = this.deps.devices.deviceOfChat(chatId);
    if (device) this.#waker.chatStatus(device.id, status);
  }

  /** What the device's agent does now: a tool call running is "acting". */
  chatEvent(chatId: string, event: RunEvent): void {
    const device = this.deps.devices.deviceOfChat(chatId);
    if (device) this.#waker.chatEvent(device.id, event);
  }

  // Views.

  view(deviceId: string): DeviceAgentView {
    const row = this.#row(deviceId);
    const slowed = this.#waker.slowedUntil(deviceId);
    const activity = this.#waker.activity(deviceId);
    const state: DeviceAgentState = !row.enabled
      ? (activity ?? "off")
      : row.paused
        ? "paused"
        : (activity ?? (this.#offline(deviceId) ? "offline" : slowed !== undefined ? "slowed" : "listening"));
    const last = this.#waker.last(deviceId);
    const waitUntil = this.#waker.waitUntil(deviceId);
    return {
      enabled: row.enabled,
      paused: row.paused,
      state,
      ...(row.goal ? { goal: row.goal } : {}),
      ...(row.goalState ? { goalState: row.goalState } : {}),
      ...(row.goalSummary ? { goalSummary: row.goalSummary } : {}),
      ...(row.intervalMinutes ? { intervalMinutes: row.intervalMinutes } : {}),
      ...(slowed !== undefined ? { slowedUntil: new Date(slowed).toISOString() } : {}),
      ...(waitUntil !== undefined ? { waitUntil: new Date(waitUntil).toISOString() } : {}),
      ...(last
        ? { lastWakeAt: last.at, lastTrigger: last.trigger as NonNullable<DeviceAgentView["lastTrigger"]> }
        : {}),
      pending: this.#waker.pending(deviceId),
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

  /** Added to a device chat's system prompt: what the agent is, and its notebook and cards. */
  context(deviceId: string): string {
    const notes = this.deps.db.getDeviceNotes(deviceId);
    const cards = this.deps.db.listProtocolCards(deviceId);
    return [
      "You are this device's own agent: the service wakes you on board events, on your goal, on periodic checks and when another agent writes to you. Each wake arrives as a message that starts with what woke you.",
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
    if (!this.deps.devices.get(deviceId)) throw new RequestError("This device was removed from cockpit.");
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
    if (!this.deps.devices.get(deviceId)) throw new RequestError("This device was removed from cockpit.");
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
