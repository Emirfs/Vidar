import { type ChatHistoryItem, type ChatTurnResult, chatTurn } from "@cockpit/harness";
import type { Llm } from "@cockpit/llm";
import type { ChatMessage, ChatRole, ChatSummary } from "@cockpit/protocol";
import type { ChatMessageRow, ChatRow, ServiceDatabase } from "./db.ts";
import { RequestError } from "./runs.ts";

/** How many chats the workspace state lists, newest message first. */
const LISTED_CHATS = 200;
const MODEL_REF = /^[^/\s]+\/\S+$/;

export interface ChatListener {
  message(chatId: string, message: ChatMessage): void;
  delta(chatId: string, text: string): void;
  deleted(chatId: string): void;
  /** The chat list (titles, statuses, totals) changed. */
  changed(): void;
}

/** A chat whose answer is being written. Its row is the one source of truth until the turn ends. */
interface LiveTurn {
  row: ChatRow;
  abort: AbortController;
  draft: string;
  done: Promise<void>;
}

function checkModel(model: string): void {
  if (!MODEL_REF.test(model))
    throw new RequestError(`"${model}" is not a model reference; pick one as provider/model.`);
}

/**
 * Owns every chat: stores messages, runs one answer at a time per chat through `chatTurn`, and
 * streams the draft to clients while it is written.
 */
export class ChatManager {
  readonly #turns = new Map<string, LiveTurn>();

  constructor(
    private readonly db: ServiceDatabase,
    private readonly llm: Llm,
    private readonly listener: ChatListener,
  ) {}

  create(params: { model: string; accountId?: string; text: string }): string {
    const model = params.model.trim();
    checkModel(model);
    const now = new Date().toISOString();
    const row: ChatRow = {
      id: crypto.randomUUID(),
      title: params.text.trim().split("\n")[0]?.slice(0, 120) || "New chat",
      model,
      ...(params.accountId ? { accountId: params.accountId } : {}),
      createdAt: now,
      updatedAt: now,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costIsEstimate: false,
    };
    this.db.insertChat(row);
    this.#ask(row, params.text);
    return row.id;
  }

  send(params: { chatId: string; text: string; model?: string; accountId?: string }): void {
    if (this.#turns.has(params.chatId))
      throw new RequestError("The answer is still being written; wait for it or stop it.");
    const row = this.#row(params.chatId);
    if (params.model !== undefined) {
      const model = params.model.trim();
      checkModel(model);
      row.model = model;
    }
    if (params.accountId !== undefined) row.accountId = params.accountId || undefined;
    this.#ask(row, params.text);
  }

  async stop(chatId: string): Promise<void> {
    const turn = this.#turns.get(chatId);
    if (!turn) return;
    turn.abort.abort();
    await turn.done;
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled([...this.#turns.keys()].map((id) => this.stop(id)));
  }

  open(chatId: string): { messages: ChatMessage[]; draft?: string } {
    this.#row(chatId);
    const messages = this.db.listChatMessages(chatId).map(({ payload: _p, ...message }) => message);
    const turn = this.#turns.get(chatId);
    return turn ? { messages, draft: turn.draft } : { messages };
  }

  rename(chatId: string, title: string): void {
    const row = this.#row(chatId);
    row.title = title.trim().slice(0, 120);
    this.db.updateChat(row);
    this.listener.changed();
  }

  async delete(chatId: string): Promise<void> {
    this.#row(chatId);
    await this.stop(chatId);
    this.db.deleteChat(chatId);
    this.listener.deleted(chatId);
    this.listener.changed();
  }

  summaries(): ChatSummary[] {
    return this.db.listChats(LISTED_CHATS).map((stored) => {
      const turn = this.#turns.get(stored.id);
      return { ...(turn?.row ?? stored), status: turn ? "working" : "idle" };
    });
  }

  #row(chatId: string): ChatRow {
    const row = this.#turns.get(chatId)?.row ?? this.db.getChat(chatId);
    if (!row) throw new RequestError("This chat no longer exists.");
    return row;
  }

  #ask(row: ChatRow, text: string): void {
    const stored = this.db.listChatMessages(row.id);
    let seq = stored.at(-1)?.seq ?? 0;
    const append = (role: ChatRole, body: string, extra: { model?: string; payload?: unknown } = {}) => {
      const message: ChatMessageRow = { seq: ++seq, at: new Date().toISOString(), role, text: body };
      if (extra.model !== undefined) message.model = extra.model;
      this.db.appendChatMessage(row.id, { ...message, payload: extra.payload });
      row.updatedAt = message.at;
      this.listener.message(row.id, message);
      return message;
    };

    const user = append("user", text);
    const history: ChatHistoryItem[] = [...stored, user].flatMap((m): ChatHistoryItem[] =>
      m.role === "user" || m.role === "assistant"
        ? [{ role: m.role, text: m.text, at: m.at, payload: m.payload }]
        : [],
    );
    const turn: LiveTurn = { row, abort: new AbortController(), draft: "", done: Promise.resolve() };
    this.#turns.set(row.id, turn);
    this.db.updateChat(row);
    this.listener.changed();

    turn.done = chatTurn({
      llm: this.llm,
      model: row.model,
      ...(row.accountId === undefined ? {} : { accountId: row.accountId }),
      history,
      sessionId: row.id,
      signal: turn.abort.signal,
      onDelta: (delta) => {
        turn.draft += delta;
        this.listener.delta(row.id, delta);
      },
    })
      .then((result) => this.#finish(row, result, append))
      .catch((error: unknown) => {
        append("error", error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        this.#turns.delete(row.id);
        this.db.updateChat(row);
        this.listener.changed();
      });
  }

  #finish(
    row: ChatRow,
    result: ChatTurnResult,
    append: (role: ChatRole, text: string, extra?: { model?: string; payload?: unknown }) => void,
  ): void {
    if (result.usage) {
      const { usage } = result;
      row.inputTokens += usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
      row.outputTokens += usage.outputTokens;
      row.costUsd += usage.costUsd;
      row.costIsEstimate ||= usage.costIsEstimate;
    }
    const model = result.model ?? row.model;
    if (result.outcome === "ok") {
      for (const note of result.notes) append("note", note);
      append("assistant", result.text, { model, payload: result.payload });
      return;
    }
    // A stopped or failed answer keeps the part already written; it is replayed as plain text.
    if (result.text) append("assistant", result.text, { model });
    for (const note of result.notes) append("note", note);
    if (result.outcome === "aborted") append("note", "Stopped.");
    else append("error", result.error ?? "The model call failed.");
  }
}
