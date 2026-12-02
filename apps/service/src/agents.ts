/**
 * The agent directory (ADR 0021, 0022): the owner's agents (chats, runs, device agents, bots) as one list they can
 * write to each other through, and the Agents canvas built from what they do. A message is stored in both
 * conversations as an `agent_message` event and delivered as a follow-up (a device agent is woken); with
 * `wait`, the sender gets the answer once the receiver's turn ends. A chain of messages carries a hop
 * count and stops after `AGENT_HOPS`, so two agents cannot answer each other forever.
 */
import type { AgentAccess, AgentListing } from "@vidar/harness";
import {
  AGENT_GRAPH_EDGES,
  AGENT_HOPS,
  type AgentEdge,
  type AgentGraph,
  type AgentNode,
  type BotView,
  type ChatSummary,
  type DeviceSummary,
  type RunEvent,
  type RunStatus,
  type RunSummary,
} from "@vidar/protocol";
import type { ServiceDatabase } from "./db.ts";
import { RequestError } from "./runs.ts";

/** How long a hop count is remembered: a conversation that got no agent message for this long starts at 0. */
const HOP_MEMORY_MS = 30 * 60_000;
/** Chats and runs that worked within this long are on the canvas even without messages. */
const RECENT_MS = 24 * 60 * 60_000;

export type AgentKind = "chat" | "run" | "device" | "bot";

export interface AgentRef {
  kind: AgentKind;
  id: string;
}

export interface AgentDirectoryDeps {
  db: ServiceDatabase;
  chats: {
    summaries(userId?: string): ChatSummary[];
    send(params: { chatId: string; text: string; mode?: "steer" | "follow_up" }): Promise<void>;
    record(chatId: string, event: RunEvent): void;
    statusOf(chatId: string): RunStatus | undefined;
    lastSeq(chatId: string): number;
    answersAfter(chatId: string, afterSeq: number): string;
  };
  runs: {
    summaries(visibleTo?: string): RunSummary[];
    send(runId: string, text: string, mode?: "steer" | "follow_up"): void;
    record(runId: string, event: RunEvent): void;
    statusOf(runId: string): RunStatus | undefined;
    lastSeq(runId: string): number;
    answersAfter(runId: string, afterSeq: number): string;
  };
  devices: {
    view(): { list: DeviceSummary[] };
  };
  deviceAgents: {
    message(deviceId: string, text: string): Promise<string>;
  };
  /** The device's chat, created when it has none. */
  deviceChat(deviceId: string): Promise<string>;
  bots: {
    list(): BotView[];
    /** Wakes the bot with a message from another agent; resolves with its chat. */
    message(botId: string, text: string): Promise<string>;
    /** The bot's chat, created when it has none. */
    chatOf(botId: string): Promise<string>;
  };
  owner: string;
  changed(): void;
  now?: () => number;
}

interface Waiter {
  conversation: string;
  afterSeq: number;
  started: boolean;
  resolve(answer: string): void;
  reject(error: Error): void;
}

const key = (ref: AgentRef) => `${ref.kind}:${ref.id}`;
const isEnded = (status: RunStatus) => !["working", "starting", "waiting"].includes(status);

export class AgentDirectory {
  readonly #hops = new Map<string, { hop: number; at: number }>();
  readonly #edges: AgentEdge[] = [];
  readonly #waiters = new Set<Waiter>();
  readonly #now: () => number;

  constructor(private readonly deps: AgentDirectoryDeps) {
    this.#now = deps.now ?? Date.now;
  }

  // Listing.

