/**
 * The Crew page's model (`CrewPage.tsx`), from the workspace alone: who stands where on the map, the lines of
 * who wrote to whom today, the conversation as one timeline, what waits for the owner, and the goals board.
 * The owner ("you") is a node of their own; their chats and runs write in their name, so they count as the
 * owner. A box's agent is its device bot, so a device side counts as that bot.
 */
import {
  type BotView,
  type ChatSummary,
  type DeviceSummary,
  OWNER_HANDLE,
  type PendingApproval,
  type PendingQuestion,
  type TalkMessage,
  type TalkThread,
  type WorkspaceState,
} from "@vidar/protocol";

/** The owner's node id. */
export const ME = "owner";

/** A node's row on the map: you and the leads, the bots, the box bots (with their boxes under them). */
export type Tier = 0 | 1 | 2;

export interface CrewNode {
  /** A bot's id, or `ME`. */
  id: string;
  bot?: BotView;
  tier: Tier;
  /** The box under a box bot. */
  device?: DeviceSummary;
}

/**
 * past: they wrote to each other today · live: a message is on its way, or they wrote within the last minute
 * while one of them works · held: Vidar holds their conversation for the owner · ask: the bot asks the owner.
 */
export type EdgeKind = "past" | "live" | "held" | "ask";

export interface CrewEdge {
  /** The pair's key (`pairKey`), the same whoever wrote first. */
  key: string;
  /** Who wrote last (the arrow starts here) and to whom. */
  from: string;
  to: string;
  kind: EdgeKind;
  /** Messages today. */
  count: number;
  /** The talk threads behind it, newest first: a held one first. */
  threads: string[];
}

/** One line of the conversation, with the nodes it went between. */
export interface CrewMessage {
  message: TalkMessage;
  from: string;
  to: string;
  pair: string;
}

/** Something a bot asks the owner in its chat: a question or an approval. */
export type CrewAsk =
  | { kind: "question"; bot: BotView; chat: ChatSummary; question: PendingQuestion }
  | { kind: "approval"; bot: BotView; chat: ChatSummary; approval: PendingApproval };

export type GoalColumn = "todo" | "doing" | "done";

export interface CrewGoal {
  bot: BotView;
  column: GoalColumn;
}

export interface CrewModel {
  nodes: CrewNode[];
  edges: CrewEdge[];
  messages: CrewMessage[];
  asks: CrewAsk[];
  /** Threads Vidar holds, newest first. */
  held: TalkThread[];
  goals: CrewGoal[];
}

/** The key of a pair of nodes. */
export const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** How long after its last message a pair still counts as talking while one side works. */
export const LIVE_MS = 60_000;

const BUSY: Partial<Record<BotView["state"], true>> = { thinking: true, acting: true };
/** Which kind a line between two nodes shows when several threads join them. */
const LOUDNESS: Record<EdgeKind, number> = { past: 0, live: 1, ask: 2, held: 3 };

const sameDay = (iso: string, now: number) => new Date(iso).toDateString() === new Date(now).toDateString();

/** The node a talk side (`chat:<id>`, `run:<id>`, `bot:<id>`, `device:<id>` or `owner`) stands for. */
export function nodeOfSide(id: string, bots: readonly BotView[]): string | undefined {
  if (id === ME || id === OWNER_HANDLE) return ME;
  const at = id.indexOf(":");
  const kind = id.slice(0, at);
  const rest = id.slice(at + 1);
  if (kind === "bot") return bots.some((bot) => bot.id === rest) ? rest : undefined;
  if (kind === "device") return bots.find((bot) => bot.deviceId === rest)?.id;
  // A chat that is a bot's own chat is that bot; any other chat or run is the owner's.
  if (kind === "chat") return bots.find((bot) => bot.chatId === rest)?.id ?? ME;
  if (kind === "run") return ME;
  return undefined;
}

/** A goal's column: done when done, to do while its bot is off or paused, else in progress. */
export function goalColumn(bot: BotView): GoalColumn | undefined {
  if (!bot.goal || !bot.goalState) return undefined;
  if (bot.goalState === "done") return "done";
  if (bot.goalState === "active" && (!bot.enabled || bot.paused)) return "todo";
  return "doing";
}

/**
 * Where a goal may be dragged, as the goal states allow: an idle one starts (its bot turns on), one in progress
 * waits (its bot pauses), one in review is approved, a done one is given again.
 */
export function goalMoves(bot: BotView, to: GoalColumn): boolean {
  const from = goalColumn(bot);
  if (from === undefined || from === to) return false;
  if (from === "todo") return to === "doing";
  if (from === "doing") return to === "todo" ? bot.goalState === "active" : bot.goalState === "review";
  return true;
}

/** How many things on the Crew page wait for the owner: bots' questions and approvals, and held threads. */
export function crewWaiting(workspace: WorkspaceState): number {
  const chats = new Map(workspace.chats.map((chat) => [chat.id, chat]));
  let count = workspace.talk.threads.filter((thread) => thread.held).length;
  for (const bot of workspace.bots) {
    const chat = bot.chatId ? chats.get(bot.chatId) : undefined;
    if (chat) count += chat.pendingQuestions.length + chat.pendingApprovals.length;
  }
  return count;
}

/**
 * The map's rows (Agent Flow's tiers): you and the leads on top (a lead even while off); then the bots you or
 * a lead write with, and those nobody wrote with today; then the bots only other bots hand work to, and the
 * box bots over their boxes. Each lower row is ordered under the bots it talks with, so lines stay short.
 */
