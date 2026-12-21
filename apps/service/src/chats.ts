import {
  type AgentHandle,
  type ChatHistoryItem,
  type ChatStart,
  type CompactOutcome,
  type ConversationChange,
  type GateSettings,
  keptCheckpoints,
  type PlanReminderSettings,
  startChat,
  TOPIC_CHARS,
  type TurnControls,
} from "@vidar/harness";
import type { Llm } from "@vidar/llm";
import {
  type ApprovalDecision,
  type Attachment,
  type AttachmentRef,
  attachmentRefs,
  type ChatControls,
  type ChatImported,
  type ChatMessage,
  type ChatStatus,
  type ChatSummary,
  type ContextBreakdown,
  classifyFailure,
  OWNER_USER_ID,
  type PendingApproval,
  type PendingQuestion,
  type QueuedMessage,
  type QueueMode,
  type RunEvent,
  type RunStatus,
  type TodoItem,
} from "@vidar/protocol";
import { databaseArchive } from "./archive.ts";
import type { ChatMessageRow, ChatRow, ServiceDatabase } from "./db.ts";
import { HelperTracker } from "./helpers.ts";
import { logFailure } from "./log.ts";
import { chatTurnControls } from "./profiles.ts";
import { pathKey, resolveFolder } from "./projects.ts";
import { RequestError } from "./runs.ts";
import { TurnTracker } from "./turn-tracker.ts";

/** How many chats the workspace state lists, newest message first. */
const LISTED_CHATS = 200;
/** How many of a chat's last stored messages are searched for its last answer after a start. */
const ANSWER_LOOKBACK = 40;
const MODEL_REF = /^[^/\s]+\/\S+$/;

export interface ChatListener {
  message(chatId: string, message: ChatMessage): void;
  delta(chatId: string, text: string): void;
  deleted(chatId: string): void;
  /** The chat's agent changed status (working, waiting, idle…), e.g. to tell when a turn ended. */
  status(chatId: string, status: RunStatus): void;
  /** The agent's thinking in its current model call, live; not stored. */
  thinking?(chatId: string, text: string): void;
  /** The chat list (titles, statuses, approvals, totals) changed. */
  changed(): void;
}

/**
 * What a chat's agent gets beyond the folder and model: the owner's devices, other computers and Jira, a
 * device chat's context, the user's memory.
 */
export type ChatExtras = Pick<
  ChatStart,
  | "devices"
  | "peers"
  | "jira"
  | "mail"
  | "github"
  | "context"
  | "memory"
  | "agents"
  | "bot"
  | "tester"
  | "field"
  | "cad"
  | "ui"
  | "mcp"
  | "vidar"
  | "toolGroups"
> & {
  /** A chat that is a bot's or a device's own stays that one chat: its agent cannot hand over (ADR 0028). */
  noHandover?: boolean;
};

/**
 * Handover links between chats (ADR 0028): the chat each went on in, and the chat each came from; and the
 * chat and message each fork came from.
 */
interface ChatLinks {
  continuedIn: Map<string, string>;
  continuedFrom: Map<string, string>;
  forkedFrom: Map<string, { chatId: string; seq: number }>;
}

/**
 * A chat whose agent is alive in this service: from its first message after the service started until
 * it is deleted, moves to another folder, or the service stops. Its row is the one source of truth then.
 */
interface ChatSession {
  row: ChatRow;
  handle: AgentHandle;
  status: RunStatus;
  /** Last stored message number. */
  seq: number;
  /** The answer being written right now. */
  draft: string;
  /** `provider/modelId` of the model that answers, from the agent's `model` events. */
  model?: string;
  /** The user's latest message, to store it as the model got it when the agent put notes in front. */
  lastUser?: { seq: number; text: string };
  pending: Map<string, PendingApproval>;
  questions: Map<string, PendingQuestion>;
  /** Checkpoints of this session not undone yet: only the live agent holds their files. */
  undoable: Set<string>;
  /** Helper agents the chat's agent started with its `task` tool. */
  helpers: HelperTracker;
  /** Messages sent while a turn worked; the agent holds them and reports when each reaches the model. */
  queue: QueuedChatMessage[];
}

/** A queued message and what it carries to the model; `attachments` (the refs) is what the queue shows. */
interface QueuedChatMessage extends QueuedMessage {
  files?: readonly Attachment[];
}

/** Events that change what the chat list shows (pending approvals and questions, undoable checkpoints). */
const SUMMARY_EVENTS: Partial<Record<RunEvent["kind"], true>> = {
  approval: true,
  approval_resolved: true,
  question: true,
  question_answered: true,
  checkpoint: true,
  checkpoint_undone: true,
};

function checkModel(model: string): void {
  if (!MODEL_REF.test(model))
    throw new RequestError(`"${model}" is not a model reference; pick one as provider/model.`);
}

function chatStatus(status: RunStatus | undefined): ChatStatus {
  if (status === "waiting") return "waiting";
  return status === "working" || status === "starting" ? "working" : "idle";
}

/**
 * Owns every chat: stores its messages and its agent's events, runs its agent (Vidar's loop, through
 * `startChat`) in the chat's folder, and streams the answer to clients while it is written.
 */