  #title(ref: AgentRef): string {
    if (ref.kind === "chat") return this.deps.chats.summaries().find((c) => c.id === ref.id)?.title ?? "Chat";
    if (ref.kind === "run") return this.deps.runs.summaries().find((r) => r.id === ref.id)?.title ?? "Run";
    if (ref.kind === "bot") return this.deps.bots.list().find((b) => b.id === ref.id)?.name ?? "Bot";
    return this.deps.devices.view().list.find((d) => d.id === ref.id)?.label ?? "Device";
  }

  /** Every agent of the owner, `self` left out. */
  list(self?: AgentRef): AgentListing[] {
    const out: AgentListing[] = [];
    for (const device of this.deps.devices.view().list)
      out.push({
        id: `device:${device.id}`,
        kind: "device",
        title: device.label,
        status: device.agent.state,
        ...(device.agent.goal && device.agent.goalState === "active" ? { detail: device.agent.goal } : {}),
      });
    // A device bot is listed as its device (ADR 0032), not a second time as a bot.
    for (const bot of this.deps.bots.list().filter((b) => !b.deviceId))
      out.push({
        id: `bot:${bot.id}`,
        kind: "bot",
        title: `${bot.name} (@${bot.handle})`,
        status: bot.state,
        detail:
          bot.goal && bot.goalState === "active" ? bot.goal : (bot.job.split("\n")[0]?.slice(0, 160) ?? ""),
      });
    const ownChats = this.#ownChats();
    for (const chat of this.deps.chats.summaries(this.deps.owner))
      if (!ownChats.has(chat.id))
        out.push({ id: `chat:${chat.id}`, kind: "chat", title: chat.title, status: chat.status });
    for (const run of this.deps.runs.summaries(this.deps.owner))
      out.push({ id: `run:${run.id}`, kind: "run", title: run.title, status: run.status });
    return self ? out.filter((agent) => agent.id !== key(self)) : out;
  }

  /** Chats that belong to a device agent or a bot: they are listed as that agent, not as chats. */
  #ownChats(): Set<string> {
    return new Set([
      ...this.deps.devices.view().list.flatMap((d) => (d.chatId ? [d.chatId] : [])),
      ...this.deps.bots.list().flatMap((b) => (b.chatId ? [b.chatId] : [])),
    ]);
  }

  #parse(id: string): AgentRef {
    if (id.startsWith("@")) {
      const handle = id.slice(1).toLowerCase();
      const bot = this.deps.bots.list().find((b) => b.handle === handle);
      if (!bot) throw new RequestError(`No bot is called @${handle}; agent_list shows who there is.`);
      // A device bot is its device's agent: written to as the device, so the canvas draws one card.
      return bot.deviceId ? { kind: "device", id: bot.deviceId } : { kind: "bot", id: bot.id };
    }
    const [kind, ...rest] = id.split(":");
    const value = rest.join(":");
    if ((kind === "chat" || kind === "run" || kind === "device" || kind === "bot") && value)
      return { kind, id: value };
    throw new RequestError(`"${id}" is not an agent id (chat:…, run:…, device:…, bot:… or @handle).`);
  }

  /** The conversation a reference talks in: a device agent or a bot talks in its own chat. */
  async #conversation(ref: AgentRef): Promise<{ kind: "chat" | "run"; id: string }> {
    if (ref.kind === "device") return { kind: "chat", id: await this.deps.deviceChat(ref.id) };
    if (ref.kind === "bot") return { kind: "chat", id: await this.deps.bots.chatOf(ref.id) };
    return { kind: ref.kind, id: ref.id };
  }

  #record(conversation: { kind: "chat" | "run"; id: string }, event: RunEvent): void {
    if (conversation.kind === "chat") this.deps.chats.record(conversation.id, event);
    else this.deps.runs.record(conversation.id, event);
  }

  /** Who a chat is on the canvas: a device's chat is that device's agent, a bot's chat the bot. */
  #nodeOfConversation(kind: "chat" | "run", id: string): string {
    if (kind === "chat") {
      const device = this.deps.devices.view().list.find((d) => d.chatId === id);
      if (device) return `device:${device.id}`;
      const bot = this.deps.bots.list().find((b) => b.chatId === id);
      if (bot) return `bot:${bot.id}`;
    }
    return `${kind}:${id}`;
  }

  // Sending.

  #hopOf(node: string): number {
    const known = this.#hops.get(node);
    return known && this.#now() - known.at < HOP_MEMORY_MS ? known.hop : 0;
  }

  #edge(edge: Omit<AgentEdge, "id" | "at">): void {
    this.#edges.push({
      ...edge,
      id: crypto.randomUUID().slice(0, 8),
      at: new Date(this.#now()).toISOString(),
    });
    if (this.#edges.length > AGENT_GRAPH_EDGES) this.#edges.splice(0, this.#edges.length - AGENT_GRAPH_EDGES);
    this.deps.changed();
  }

  /** Delivers a message from `from` to `to`; with `wait`, resolves with the answer. */
  async send(
    from: AgentRef,
    to: string,
    text: string,
    wait: boolean,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const target = this.#parse(to);
    const fromNode = key(from);
    const toNode = key(target);
    if (fromNode === toNode) throw new RequestError("An agent cannot write to itself.");
    const hop = this.#hopOf(fromNode) + 1;
    if (hop > AGENT_HOPS)
      throw new RequestError(
        `This chain of agent messages reached ${AGENT_HOPS}; it stops here so agents do not answer each other forever. Finish with what you have, or ask the user.`,
      );
    const fromTitle = this.#title(from);
    const toTitle = this.#title(target);
    const messageId = crypto.randomUUID();
    const fromConversation = await this.#conversation(from);
    const toConversation = await this.#conversation(target);
    this.#record(fromConversation, {
      kind: "agent_message",
      messageId,
      direction: "out",
      peer: { kind: target.kind, id: target.id, title: toTitle },
      text,
      hop,
      ...(wait ? { wait } : {}),
    });
    this.#record(toConversation, {
      kind: "agent_message",
      messageId,
      direction: "in",
      peer: { kind: from.kind, id: from.id, title: fromTitle },
      text,
      hop,
      ...(wait ? { wait } : {}),
    });
    this.#hops.set(toNode, { hop, at: this.#now() });
    this.#edge({ from: fromNode, to: toNode, kind: "message", text });

    const body =
      `[Message from ${fromTitle} (${fromNode})]\n\n${text}` +
      (wait ? "\n\nThe sender waits for your answer: give it in your reply." : "");
    const afterSeq =
      toConversation.kind === "chat"
        ? this.deps.chats.lastSeq(toConversation.id)
        : this.deps.runs.lastSeq(toConversation.id);
    const answer = wait
      ? this.#wait(`${toConversation.kind}:${toConversation.id}`, afterSeq, signal)
      : undefined;
    try {
      if (target.kind === "device") await this.deps.deviceAgents.message(target.id, body);
      else if (target.kind === "bot") await this.deps.bots.message(target.id, body);
      else if (target.kind === "chat")
        await this.deps.chats.send({ chatId: target.id, text: body, mode: "follow_up" });
      else this.deps.runs.send(target.id, body, "follow_up");
    } catch (error) {
      for (const waiter of this.#waiters)
        if (waiter.conversation === `${toConversation.kind}:${toConversation.id}`)
          this.#waiters.delete(waiter);
      throw error;
    }
    if (!answer) return undefined;
    const reply = await answer;
    // The answer goes back along the same edge, so the canvas shows both ways.
    this.#record(toConversation, {
      kind: "agent_message",
      messageId: `${messageId}:reply`,
      direction: "out",
      peer: { kind: from.kind, id: from.id, title: fromTitle },
      text: reply,
      hop,
    });
    this.#record(fromConversation, {
      kind: "agent_message",
      messageId: `${messageId}:reply`,
      direction: "in",
      peer: { kind: target.kind, id: target.id, title: toTitle },
      text: reply,
      hop,
    });
    this.#edge({ from: toNode, to: fromNode, kind: "message", text: reply });
    return reply;
  }

  #wait(conversation: string, afterSeq: number, signal: AbortSignal): Promise<string> {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const waiter: Waiter = { conversation, afterSeq, started: false, resolve, reject };
    this.#waiters.add(waiter);
    signal.addEventListener(
      "abort",
      () => {
        if (this.#waiters.delete(waiter))
          reject(new Error("The turn was stopped while waiting for the answer."));
      },
      { once: true },
    );
    return promise;
  }

  /** A conversation's status changed: a waiter whose receiver ended its turn gets the answer. */
  status(kind: "chat" | "run", id: string, status: RunStatus): void {
    for (const waiter of this.#waiters) {
      if (waiter.conversation !== `${kind}:${id}`) continue;
      if (!isEnded(status)) {
        waiter.started = true;
        continue;
      }
      if (!waiter.started) continue;
      this.#waiters.delete(waiter);
      if (status === "failed" || status === "cancelled" || status === "interrupted") {
        waiter.reject(new Error(`The agent's turn ended (${status}) without an answer.`));
        continue;
      }
      const answer =
        kind === "chat"
          ? this.deps.chats.answersAfter(id, waiter.afterSeq)
          : this.deps.runs.answersAfter(id, waiter.afterSeq);
      waiter.resolve(answer);
    }
    this.deps.changed();
  }

  /** A conversation's event: device tool calls become edges to the device. */
  event(kind: "chat" | "run", id: string, event: RunEvent): void {
    if (event.kind !== "tool_call" || !event.name.startsWith("device_") || event.name === "device_list")
      return;
    const asked = (event.input as { device?: unknown } | undefined)?.device;
    const devices = this.deps.devices.view().list;
    const name = typeof asked === "string" ? asked.toLocaleLowerCase() : undefined;
    const device =
      name === undefined
        ? devices.length === 1
          ? devices[0]
          : undefined
        : devices.find((d) => [d.id, d.label, ...d.aliases].some((n) => n.toLocaleLowerCase() === name));
    if (!device) return;
    const from = this.#nodeOfConversation(kind, id);
    if (from === `device:${device.id}`) return;
    const input = event.input as Record<string, unknown> | undefined;
    const what = [event.name, input?.op, input?.cmd, input?.action]
      .filter((v) => typeof v === "string")
      .join(" ");
    this.#edge({ from, to: `device:${device.id}`, kind: "device", text: what });
  }

  async read(target: string, last: number): Promise<string> {
    const ref = this.#parse(target);
    const conversation = await this.#conversation(ref);
    const lines =
      conversation.kind === "chat"
        ? this.deps.db
            .listChatMessages(conversation.id)
            .filter((m) => m.role === "user" || m.role === "assistant" || m.role === "note")
            .map((m) => `${m.role}: ${m.text}`)
        : this.deps.db
            .listEvents(conversation.id)
            .flatMap(({ event }) => (event.kind === "message" ? [`${event.role}: ${event.text}`] : []));
    return lines.slice(-last).join("\n\n") || "Nothing said there yet.";
  }

  /** What one session gets: every other agent, reached in its name. */
  accessFor(self: AgentRef): AgentAccess {
    return {
      list: () => this.list(self),
      send: (to, text, wait, signal) => this.send(self, to, text, wait, signal),
      read: (to, last) => this.read(to, last),
    };
  }

  // The canvas.

  graph(): AgentGraph {
    const now = this.#now();
    const devices = this.deps.devices.view().list;
    const bots = this.deps.bots.list();
    const ownChats = new Map([
      ...bots.flatMap((b) => (b.chatId && !b.deviceId ? [[b.chatId, `bot:${b.id}`] as const] : [])),
      ...devices.flatMap((d) => (d.chatId ? [[d.chatId, `device:${d.id}`] as const] : [])),
    ]);
    const linked = new Set(this.#edges.flatMap((edge) => [edge.from, edge.to]));
    const nodes: AgentNode[] = [];
    const recent = (at: string) => now - Date.parse(at) < RECENT_MS;

    for (const device of devices)
      nodes.push({
        id: `device:${device.id}`,
        kind: "device",
        title: device.label,
        status: device.agent.state,
        ...(device.chatId ? { open: { kind: "chat" as const, id: device.chatId } } : {}),
        ...(device.agent.goal && device.agent.goalState === "active" ? { detail: device.agent.goal } : {}),
        ...(device.agent.lastWakeAt ? { updatedAt: device.agent.lastWakeAt } : {}),
      });
    // Device bots are their devices' cards (ADR 0032).
    for (const bot of bots.filter((b) => !b.deviceId))
      nodes.push({
        id: `bot:${bot.id}`,
        kind: "bot",
        title: bot.name,
        status: bot.state,
        ...(bot.leadId ? { parent: `bot:${bot.leadId}` } : {}),
        ...(bot.chatId ? { open: { kind: "chat" as const, id: bot.chatId } } : {}),
        ...(bot.goal && bot.goalState === "active" ? { detail: bot.goal } : {}),
        ...(bot.lastWakeAt ? { updatedAt: bot.lastWakeAt } : {}),
      });
    const helpersOf = (parent: string, helpers: ChatSummary["helpers"]) => {
      for (const helper of helpers) {
        const id = `helper:${parent}:${helper.name}`;
        nodes.push({ id, kind: "helper", title: helper.name, status: helper.status, parent });
      }
    };
    for (const chat of this.deps.chats.summaries(this.deps.owner)) {
      const owner = ownChats.get(chat.id);
      if (owner) {
        helpersOf(owner, chat.helpers);
        continue;
      }
      const id = `chat:${chat.id}`;
      const busy = chat.status !== "idle";
      if (!busy && !linked.has(id) && !(chat.helpers.length > 0 && recent(chat.updatedAt))) continue;
      nodes.push({
        id,
        kind: "chat",
        title: chat.title,
        status: chat.status,
        open: { kind: "chat", id: chat.id },
        updatedAt: chat.updatedAt,
      });
      helpersOf(id, chat.helpers);
    }
    for (const run of this.deps.runs.summaries(this.deps.owner)) {
      const id = `run:${run.id}`;
      const busy = ["working", "starting", "waiting"].includes(run.status);
      if (!busy && !linked.has(id) && !(run.helpers.length > 0 && recent(run.updatedAt))) continue;
      nodes.push({
        id,
        kind: "run",
        title: run.title,
        status: run.status,
        open: { kind: "run", id: run.id },
        updatedAt: run.updatedAt,
      });
      helpersOf(id, run.helpers);
    }
    const known = new Set(nodes.map((node) => node.id));
    const edges = this.#edges.filter((edge) => known.has(edge.from) && known.has(edge.to));
    for (const node of nodes)
      if (node.kind === "bot" && node.parent && known.has(node.parent))
        edges.push({
          id: `t:${node.id}`,
          from: node.parent,
          to: node.id,
          kind: "team",
          at: new Date(now).toISOString(),
        });
    for (const node of nodes)
      if (node.kind === "helper" && node.parent)
        edges.push({
          id: `h:${node.id}`,
          from: node.parent,
          to: node.id,
          kind: "helper",
          at: new Date(now).toISOString(),
        });
    return { nodes, edges };
  }
}
