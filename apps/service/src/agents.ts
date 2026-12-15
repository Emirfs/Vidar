/**
 * The agent directory (ADR 0021, 0022): the owner's agents (chats, runs, device agents, bots) as one list of
 * handles they write to each other through, the threads their messages make, and the Agents canvas built
 * from what they do.
 *
 * A message is a row in `agent_messages` (its thread is the sorted pair of agent ids) and, once it goes, an
 * `agent_message` event in both conversations. It goes through the receiver's own queue as a follow-up (a
 * bot or a device agent is woken instead), so it reaches the model only once the receiver's turn ended, never
 * while it waits on an approval or a question; the row records when it did. With `wait`, the sender gets the
 * answer when the receiver's turn ends, or the receiver's own message back, which is then read and never
 * delivered again.
 *
 * A loop guard (`guard`) holds a thread whose two agents write too fast or too long without the owner: the
 * message is kept as held, the sender is told not to retry, a notice goes into the thread and an inbox item to
 * the owner, and every later message waits too until the owner lets it go on (`resume`) or drops what it held
 * (`drop`).
 */
import type { AgentAccess, AgentListing } from "@vidar/harness";
import {
  AGENT_GRAPH_EDGES,
  type AgentEdge,
  type AgentGraph,
  type AgentNode,
  type BotView,
  type ChatSummary,
  type DeviceSummary,
  isBusy,
  OWNER_HANDLE,
  type RunEvent,
  type RunStatus,
  type RunSummary,
  TALK_MAX_TEXT,
  TALK_PAIR_PER_MINUTE,
  TALK_WITHOUT_OWNER,
  type TalkEngine,
  type TalkHoldReason,
  type TalkSide,
  type TalkThread,
  type TalkView,
  threadKey,
} from "@vidar/protocol";
import {
  type AgentMessageRow,
  type AgentMessageStore,
  formatForReceiver,
  freeHandle,
  guard,
  handleBase,
  type NoticeCode,
  QUIET_NOTE,
  talkMessage,
} from "./agent-talk.ts";
import type { ServiceDatabase } from "./db.ts";
import type { NewInboxItem } from "./inbox.ts";
import { RequestError } from "./runs.ts";

/** Chats and runs that worked within this long are on the canvas even without messages. */
const RECENT_MS = 24 * 60 * 60_000;
/** Chats and runs that worked within this long are listed, with a handle others write to. */
const ACTIVE_MS = 7 * 24 * 60 * 60_000;
/** Threads the Conversations page gets, newest first, and the latest messages of each. */
const THREADS_SHOWN = 50;
const MESSAGES_SHOWN = 60;

export type AgentKind = "chat" | "run" | "device" | "bot";

export interface AgentRef {
  kind: AgentKind;
  id: string;
}

/** Hears once whether a message reached the receiver's model (false: it never will). */
type Reached = (reached: boolean) => void;

export interface AgentDirectoryDeps {
  db: ServiceDatabase;
  chats: {
    summaries(userId?: string): ChatSummary[];
    send(params: {
      chatId: string;
      text: string;
      mode?: "steer" | "follow_up";
      reached?: Reached;
    }): Promise<void>;
    record(chatId: string, event: RunEvent): void;
    /** Undefined for a chat that does not exist. */
    statusOf(chatId: string): RunStatus | undefined;
    lastSeq(chatId: string): number;
    answersAfter(chatId: string, afterSeq: number): string;
  };
  runs: {
    summaries(visibleTo?: string): RunSummary[];
    send(runId: string, text: string, mode?: "steer" | "follow_up", reached?: Reached): void;
    record(runId: string, event: RunEvent): void;
    /** Undefined for a run that does not exist. */
    statusOf(runId: string): RunStatus | undefined;
    lastSeq(runId: string): number;
    answersAfter(runId: string, afterSeq: number): string;
  };
  devices: {
    view(): { list: DeviceSummary[] };
  };
  deviceAgents: {
    message(deviceId: string, text: string, reached?: Reached): Promise<string>;
  };
  /** The device's chat, created when it has none. */
  deviceChat(deviceId: string): Promise<string>;
  bots: {
    list(): BotView[];
    /** Wakes the bot with a message from another agent once its turn ends; resolves with its chat. */
    message(botId: string, text: string, reached?: Reached): Promise<string>;
    /** The bot's chat, created when it has none. */
    chatOf(botId: string): Promise<string>;
  };
  /** Tells the owner a thread was held (an inbox item marked `waitingOn`), and settles it once they decided. */
  inbox: {
    add(item: NewInboxItem, waitingOn: string): void;
    settle(waitingOn: string): void;
  };
  owner: string;
  changed(): void;
  now?: () => number;
}