export class ChatManager {
  readonly #sessions = new Map<string, ChatSession>();
  /** Prompt tokens of each chat's latest agent call since the service started: how full its context is. */
  readonly #contextTokens = new Map<string, number>();
  /** The account that answered each chat's latest model call (`ChatSummary.answeredBy`). */
  readonly #answeredBy = new Map<string, string>();
  /** Where a chat was imported from (ADR 0025); set by the service once its imports exist. */
  importedOf: (chatId: string) => ChatImported | undefined = () => undefined;
  readonly #contextBreakdown = new Map<string, ContextBreakdown>();
  /** Queued messages whose sender wants to know whether they reached the model, by queue id. */
  readonly #tracked = new Map<string, (reached: boolean) => void>();
  /** Each chat's turn in progress and last answer, for Home (`ChatSummary.turn`, `lastAnswer`). */
  readonly #turns = new TurnTracker();

  constructor(
    private readonly db: ServiceDatabase,
    private readonly llm: Llm,
    private readonly listener: ChatListener,
    /** Where a chat works when no folder is chosen. */
    private readonly homeDir: string,
    /** Whether a new chat is sent to the gateways when its creator does not say. */
    private readonly forwardByDefault: () => boolean,
    /** Device tools and context for a chat's agent, decided when it starts (ADR 0017). */
    private readonly extras: (row: ChatRow) => ChatExtras = () => ({}),
    /** The owner's plan reminder settings, read by every chat's agent at each turn; the defaults when not given. */
    private readonly planReminders?: () => PlanReminderSettings,
    /** The owner's gate settings (ADR 0041), read by every chat's agent at each check; all on when not given. */
    private readonly gates?: () => GateSettings,
  ) {}

  /**
   * Starts a chat for `ownerUserId` (the owner when omitted); returns its id. `context` goes into its
   * agent's system prompt, and `linked` hears the id before the agent starts, so whoever owns the chat (a
   * device) is known when its first events arrive. Without `text` the chat is only created (it needs a
   * `title`); its agent starts with the first message sent to it. A client's `controls` come through
   * `controlsFor` first, so an unknown profile refuses the chat before it exists.
   */
  create(params: {
    model: string;
    accountId?: string;
    cwd?: string;
    controls?: TurnControls;
    text?: string;
    ownerUserId?: string;
    forward?: boolean;
    title?: string;
    context?: string;
    linked?: (chatId: string) => void;
    attachments?: readonly Attachment[];
  }): string {
    const model = params.model.trim();
    checkModel(model);
    const cwd = resolveFolder(params.cwd ?? this.homeDir);
    const now = new Date().toISOString();
    const row: ChatRow = {
      id: crypto.randomUUID(),
      title:
        params.title ??
        (params.text?.trim().split("\n")[0]?.slice(0, 120) || params.attachments?.[0]?.name || "New chat"),
      ownerUserId: params.ownerUserId ?? OWNER_USER_ID,
      model,
      ...(params.accountId ? { accountId: params.accountId } : {}),
      cwd,
      createdAt: now,
      updatedAt: now,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costIsEstimate: false,
      forward: params.forward ?? this.forwardByDefault(),
    };
    this.db.insertChat(row);
    params.linked?.(row.id);
    if (params.text || params.attachments?.length)
      this.#ask(this.#start(row, params.context), params.text ?? "", params.controls, params.attachments);
    else this.listener.changed();
    return row.id;
  }

  /** A client's controls for a message to a chat in `cwd` (home when absent), its profile looked up there. */
  controlsFor(
    controls: ChatControls | undefined,
    cwd: string | undefined,
  ): Promise<TurnControls | undefined> {
    return chatTurnControls(controls, cwd, this.homeDir);
  }

  /**
   * The next message. At rest it starts a turn; while a turn works (or waits on the user) it joins the
   * chat's queue, as a steer unless `mode` says follow-up. `reached` hears once whether it reached the model
   * (false: it was taken out of the queue first), right before the chat stores it.
   */
  async send(params: {
    chatId: string;
    text: string;
    model?: string;
    accountId?: string;
    cwd?: string;
    controls?: ChatControls;
    mode?: QueueMode;
    reached?: (reached: boolean) => void;
    attachments?: readonly Attachment[];
  }): Promise<void> {
    // The profile is looked up first: the checks below must hold when the message is sent.
    const stored = this.#row(params.chatId);
    const cwd = params.cwd === undefined ? undefined : resolveFolder(params.cwd);
    const controls = await this.controlsFor(params.controls, cwd ?? stored.cwd);
    let session = this.#sessions.get(params.chatId);
    const row = this.#row(params.chatId);
    const model = params.model?.trim();
    if (model !== undefined) checkModel(model);
    const moves = cwd !== undefined && (row.cwd === undefined || pathKey(cwd) !== pathKey(row.cwd));
    const busy = session !== undefined && session.status !== "idle";
    if (busy && moves)
      throw new RequestError("The chat can move to another folder once the agent's turn is over.");

    if (model !== undefined) row.model = model;
    if (params.accountId !== undefined) row.accountId = params.accountId || undefined;
    if (moves) {
      row.cwd = cwd;
      // Checkpoints, rules and skills belong to the old folder: the agent starts again in the new one.
      if (session) {
        this.#sessions.delete(row.id);
        await session.handle.stop();
        session = undefined;
      }
    }
    if (session) session.handle.setModel(row.model, row.accountId);
    const files = params.attachments?.length ? params.attachments : undefined;
    if (session && busy) {
      const refs = attachmentRefs(files);
      const message: QueuedChatMessage = {
        id: crypto.randomUUID(),
        text: params.text,
        mode: params.mode ?? "steer",
        ...(files && refs ? { files, attachments: refs } : {}),
      };
      session.queue.push(message);
      if (params.reached) this.#tracked.set(message.id, params.reached);
      session.handle.send(message.text, controls, { id: message.id, mode: message.mode }, files);
      this.listener.changed();
      return;
    }
    const target = session ?? this.#start(row);
    params.reached?.(true);
    this.#ask(target, params.text, controls, files);
  }