function placeTiers(
  bots: readonly BotView[],
  devices: readonly DeviceSummary[],
  edges: readonly CrewEdge[],
): CrewNode[] {
  const byName = (a: BotView, b: BotView) => a.name.localeCompare(b.name);
  const top = new Set([ME, ...bots.filter((bot) => bot.role === "lead").map((bot) => bot.id)]);
  const partners = (id: string) =>
    edges.flatMap((edge) => (edge.from === id ? [edge.to] : edge.to === id ? [edge.from] : []));
  const rest = bots.filter((bot) => !top.has(bot.id));
  const handedOn = (bot: BotView) => {
    const talked = partners(bot.id);
    return bot.deviceId !== undefined || (talked.length > 0 && talked.every((id) => !top.has(id)));
  };
  const leads = bots.filter((bot) => top.has(bot.id)).sort(byName);
  const middle = rest.filter((bot) => !handedOn(bot)).sort(byName);
  const order = new Map(middle.map((bot, index) => [bot.id, index]));
  // Under the middle bots they talk with: the mean of their partners' places, the unconnected last.
  const place = (bot: BotView) => {
    const at = partners(bot.id).flatMap((id) => (order.has(id) ? [order.get(id) as number] : []));
    return at.length > 0 ? at.reduce((sum, n) => sum + n, 0) / at.length : middle.length;
  };
  const lower = rest
    .filter(handedOn)
    .map((bot) => ({ bot, at: place(bot) }))
    .sort((a, b) => a.at - b.at || byName(a.bot, b.bot));
  return [
    { id: ME, tier: 0 },
    ...leads.map((bot) => ({ id: bot.id, bot, tier: 0 as const })),
    ...middle.map((bot) => ({ id: bot.id, bot, tier: 1 as const })),
    ...lower.map(({ bot }) => {
      const device = bot.deviceId ? devices.find((d) => d.id === bot.deviceId) : undefined;
      return { id: bot.id, bot, tier: 2 as const, ...(device ? { device } : {}) };
    }),
  ];
}

export function crewModel(workspace: WorkspaceState, now: number): CrewModel {
  const bots = workspace.bots;
  const devices = workspace.devices.list;
  const chats = new Map(workspace.chats.map((chat) => [chat.id, chat]));
  const busy = (id: string) => {
    const bot = bots.find((b) => b.id === id);
    return bot !== undefined && (bot.turn !== undefined || BUSY[bot.state] === true);
  };

  const messages: CrewMessage[] = [];
  const edges = new Map<string, CrewEdge>();
  const held: TalkThread[] = [];
  for (const thread of workspace.talk.threads) {
    const a = nodeOfSide(thread.a.id, bots);
    const b = nodeOfSide(thread.b.id, bots);
    if (a === undefined || b === undefined || a === b) continue;
    const pair = pairKey(a, b);
    if (thread.held) held.push(thread);
    let last: CrewMessage | undefined;
    let today = 0;
    for (const message of thread.messages) {
      if (message.kind !== "message") continue;
      // Who wrote is told by handle; the side whose handle it is wrote it.
      const fromA = message.from === thread.a.handle;
      const line = { message, from: fromA ? a : b, to: fromA ? b : a, pair };
      messages.push(line);
      if (sameDay(message.at, now)) today += 1;
      last = line;
    }
    if (!last || (today === 0 && !thread.held && thread.pending === 0)) continue;
    const live = thread.pending > 0 || (now - Date.parse(last.message.at) < LIVE_MS && (busy(a) || busy(b)));
    const kind: EdgeKind = thread.held ? "held" : live ? "live" : "past";
    const heldFrom = thread.held
      ? thread.messages.find((m) => m.kind === "message" && m.state === "held")
      : undefined;
    const from = heldFrom ? (heldFrom.from === thread.a.handle ? a : b) : last.from;
    const before = edges.get(pair);
    if (!before) {
      edges.set(pair, { key: pair, from, to: from === a ? b : a, kind, count: today, threads: [thread.key] });
      continue;
    }
    // Two threads between the same nodes (your chat and you): one line, the loudest kind, both counts.
    before.count += today;
    if (LOUDNESS[kind] > LOUDNESS[before.kind]) {
      before.kind = kind;
      before.from = from;
      before.to = from === a ? b : a;
      before.threads.unshift(thread.key);
    } else before.threads.push(thread.key);
  }
  messages.sort((x, y) => Date.parse(x.message.at) - Date.parse(y.message.at) || x.message.id - y.message.id);

  const asks: CrewAsk[] = [];
  for (const bot of bots) {
    const chat = bot.chatId ? chats.get(bot.chatId) : undefined;
    if (!chat) continue;
    for (const question of chat.pendingQuestions) asks.push({ kind: "question", bot, chat, question });
    for (const approval of chat.pendingApprovals) asks.push({ kind: "approval", bot, chat, approval });
    if (chat.pendingQuestions.length + chat.pendingApprovals.length === 0) continue;
    // A bot asking you is a line to you, louder than what you wrote each other.
    const pair = pairKey(bot.id, ME);
    const edge = edges.get(pair);
    if (edge?.kind === "held") continue;
    edges.set(pair, {
      key: pair,
      from: bot.id,
      to: ME,
      kind: "ask",
      count: edge?.count ?? 0,
      threads: edge?.threads ?? [],
    });
  }

  const nodes = placeTiers(bots, devices, [...edges.values()]);
  const goals = bots.flatMap((bot) => {
    const column = goalColumn(bot);
    return column ? [{ bot, column }] : [];
  });
  return { nodes, edges: [...edges.values()], messages, asks, held, goals };
}