/** A sender waiting for the answer to one of its messages. */
interface Waiter {
  messageId: number;
  /** Who waits, and on whom (agent ids). */
  from: string;
  to: string;
  /** The receiver's conversation: `chat:<id>` or `run:<id>`. */
  conversation: string;
  /** The conversation's last stored number when the message reached it; unset until it did. */
  afterSeq?: number;
  /** `message`: the receiver wrote back with `agent_send` (stored already); else its turn's answers. */
  resolve(answer: { text: string; message: boolean }): void;
  reject(error: Error): void;
}

type Conversation = { kind: "chat" | "run"; id: string };

const key = (ref: AgentRef) => `${ref.kind}:${ref.id}`;

/** The agent an id names (`chat:<id>`, …). */
function refOf(id: string): AgentRef | undefined {
  const at = id.indexOf(":");
  const kind = id.slice(0, at);
  const value = id.slice(at + 1);
  return at > 0 && value && (kind === "chat" || kind === "run" || kind === "device" || kind === "bot")
    ? { kind, id: value }
    : undefined;
}

export class AgentDirectory {
  readonly #edges: AgentEdge[] = [];
  readonly #waiters = new Set<Waiter>();
  readonly #now: () => number;
  readonly #store: AgentMessageStore;

  constructor(private readonly deps: AgentDirectoryDeps) {
    this.#now = deps.now ?? Date.now;
    this.#store = deps.db.agentMessages;
    // Queues live in memory: what was on its way when the service stopped never arrived.
    this.#store.dropPending("Vidar stopped before it reached the receiver.");
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  // Listing.

  #title(ref: AgentRef): string {
    if (ref.kind === "chat") return this.deps.chats.summaries().find((c) => c.id === ref.id)?.title ?? "Chat";
    if (ref.kind === "run") return this.deps.runs.summaries().find((r) => r.id === ref.id)?.title ?? "Run";
    if (ref.kind === "bot") return this.deps.bots.list().find((b) => b.id === ref.id)?.name ?? "Bot";
    return this.deps.devices.view().list.find((d) => d.id === ref.id)?.label ?? "Device";
  }

  /**
   * Every agent that can be written to by its handle: the devices' agents and the bots, then the chats and
   * runs that worked in the last week. A bot's handle is its own; a chat's or run's comes from its title,
   * with `-2`, `-3` … when taken (the older one keeps the plain one).
   */
  #roster(): AgentListing[] {
    const now = this.#now();
    const bots = this.deps.bots.list();
    const taken = new Set(bots.map((b) => b.handle));
    const out: AgentListing[] = [];
    // A device bot is listed as its device (ADR 0032), not a second time as a bot.
    for (const device of this.deps.devices.view().list) {
      const handle =
        bots.find((b) => b.deviceId === device.id)?.handle ??
        freeHandle(handleBase(device.label, "device"), taken);
      taken.add(handle);
      out.push({
        id: `device:${device.id}`,
        handle,
        kind: "device",
        engine: "bot",
        title: device.label,
        status: device.agent.state,
        sends: true,
        ...(device.agent.goal && device.agent.goalState === "active" ? { detail: device.agent.goal } : {}),
      });
    }
    for (const bot of bots.filter((b) => !b.deviceId))
      out.push({
        id: `bot:${bot.id}`,
        handle: bot.handle,
        kind: "bot",
        engine: "bot",
        title: bot.name,
        status: bot.state,
        sends: true,
        detail:
          bot.goal && bot.goalState === "active" ? bot.goal : (bot.job.split("\n")[0]?.slice(0, 160) ?? ""),
      });
    const own = this.#ownChats();
    const active = (status: RunStatus, updatedAt: string) =>
      isBusy(status) || now - Date.parse(updatedAt) < ACTIVE_MS;
    const talkers = [
      ...this.deps.chats
        .summaries(this.deps.owner)
        .filter((chat) => !own.has(chat.id) && active(chat.status, chat.updatedAt))
        .map((chat) => ({ ...chat, id: `chat:${chat.id}`, kind: "chat" as const, engine: "vidar" as const })),
      ...this.deps.runs
        .summaries(this.deps.owner)
        .filter((run) => active(run.status, run.updatedAt))
        .map((run) => ({ ...run, id: `run:${run.id}`, kind: "run" as const })),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    for (const agent of talkers) {
      const handle = freeHandle(handleBase(agent.title, agent.kind), taken);
      taken.add(handle);
      out.push({
        id: agent.id,
        handle,
        kind: agent.kind,
        engine: agent.engine,
        title: agent.title,
        status: agent.status,
        // Claude Code and omp runs get no tools of Vidar's: they only receive.
        sends: agent.engine === "vidar",
      });
    }
    return out;
  }