  /** Tells a queued message's sender whether it reached the model. */
  #tellQueued(id: string, reached: boolean): void {
    const tracked = this.#tracked.get(id);
    if (!tracked) return;
    this.#tracked.delete(id);
    tracked(reached);
  }

  /** Drops a queued message before it reaches the model. */
  unqueue(chatId: string, id: string): void {
    const session = this.#sessions.get(chatId);
    const index = session?.queue.findIndex((message) => message.id === id) ?? -1;
    if (!session || index === -1 || !session.handle.unqueue(id))
      throw new RequestError("This message already reached the agent.");
    session.queue.splice(index, 1);
    this.#tellQueued(id, false);
    this.listener.changed();
  }

  /** Stops one running tool call of the chat's turn; the turn goes on (`chat_tool_cancel`). */
  cancelTool(chatId: string, callId: string): void {
    if (this.#sessions.get(chatId)?.handle.cancelTool(callId) !== true)
      throw new RequestError("This tool call is no longer running.");
  }

  answer(chatId: string, approvalId: string, decision: ApprovalDecision): void {
    const session = this.#sessions.get(chatId);
    if (!session?.pending.has(approvalId)) throw new RequestError("This approval was already answered.");
    session.handle.answer(approvalId, decision);
  }

  reply(chatId: string, questionId: string, answer: string): void {
    const session = this.#sessions.get(chatId);
    if (!session?.questions.has(questionId)) throw new RequestError("This question was already answered.");
    session.handle.reply(questionId, answer);
  }

  /**
   * Puts back the files a checkpoint recorded. Its snapshots are on disk (`keptCheckpoints`), so a chat whose
   * agent is not running (after a restart) starts it first.
   */
  async undo(chatId: string, checkpointId: string): Promise<void> {
    const live = this.#sessions.get(chatId);
    if (!(live?.undoable.has(checkpointId) ?? keptCheckpoints(chatId).includes(checkpointId))) {
      throw new RequestError(
        "These changes were already undone, or the chat's agent restarted since and no longer holds them.",
      );
    }
    if (live !== undefined && live.status !== "idle") {
      throw new RequestError("Changes can be undone only once the agent has finished its turn.");
    }
    const session = live ?? this.#idleSession(chatId, "undone");
    try {
      await session.handle.undo(checkpointId);
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Compacts the chat's conversation now (`chat_compact`); resolves once the summary is stored. Refused while
   * a turn works or when there is too little to summarise; a failed summary call shows in the chat.
   */
  async compact(chatId: string): Promise<void> {
    const session = this.#idleSession(chatId, "compacted");
    let outcome: CompactOutcome;
    try {
      outcome = await session.handle.compact();
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
    if (outcome === "nothing")
      throw new RequestError("There is not enough conversation to compact yet; send a few messages first.");
    if (outcome === "compacted") {
      // The context is smaller now; its size is known again after the next model call.
      this.#contextTokens.delete(chatId);
      this.#contextBreakdown.delete(chatId);
      this.listener.changed();
    }
  }

  /**
   * Clears the chat's conversation for its agent (`chat_clear`): the next message starts fresh in the same
   * folder with the same model. The stored messages stay visible; the agent no longer reads them.
   */
  clear(chatId: string, options?: { keepPlan?: boolean }): void {
    const session = this.#idleSession(chatId, "cleared");
    try {
      session.handle.clear(options);
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
    this.#contextTokens.delete(chatId);
    this.#contextBreakdown.delete(chatId);
    this.listener.changed();
  }

  /**
   * The user's version of the agent's plan (`chat_plan_set`): the agent (started when it is not alive)
   * takes it as its own and is told before its next step; the chat shows it as a `todo` event.
   */
  setPlan(chatId: string, items: readonly TodoItem[]): void {
    const row = this.#row(chatId);
    const session = this.#sessions.get(chatId) ?? this.#start(row);
    try {
      session.handle.setPlan(items);
    } catch (error) {
      throw new RequestError(error instanceof Error ? error.message : String(error));
    }
  }

  /** The chat's live agent (started when it is not), refused while a turn works or waits on the user. */
  #idleSession(chatId: string, what: string): ChatSession {
    const row = this.#row(chatId);
    const session = this.#sessions.get(chatId) ?? this.#start(row);
    if (session.status !== "idle")
      throw new RequestError(`The conversation can be ${what} once the agent's turn is over; stop it first.`);
    return session;
  }

  /** Ends the turn being worked on and empties its queue; the chat stays and takes the next message. */
  async stop(chatId: string): Promise<void> {
    const session = this.#sessions.get(chatId);
    if (!session || session.status === "idle") return;
    for (const message of session.queue.splice(0)) this.#tellQueued(message.id, false);
    await session.handle.interrupt();
    session.helpers.clear();
    this.listener.changed();
    this.#append(session, "note", "Stopped.");
  }

  /**
   * Adds a note to a chat (what one of its devices did), shown like any note; a live agent also finds it in
   * front of the user's next message.
   */
  note(chatId: string, text: string): void {
    const session = this.#sessions.get(chatId);
    if (session) {
      this.#append(session, "note", text);
      session.handle.note(text);
      return;
    }
    const row = this.db.getChat(chatId);
    if (!row) return;
    const message: ChatMessageRow = {
      seq: (this.db.listChatMessages(chatId).at(-1)?.seq ?? 0) + 1,
      at: new Date().toISOString(),
      role: "note",
      text,
    };
    this.db.appendChatMessage(chatId, message);
    row.updatedAt = message.at;
    this.db.updateChat(row);
    this.listener.message(chatId, { ...message, role: "note" });
    this.listener.changed();
  }

  /**
   * Stores an event in the chat as if its agent had reported it (a device agent's wake, a message between
   * agents), whether its agent is alive or not. Clients see it at once.
   */
  record(chatId: string, event: RunEvent): void {
    const session = this.#sessions.get(chatId);
    if (session) {
      this.#append(session, "event", "", { event });
      this.listener.changed();
      return;
    }
    const row = this.db.getChat(chatId);
    if (!row) return;
    const message: ChatMessageRow = {
      seq: (this.db.listChatMessages(chatId).at(-1)?.seq ?? 0) + 1,
      at: new Date().toISOString(),
      role: "event",
      text: "",
      event,
    };
    this.db.appendChatMessage(chatId, message);
    row.updatedAt = message.at;
    this.db.updateChat(row);
    this.listener.message(chatId, { ...message, role: "event" });
    this.listener.changed();
  }

  /** The chat's agent status; idle while it is not alive. Undefined for an unknown chat. */
  statusOf(chatId: string): RunStatus | undefined {
    const session = this.#sessions.get(chatId);
    if (session) return session.status;
    return this.db.getChat(chatId) ? "idle" : undefined;
  }

  /** The last stored message number of a chat (0 for none). */
  lastSeq(chatId: string): number {
    return this.#sessions.get(chatId)?.seq ?? this.db.listChatMessages(chatId).at(-1)?.seq ?? 0;
  }

  /** The agent's answers stored after `afterSeq`, joined: what it said in reply to something. */
  answersAfter(chatId: string, afterSeq: number): string {
    return this.db
      .listChatMessages(chatId)
      .filter((message) => message.seq > afterSeq && message.role === "assistant" && message.text.trim())
      .map((message) => message.text.trim())
      .join("\n\n");
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled([...this.#sessions.values()].map((session) => session.handle.stop()));
  }

  open(chatId: string): { messages: ChatMessage[]; draft?: string } {
    this.#row(chatId);
    const messages = this.db.listChatMessages(chatId).flatMap((row): ChatMessage[] => {
      if (row.role === "context") return [];
      const { payload: _payload, ...message } = row;
      return [{ ...message, role: row.role }];
    });
    const session = this.#sessions.get(chatId);
    return session?.status === "working" ? { messages, draft: session.draft } : { messages };
  }

  /**
   * The model (and account; "" is the provider's rotation) of the chat's next turns, without a message: a
   * bot's chat follows its bot this way, so a wake never brings an older model back.
   */
  setModel(chatId: string, model: string, accountId: string): void {
    checkModel(model);
    const row = this.#row(chatId);
    if (row.model === model && (row.accountId ?? "") === accountId) return;
    row.model = model;
    row.accountId = accountId || undefined;
    this.#sessions.get(chatId)?.handle.setModel(row.model, row.accountId);
    this.db.updateChat(row);
    this.listener.changed();
  }

  /** Puts the chat under a topic in its folder (a sidebar heading), or out of any with `null`. */
  setTopic(chatId: string, topic: string | null): void {
    const row = this.#row(chatId);
    const next = topic?.trim().slice(0, TOPIC_CHARS) || undefined;
    if (row.topic === next) return;
    if (next === undefined) delete row.topic;
    else row.topic = next;
    this.db.updateChat(row);
    this.listener.changed();
  }

  /** The topics of the owner's other chats in this chat's folder, most used first. */
  topicsNear(chatId: string): string[] {
    const row = this.#row(chatId);
    const counts = new Map<string, number>();
    for (const other of this.db.listChats(LISTED_CHATS, row.ownerUserId)) {
      if (other.id === chatId || !other.topic || (other.cwd ?? "") !== (row.cwd ?? "")) continue;
      counts.set(other.topic, (counts.get(other.topic) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]).map(([topic]) => topic);
  }

  rename(chatId: string, title: string): void {
    const row = this.#row(chatId);
    row.title = title.trim().slice(0, 120);
    this.db.updateChat(row);
    this.listener.changed();
  }

  /** Sends the chat's answers to the gateways, or stops doing so. */
  /**
   * Keeps the chat's prompt cache warm for `minutes` after each turn (0: off): the agent refreshes it shortly
   * before the provider's cache entry would expire (ADR 0028).
   */
  setKeepWarm(chatId: string, minutes: number): void {
    const row = this.#row(chatId);
    row.keepWarmMinutes = Math.max(0, Math.round(minutes));
    this.db.updateChat(row);
    this.#sessions.get(chatId)?.handle.keepWarm(row.keepWarmMinutes * 60_000);
    this.listener.changed();
  }

  /** Keeps the chat on top of the sidebar's list, or puts it back among the others. */
  setPinned(chatId: string, pinned: boolean): void {
    const row = this.#row(chatId);
    if ((row.pinned ?? false) === pinned) return;
    if (pinned) row.pinned = true;
    else delete row.pinned;
    this.db.updateChat(row);
    this.listener.changed();
  }

  setForward(chatId: string, forward: boolean): void {
    const row = this.#row(chatId);
    row.forward = forward;
    this.db.updateChat(row);
    this.listener.changed();
  }

  async delete(chatId: string): Promise<void> {
    this.#row(chatId);
    await this.deleteMany([chatId]);
  }

  /**
   * Deletes the chats there are of these, each one's agent stopped first and each one announced
   * (`deleted`), then the list changed once: clearing hundreds (ADR 0049) sends one new state, not hundreds.
   */
  async deleteMany(chatIds: Iterable<string>): Promise<void> {
    for (const chatId of chatIds) {
      const session = this.#sessions.get(chatId);
      if (session) {
        this.#sessions.delete(chatId);
        await session.handle.stop();
      }
      this.db.deleteChat(chatId);
      this.#turns.forget(chatId);
      this.listener.deleted(chatId);
    }
    this.listener.changed();
  }

  /**
   * Lets an idle chat's agent go, so its next message starts one with the tools it gets now (a bot's mail
   * accounts changed); the conversation is rebuilt from what is stored. A busy chat keeps its agent.
   */
  async refreshTools(chatId: string): Promise<void> {
    const session = this.#sessions.get(chatId);
    if (session === undefined || session.status !== "idle") return;
    this.#sessions.delete(chatId);
    await session.handle.stop();
  }

  /** The chat list; with `userId`, only that user's chats. */
  summaries(userId?: string): ChatSummary[] {
    const links = this.#links();
    return this.db.listChats(LISTED_CHATS, userId).map((stored) => this.#summary(stored, links));
  }

  /** One chat as the list shows it, also one older than the list keeps (an imported one, say). */
  summary(chatId: string): ChatSummary | undefined {
    const stored = this.#sessions.get(chatId)?.row ?? this.db.getChat(chatId);
    return stored ? this.#summary(stored, this.#links()) : undefined;
  }

  /** Which chat each chat handed its work over to, and the other way round (ADR 0028). */
  #links(): ChatLinks {
    const links = this.db.chatLinks();
    return {
      continuedIn: new Map(links.map(({ from, to }) => [from, to])),
      continuedFrom: new Map(links.map(({ from, to }) => [to, from])),
      forkedFrom: new Map(this.db.chatForks().map(({ chat, from, seq }) => [chat, { chatId: from, seq }])),
    };
  }

  /** The account that answered the chat's latest model call since start, if any. */
  answeredBy(chatId: string): string | undefined {
    return this.#answeredBy.get(chatId);
  }

  #summary(stored: ChatRow, { continuedIn, continuedFrom, forkedFrom }: ChatLinks): ChatSummary {
    const session = this.#sessions.get(stored.id);
    const row = session?.row ?? stored;
    const contextTokens = this.#contextTokens.get(stored.id);
    const answeredBy = this.#answeredBy.get(stored.id);
    const contextBreakdown = this.#contextBreakdown.get(stored.id);
    const imported = this.importedOf(stored.id);
    const after = continuedIn.get(stored.id);
    const before = continuedFrom.get(stored.id);
    const fork = forkedFrom.get(stored.id);
    const turn = this.#turns.turn(stored.id);
    const lastAnswer = this.#turns.lastAnswer(stored.id, () =>
      this.db
        .listChatMessagesTail(stored.id, ANSWER_LOOKBACK)
        .findLast((message) => message.role === "assistant" && message.text.trim() !== ""),
    );
    return {
      ...row,
      ...(contextTokens === undefined ? {} : { contextTokens }),
      ...(answeredBy === undefined ? {} : { answeredBy }),
      ...(contextBreakdown === undefined ? {} : { contextBreakdown }),
      ...(imported ? { imported } : {}),
      ...(after === undefined ? {} : { continuedIn: after }),
      ...(before === undefined ? {} : { continuedFrom: before }),
      ...(fork === undefined ? {} : { forkedFrom: fork }),
      cwd: row.cwd ?? this.homeDir,
      status: chatStatus(session?.status),
      pendingApprovals: session ? [...session.pending.values()] : [],
      pendingQuestions: session ? [...session.questions.values()] : [],
      undoable: session ? [...session.undoable] : keptCheckpoints(row.id),
      helpers: session ? session.helpers.list() : [],
      queued: session
        ? session.queue.map(({ id, text, mode, attachments }) => ({
            id,
            text,
            mode,
            ...(attachments ? { attachments } : {}),
          }))
        : [],
      ...(turn ? { turn } : {}),
      ...(lastAnswer ? { lastAnswer } : {}),
    };
  }

  /**
   * Self handover (ADR 0028): the chat's agent, its context full, hands its work to a new chat of the same
   * owner, folder, model and account, which starts at once from the handover. Both chats say where the
   * other is. Returns the new chat's id.
   */
  handover(chatId: string, text: string): string {
    const row = this.#row(chatId);
    const title = row.title.replace(/ \(cont\.( \d+)?\)$/, "");
    // How many chats the work went through already: "(cont.)", then "(cont. 2)", …
    const from = new Map(this.db.chatLinks().map((link) => [link.to, link.from]));
    let count = 1;
    for (let at = from.get(chatId); at !== undefined && count < 1000; at = from.get(at)) count++;
    const next = this.create({
      model: row.model,
      ...(row.accountId ? { accountId: row.accountId } : {}),
      ...(row.cwd ? { cwd: row.cwd } : {}),
      ownerUserId: row.ownerUserId,
      forward: row.forward,
      title: count === 1 ? `${title} (cont.)` : `${title} (cont. ${count})`,
      text: `[Continued from the chat "${row.title}" (${chatId}), whose context was full. The handover its agent wrote:]\n\n${text}\n\nGo on with the work from the next step.`,
      linked: (id) => this.db.linkChats(chatId, id, new Date().toISOString()),
    });
    this.note(chatId, `Context full: the work goes on in a new chat (${next}).`);
    return next;
  }

  /**
   * Forks the chat at its message `seq` (`chat_fork`): a new chat of `ownerUserId`, in the same folder with
   * the same model, account and topic, starts with the stored rows before that message when it is the user's
   * (the client puts its text in the new chat's box) or up to and including it when it is an answer. The
   * rows are copied whole, the model's own messages included, so the new chat's agent goes on from exactly
   * there; its plan, notes and checkpoints start from what those rows hold. The chat forked from stays as it
   * is, working or not. Returns the new chat's id.
   */
  fork(chatId: string, seq: number, ownerUserId: string): string {
    const row = this.#row(chatId);
    const stored = this.db.listChatMessages(chatId);
    const at = stored.find((message) => message.seq === seq);
    if (at === undefined || (at.role !== "user" && at.role !== "assistant"))
      throw new RequestError("A chat can be forked only at one of its messages.");
    const kept = stored.filter((message) => (at.role === "user" ? message.seq < seq : message.seq <= seq));
    const now = new Date().toISOString();
    const fork: ChatRow = {
      id: crypto.randomUUID(),
      title: `${row.title.replace(/ \(fork\)$/, "")} (fork)`,
      ownerUserId,
      model: row.model,
      ...(row.accountId ? { accountId: row.accountId } : {}),
      cwd: row.cwd ?? resolveFolder(this.homeDir),
      createdAt: now,
      updatedAt: now,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costIsEstimate: false,
      forward: this.forwardByDefault(),
      ...(row.keepWarmMinutes ? { keepWarmMinutes: row.keepWarmMinutes } : {}),
      ...(row.topic ? { topic: row.topic } : {}),
    };
    this.db.forkChat(fork, kept, chatId, seq, now);
    this.listener.changed();
    return fork.id;
  }

  /** Whether the chat is still there (not deleted). */
  exists(chatId: string): boolean {
    return this.#sessions.has(chatId) || this.db.getChat(chatId) !== undefined;
  }

  /** Whose chat it is; undefined for an unknown id. */
  ownerOf(chatId: string): string | undefined {
    return (this.#sessions.get(chatId)?.row ?? this.db.getChat(chatId))?.ownerUserId;
  }

  /** Whether the chat's answers go to the gateways; false for an unknown id. */
  forwards(chatId: string): boolean {
    return (this.#sessions.get(chatId)?.row ?? this.db.getChat(chatId))?.forward ?? false;
  }

  /** A removed user's live chats pass to `to`, as their stored rows already did. */
  handOver(from: string, to: string): void {
    for (const session of this.#sessions.values())
      if (session.row.ownerUserId === from) session.row.ownerUserId = to;
  }

  /** The chat's status and what it waits for; idle with nothing pending while its agent is not alive. */
  live(chatId: string): { status: ChatStatus; approvals: PendingApproval[]; questions: PendingQuestion[] } {
    this.#row(chatId);
    const session = this.#sessions.get(chatId);
    return {
      status: chatStatus(session?.status),
      approvals: session ? [...session.pending.values()] : [],
      questions: session ? [...session.questions.values()] : [],
    };
  }

  #row(chatId: string): ChatRow {
    const row = this.#sessions.get(chatId)?.row ?? this.db.getChat(chatId);
    if (!row) throw new RequestError("This chat no longer exists.");
    return row;
  }

  /** Starts the chat's agent, idle, with the stored conversation; `context` replaces the extras' one. */
  #start(row: ChatRow, context?: string): ChatSession {
    row.cwd ??= resolveFolder(this.homeDir);
    const stored = this.db.listChatMessages(row.id);
    const session: ChatSession = {
      row,
      handle: undefined as unknown as AgentHandle,
      status: "starting",
      seq: stored.at(-1)?.seq ?? 0,
      draft: "",
      pending: new Map(),
      questions: new Map(),
      // What earlier runs of this chat's agent left undoable on disk; the new agent reads the same.
      undoable: new Set(keptCheckpoints(row.id)),
      helpers: new HelperTracker(() => this.listener.changed()),
      queue: [],
    };
    this.#sessions.set(row.id, session);
    // The handle is assigned before any agent callback can need it: the agent reports idle synchronously
    // and works only after `send`.
    const extras = this.extras(row);
    session.handle = startChat(
      this.llm,
      {
        chatId: row.id,
        cwd: row.cwd,
        model: row.model,
        accountId: row.accountId,
        history: stored.flatMap((message): ChatHistoryItem[] =>
          message.role === "user" || message.role === "assistant" || message.role === "context"
            ? [{ role: message.role, text: message.text, at: message.at, payload: message.payload }]
            : [],
        ),
        ...(extras.devices ? { devices: extras.devices } : {}),
        ...(extras.peers ? { peers: extras.peers } : {}),
        ...(extras.jira ? { jira: extras.jira } : {}),
        ...(extras.mail ? { mail: extras.mail } : {}),
        ...(extras.github ? { github: extras.github } : {}),
        ...(extras.memory ? { memory: extras.memory } : {}),
        // A bot's chat is filed by its bot, not by topic.
        ...(extras.bot
          ? {}
          : {
              topic: {
                current: () => this.#row(row.id).topic,
                existing: () => this.topicsNear(row.id),
                set: (topic: string) => this.setTopic(row.id, topic),
              },
            }),
        ...(extras.agents ? { agents: extras.agents } : {}),
        ...(extras.vidar ? { vidar: extras.vidar } : {}),
        ...(extras.bot ? { bot: extras.bot } : {}),
        ...(extras.tester ? { tester: extras.tester } : {}),
        ...(extras.field ? { field: extras.field } : {}),
        ...(extras.cad ? { cad: extras.cad } : {}),
        ...(extras.ui ? { ui: extras.ui } : {}),
        ...(extras.mcp ? { mcp: extras.mcp } : {}),
        ...(extras.toolGroups ? { toolGroups: extras.toolGroups } : {}),
        // Shortened parts of the conversation, word for word, in the database (ADR 0028).
        archive: databaseArchive(this.db),
        ...(extras.noHandover ? {} : { handover: async (text: string) => this.handover(row.id, text) }),
        ...(row.keepWarmMinutes ? { keepWarmMs: row.keepWarmMinutes * 60_000 } : {}),
        ...(this.planReminders ? { planReminders: this.planReminders } : {}),
        ...(this.gates ? { gates: this.gates } : {}),
        ...((context ?? extras.context) ? { context: context ?? extras.context } : {}),
      },
      {
        emit: (event) => this.#record(session, event),
        raw: () => {},
        delta: (text) => {
          session.draft += text;
          this.listener.delta(row.id, text);
        },
        conversation: (change) => this.#keep(session, change),
        thinking: (text) => this.listener.thinking?.(row.id, text),
        delivered: (id) => this.#delivered(session, id),
      },
    );
    return session;
  }

  #ask(session: ChatSession, text: string, controls?: TurnControls, files?: readonly Attachment[]): void {
    const attachments = attachmentRefs(files);
    const message = this.#append(session, "user", text, attachments ? { attachments } : {});
    session.lastUser = { seq: message.seq, text };
    session.handle.send(text, controls, undefined, files);
  }

  /** A queued message reached the model: stored now, so the chat shows it where the agent read it. */
  #delivered(session: ChatSession, id: string): void {
    const index = session.queue.findIndex((message) => message.id === id);
    const [queued] = index === -1 ? [] : session.queue.splice(index, 1);
    if (!queued) return;
    this.#tellQueued(id, true);
    const message = this.#append(
      session,
      "user",
      queued.text,
      queued.attachments ? { attachments: queued.attachments } : {},
    );
    session.lastUser = { seq: message.seq, text: queued.text };
    this.listener.changed();
  }

  #append(
    session: ChatSession,
    role: ChatMessageRow["role"],
    text: string,
    extra: { model?: string; payload?: unknown; event?: RunEvent; attachments?: AttachmentRef[] } = {},
  ): ChatMessageRow {
    const { row } = session;
    const message: ChatMessageRow = { seq: ++session.seq, at: new Date().toISOString(), role, text };
    if (extra.model !== undefined) message.model = extra.model;
    if (extra.attachments !== undefined) message.attachments = extra.attachments;
    if (extra.event !== undefined) message.event = extra.event;
    this.db.appendChatMessage(row.id, { ...message, payload: extra.payload });
    row.updatedAt = message.at;
    this.db.updateChat(row);
    if (role !== "context") {
      // A stored message ends the draft it was written from; clients drop theirs on the same message.
      session.draft = "";
      this.listener.message(row.id, { ...message, role });
    }
    return message;
  }

  /** What the agent reports, stored as the chat shows it. */
  #record(session: ChatSession, event: RunEvent): void {
    const { row } = session;
    const at = new Date().toISOString();
    const helpersChanged = session.helpers.event(event, at);
    switch (event.kind) {
      case "status":
        session.status = event.status;
        this.#turns.status(row.id, event.status, at);
        if (event.status === "idle") session.helpers.endTurn(at);
        this.listener.status(row.id, event.status);
        // A failed agent is spent; the next message starts a new one with the stored conversation.
        if (event.status === "failed" && this.#sessions.get(row.id) === session) {
          this.#sessions.delete(row.id);
          session.helpers.clear();
          for (const message of session.queue.splice(0)) this.#tellQueued(message.id, false);
        }
        this.listener.changed();
        return;
      // Answers arrive whole with the conversation (`#keep`); the model shows on each answer.
      case "message":
        return;
      case "model":
        session.model = event.provider === undefined ? event.model : `${event.provider}/${event.model}`;
        if (event.accountId !== undefined && this.#answeredBy.get(row.id) !== event.accountId) {
          this.#answeredBy.set(row.id, event.accountId);
          this.listener.changed();
        }
        // A limit moved the turn to another account or model: say so where the user reads the answers.
        if (event.switched)
          this.#append(session, "note", event.reason ?? `Switched to ${session.model} after a limit.`);
        return;
      case "usage":
        row.inputTokens += event.inputTokens + event.cacheReadTokens + event.cacheWriteTokens;
        row.cacheReadTokens = (row.cacheReadTokens ?? 0) + event.cacheReadTokens;
        row.outputTokens += event.outputTokens;
        row.costUsd += event.costUsd ?? 0;
        row.costIsEstimate ||= event.costIsEstimate;
        // How full the agent's context is: what its latest call read. A helper's calls fill its own.
        if (!event.helper) {
          this.#contextTokens.set(row.id, event.inputTokens + event.cacheReadTokens + event.cacheWriteTokens);
          if (event.breakdown) this.#contextBreakdown.set(row.id, event.breakdown);
          else this.#contextBreakdown.delete(row.id);
        }
        this.db.updateChat(row);
        if (event.helper) this.#append(session, "event", "", { event });
        this.listener.changed();
        return;
      case "error":
        this.#append(session, "error", event.message);
        logFailure({
          kind: "chat",
          id: row.id,
          engine: "vidar",
          model: session.model ?? row.model,
          class: classifyFailure(event.message),
          message: event.message,
        });
        return;
      case "approval":
        session.pending.set(event.approvalId, {
          approvalId: event.approvalId,
          tool: event.tool,
          summary: event.summary,
        });
        break;
      case "approval_resolved":
        session.pending.delete(event.approvalId);
        break;
      case "question":
        session.questions.set(event.questionId, {
          questionId: event.questionId,
          question: event.question,
          options: event.options,
          allowText: event.allowText,
          ...(event.set ? { set: event.set } : {}),
        });
        break;
      case "question_answered":
        session.questions.delete(event.questionId);
        break;
      case "checkpoint":
        session.undoable.add(event.checkpointId);
        break;
      case "checkpoint_undone":
        session.undoable.delete(event.checkpointId);
        break;
    }
    this.#append(session, "event", "", { event });
    const turnChanged = this.#turns.event(row.id, event, at);
    if (SUMMARY_EVENTS[event.kind] || helpersChanged || turnChanged) this.listener.changed();
  }

  /** What the model saw, stored so the conversation can be replayed after a restart. */
  #keep(session: ChatSession, change: ConversationChange): void {
    if (change.kind === "message" && change.message.role === "user") {
      const { lastUser } = session;
      if (lastUser === undefined) return;
      // Only the first user message after the user's own is theirs as the model got it; a later one in the
      // same turn is the loop's (the handover nudge, ADR 0028) and must not replace the user's words.
      session.lastUser = undefined;
      // A recorded thinking level must come back too, or a restored chat sends other bytes (ADR 0065).
      if (change.message.content !== lastUser.text || change.message.thinking !== undefined) {
        this.db.setChatMessagePayload(session.row.id, lastUser.seq, change.message);
      }
      return;
    }
    if (change.kind === "message" && change.message.role === "assistant") {
      const text = change.message.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n")
        .trim();
      const message = this.#append(session, "assistant", text, {
        model: session.model ?? session.row.model,
        payload: change.message,
      });
      if (this.#turns.answer(session.row.id, text, message.at)) this.listener.changed();
      return;
    }
    if (change.kind === "directory") {
      // The agent moved itself (`cd`): the chat works there from now on, after a restart too.
      session.row.cwd = change.cwd;
      this.db.updateChat(session.row);
      this.listener.changed();
    }
    this.#append(session, "context", "", { payload: change });
  }
}