  /** Every agent of the owner that can be written to, `self` left out. */
  list(self?: AgentRef): AgentListing[] {
    const roster = this.#roster();
    return self ? roster.filter((agent) => agent.id !== key(self)) : roster;
  }

  /** An agent's handle, engine and whether it can write back, listed or not (a chat quiet for a week). */
  #member(
    ref: AgentRef,
    roster = this.#roster(),
  ): { handle: string; engine: TalkEngine; title: string; sends: boolean } {
    const listed = roster.find((agent) => agent.id === key(ref));
    if (listed) return listed;
    const title = this.#title(ref);
    if (ref.kind === "chat")
      return { handle: handleBase(title, "chat"), engine: "vidar", title, sends: true };
    if (ref.kind === "run") {
      const engine = this.deps.runs.summaries().find((r) => r.id === ref.id)?.engine ?? "vidar";
      return { handle: handleBase(title, "run"), engine, title, sends: engine === "vidar" };
    }
    const bot = this.deps.bots.list().find((b) => (ref.kind === "bot" ? b.id : b.deviceId) === ref.id);
    return { handle: bot?.handle ?? ref.id, engine: "bot", title, sends: true };
  }

  /** Chats that belong to a device agent or a bot: they are listed as that agent, not as chats. */
  #ownChats(): Set<string> {
    return new Set([
      ...this.deps.devices.view().list.flatMap((d) => (d.chatId ? [d.chatId] : [])),
      ...this.deps.bots.list().flatMap((b) => (b.chatId ? [b.chatId] : [])),
    ]);
  }

  /** The agent a handle (with or without `@`) or an id names. */
  #parse(asked: string): AgentRef {
    const name = asked.trim().replace(/^@/, "");
    const ref = refOf(name);
    if (ref) {
      const bots = this.deps.bots.list();
      const exists =
        ref.kind === "chat"
          ? this.deps.chats.statusOf(ref.id) !== undefined
          : ref.kind === "run"
            ? this.deps.runs.statusOf(ref.id) !== undefined
            : ref.kind === "device"
              ? this.deps.devices.view().list.some((d) => d.id === ref.id)
              : bots.some((b) => b.id === ref.id);
      if (!exists) throw new RequestError(`There is no agent ${name}; agent_list shows who there is.`);
      // A device bot is its device's agent: written to as the device, so one pair has one thread.
      const deviceId = ref.kind === "bot" ? bots.find((b) => b.id === ref.id)?.deviceId : undefined;
      return deviceId ? { kind: "device", id: deviceId } : ref;
    }
    const handle = name.toLowerCase();
    if (handle === OWNER_HANDLE)
      throw new RequestError(`"${OWNER_HANDLE}" is the user, not an agent: tell them in your reply.`);
    const listed = this.#roster().find((agent) => agent.handle === handle);
    const found = listed && refOf(listed.id);
    if (found) return found;
    throw new RequestError(`No agent is called "${name}"; agent_list shows who there is.`);
  }

  /** The conversation a reference talks in: a device agent or a bot talks in its own chat. */
  async #conversation(ref: AgentRef): Promise<Conversation> {
    if (ref.kind === "device") return { kind: "chat", id: await this.deps.deviceChat(ref.id) };
    if (ref.kind === "bot") return { kind: "chat", id: await this.deps.bots.chatOf(ref.id) };
    return { kind: ref.kind, id: ref.id };
  }

  #record(conversation: Conversation, event: RunEvent): void {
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

  #edge(edge: Omit<AgentEdge, "id" | "at">): void {
    this.#edges.push({
      ...edge,
      id: crypto.randomUUID().slice(0, 8),
      at: new Date(this.#now()).toISOString(),
    });
    if (this.#edges.length > AGENT_GRAPH_EDGES) this.#edges.splice(0, this.#edges.length - AGENT_GRAPH_EDGES);
    this.deps.changed();
  }

  /**
   * Whether the loop guard holds one more message between the thread's two agents: a held thread holds
   * every new one; else `guard` decides, and the message that trips it starts the hold (`first`).
   */
  #hold(thread: string): { reason: TalkHoldReason; note: string; first: boolean } | undefined {
    const held = this.#store.held(thread)[0];
    if (held)
      return {
        reason: this.#store.heldReason(thread) ?? "quiet",
        note: held.note ?? QUIET_NOTE,
        first: false,
      };
    const verdict = guard(this.#store.agentTimes(thread), this.#now(), this.#store.ownerSince(thread));
    return verdict.ok ? undefined : { reason: verdict.reason, note: verdict.note, first: true };
  }

  /** Vidar's own line in a thread; one from the owner counts as the owner stepping in. */
  #notice(thread: string, from: string, text: string, code: NoticeCode): void {
    this.#store.add({
      at: this.#iso(),
      thread,
      kind: "notice",
      fromHandle: from,
      toHandle: "",
      text,
      state: "delivered",
      note: code,
    });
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
    const fromId = key(from);
    const toId = key(target);
    if (fromId === toId) throw new RequestError("An agent cannot write to itself.");
    const roster = this.#roster();
    const sender = this.#member(from, roster);
    const receiver = this.#member(target, roster);
    const thread = threadKey(fromId, toId);
    const message = {
      thread,
      kind: "message",
      fromHandle: sender.handle,
      fromAgent: fromId,
      fromEngine: sender.engine,
      toHandle: receiver.handle,
      toAgent: toId,
      toEngine: receiver.engine,
      text: text.trim().slice(0, TALK_MAX_TEXT),
    } as const;
    const held = this.#hold(thread);
    if (held) {
      this.#store.add({ ...message, at: this.#iso(), state: "held", note: held.note });
      if (held.first) {
        this.#notice(
          thread,
          "vidar",
          `Vidar held this conversation: ${held.note} It goes on when the owner lets it.`,
          `held:${held.reason}`,
        );
        this.deps.inbox.add(
          {
            kind: "talk",
            tone: "waiting",
            title: `@${sender.handle} and @${receiver.handle} were held`,
            detail: held.note,
            thread,
          },
          `talk:${thread}`,
        );
      }
      this.deps.changed();
      throw new RequestError(
        `Held: ${held.note} The owner has to let this conversation go on. Do not retry.`,
      );
    }
    // An answer to an agent that waits for this one: it is read as that answer, never delivered again.
    const waiter = [...this.#waiters].find(
      (w) => w.from === toId && w.to === fromId && w.afterSeq !== undefined,
    );
    if (waiter) {
      const at = this.#iso();
      this.#store.add({ ...message, at, state: "read", deliveredAt: at });
      await this.#recordBoth(from, target, `${waiter.messageId}:reply`, message.text, false);
      this.#waiters.delete(waiter);
      waiter.resolve({ text: message.text, message: true });
      this.deps.changed();
      return undefined;
    }
    const id = this.#store.add({ ...message, at: this.#iso(), state: "pending" });
    const answer = wait ? this.#wait(id, fromId, toId, await this.#conversation(target), signal) : undefined;
    try {
      await this.#go(id, from, target, message.text, wait);
    } catch (error) {
      // The refusal is the caller's answer; the waiter it rejected has nobody else to tell.
      answer?.catch(() => {});
      throw error;
    }
    if (!answer) return undefined;
    const reply = await answer;
    // An answer from its turn goes back along the same edge, so the canvas shows both ways.
    if (!reply.message) await this.#recordBoth(target, from, `${id}:reply`, reply.text, false);
    return reply.text;
  }

  /** Stores a message that goes in both conversations, draws it, and hands it to the receiver. */
  async #go(id: number, from: AgentRef, target: AgentRef, text: string, wait: boolean): Promise<void> {
    const sender = this.#member(from);
    await this.#recordBoth(from, target, String(id), text, wait);
    await this.#deliver(
      id,
      target,
      formatForReceiver(
        { from: sender.handle, fromEngine: sender.engine, text },
        { answers: this.#member(target).sends, wait },
      ),
    );
  }

  /** An `agent_message` in the sender's conversation (`out`) and the receiver's (`in`), and its arrow. */
  async #recordBoth(
    from: AgentRef,
    to: AgentRef,
    messageId: string,
    text: string,
    wait: boolean,
  ): Promise<void> {
    const event = { kind: "agent_message", messageId, text, ...(wait ? { wait } : {}) } as const;
    this.#record(await this.#conversation(from), {
      ...event,
      direction: "out",
      peer: { kind: to.kind, id: to.id, title: this.#title(to) },
    });
    this.#record(await this.#conversation(to), {
      ...event,
      direction: "in",
      peer: { kind: from.kind, id: from.id, title: this.#title(from) },
    });
    this.#edge({ from: key(from), to: key(to), kind: "message", text });
  }

  /**
   * Hands a message to the receiver's queue as a follow-up (a bot or a device agent is woken): it reaches the
   * model once the receiver's turn ends. Its row follows; a refusal drops it and goes back to the caller.
   */
  async #deliver(id: number, target: AgentRef, body: string): Promise<void> {
    const reached = (ok: boolean) => this.#reached(id, ok);
    try {
      if (target.kind === "device") await this.deps.deviceAgents.message(target.id, body, reached);
      else if (target.kind === "bot") await this.deps.bots.message(target.id, body, reached);
      else if (target.kind === "chat")
        await this.deps.chats.send({ chatId: target.id, text: body, mode: "follow_up", reached });
      else this.deps.runs.send(target.id, body, "follow_up", reached);
    } catch (error) {
      const note = error instanceof Error ? error.message : String(error);
      this.#reached(id, false, note);
      throw new RequestError(note);
    }
  }

  /** A message reached the receiver's model, or never will. */
  #reached(id: number, ok: boolean, note = "It left the receiver's queue before it reached it."): void {
    const waiter = [...this.#waiters].find((w) => w.messageId === id);
    if (ok) {
      this.#store.move(id, ["pending"], "delivered", { deliveredAt: this.#iso() });
      if (waiter) {
        const [kind, ...rest] = waiter.conversation.split(":");
        const conversation = rest.join(":");
        waiter.afterSeq =
          kind === "chat" ? this.deps.chats.lastSeq(conversation) : this.deps.runs.lastSeq(conversation);
      }
    } else {
      this.#store.move(id, ["pending", "delivered"], "dropped", { note });
      if (waiter && this.#waiters.delete(waiter))
        waiter.reject(new Error(`The message did not reach the agent: ${note}`));
    }
    this.deps.changed();
  }

  #wait(
    messageId: number,
    from: string,
    to: string,
    conversation: Conversation,
    signal: AbortSignal,
  ): Promise<{ text: string; message: boolean }> {
    const { promise, resolve, reject } = Promise.withResolvers<{ text: string; message: boolean }>();
    const waiter: Waiter = {
      messageId,
      from,
      to,
      conversation: `${conversation.kind}:${conversation.id}`,
      resolve,
      reject,
    };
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

  /** A conversation's status changed: a waiter whose message reached it gets the answer once its turn ends. */
  status(kind: "chat" | "run", id: string, status: RunStatus): void {
    for (const waiter of this.#waiters) {
      if (waiter.conversation !== `${kind}:${id}` || waiter.afterSeq === undefined || isBusy(status))
        continue;
      this.#waiters.delete(waiter);
      if (status === "failed" || status === "cancelled" || status === "interrupted") {
        waiter.reject(new Error(`The agent's turn ended (${status}) without an answer.`));
        continue;
      }
      const text =
        kind === "chat"
          ? this.deps.chats.answersAfter(id, waiter.afterSeq)
          : this.deps.runs.answersAfter(id, waiter.afterSeq);
      waiter.resolve({ text, message: false });
    }
    this.deps.changed();
  }

  // The owner.

  /**
   * The owner writes as themself to an agent (a handle or an id); with `thread`, a thread between that agent
   * and another, into it, which starts the loop guard's count over. Resolves with the message's id.
   */
  async ownerSend(to: string, text: string, thread?: string): Promise<number> {
    const target = this.#parse(to);
    const toId = key(target);
    const receiver = this.#member(target);
    const sides = thread?.split("|") ?? [];
    const inPair =
      thread !== undefined && sides.length === 2 && sides.includes(toId) && !sides.includes(OWNER_HANDLE);
    const other = inPair ? refOf(sides.find((side) => side !== toId) ?? "") : undefined;
    const about = other ? this.#member(other).handle : undefined;
    const body = text.trim().slice(0, TALK_MAX_TEXT);
    const id = this.#store.add({
      at: this.#iso(),
      thread: inPair ? thread : threadKey(OWNER_HANDLE, toId),
      kind: "message",
      fromHandle: OWNER_HANDLE,
      toHandle: receiver.handle,
      toAgent: toId,
      toEngine: receiver.engine,
      text: body,
      state: "pending",
    });
    this.deps.changed();
    await this.#deliver(
      id,
      target,
      formatForReceiver(
        { from: OWNER_HANDLE, text: body, ...(about ? { about } : {}) },
        { answers: receiver.sends },
      ),
    );
    return id;
  }

  /** The owner lets a held thread go on: its held messages go out in order, and the count starts over. */
  async resume(thread: string): Promise<void> {
    const held = this.#store.held(thread);
    if (held.length === 0) throw new RequestError("Nothing in this conversation waits for you any more.");
    this.#notice(thread, OWNER_HANDLE, "The owner let the conversation go on.", "resumed");
    this.deps.inbox.settle(`talk:${thread}`);
    for (const row of held) {
      const from = refOf(row.fromAgent ?? "");
      const target = refOf(row.toAgent ?? "");
      if (!from || !target || !this.#store.move(row.id, ["held"], "pending", { note: null })) continue;
      // One that cannot go (its receiver is gone) is dropped; the rest still go.
      await this.#go(row.id, from, target, row.text, false).catch(() => {});
    }
    this.deps.changed();
  }

  /** The owner drops what a held thread holds: nothing of it reaches the receiver. */
  drop(thread: string): void {
    const held = this.#store.held(thread);
    if (held.length === 0) throw new RequestError("Nothing in this conversation waits for you any more.");
    for (const row of held) this.#store.move(row.id, ["held"], "dropped", { note: "Dropped by the owner." });
    this.#notice(thread, OWNER_HANDLE, "The owner dropped the held messages.", "dropped");
    this.deps.inbox.settle(`talk:${thread}`);
    this.deps.changed();
  }

  /** The owner's `talk` section: who can talk, and the threads, newest first. */
  talk(): TalkView {
    const roster = this.#roster();
    const open = this.#store.open();
    const side = (id: string, rows: readonly AgentMessageRow[]): TalkSide => {
      if (id === OWNER_HANDLE) return { id, handle: OWNER_HANDLE };
      const listed = roster.find((agent) => agent.id === id);
      if (listed) return { id, handle: listed.handle, engine: listed.engine };
      // An agent no longer listed keeps the handle it last wrote or was written to with.
      const row = rows.findLast((r) => r.fromAgent === id || r.toAgent === id);
      const mine = row?.fromAgent === id;
      const engine = mine ? row?.fromEngine : row?.toEngine;
      return { id, handle: (mine ? row?.fromHandle : row?.toHandle) ?? id, ...(engine ? { engine } : {}) };
    };
    const threads = this.#store.threads(THREADS_SHOWN).map((thread): TalkThread => {
      const rows = this.#store.latest(thread, MESSAGES_SHOWN);
      const [a = "", b = ""] = thread.split("|");
      const counts = open.get(thread);
      return {
        key: thread,
        a: side(a, rows),
        b: side(b, rows),
        lastAt: rows.at(-1)?.at ?? this.#iso(),
        messages: rows.map(talkMessage),
        pending: counts?.pending ?? 0,
        ...(counts?.held
          ? { held: { reason: this.#store.heldReason(thread) ?? "quiet", count: counts.held } }
          : {}),
      };
    });
    return {
      agents: roster.map(({ detail: _detail, ...agent }) => agent),
      threads,
      limits: { pairPerMinute: TALK_PAIR_PER_MINUTE, withoutOwner: TALK_WITHOUT_OWNER },
    };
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
