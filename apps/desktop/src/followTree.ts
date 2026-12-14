/**
 * Who a conversation is talking to, worked out from the `agent_message` events of its thread and of the
 * threads it reaches (ADR 0021, 0022), for the Agents panel (`AgentFollow.tsx`). Agents that
 * are related sit under one heading: a bot under its lead, an agent under the one that wrote to it first.
 * Pure: the panel hands in each conversation's timeline, this file never loads anything.
 */
import type { RunEvent } from "@vidar/protocol";
import type { TimelineItem } from "./DeviceAgentPanel.tsx";

export type FollowKind = "chat" | "run" | "device" | "bot";

/** One agent a conversation exchanged messages with, as its own thread records it. */
export interface FollowContact {
  /** `<kind>:<id>`, as on the Agents canvas. */
  node: string;
  kind: FollowKind;
  id: string;
  title: string;
  /** This conversation wrote to it first (not a reply): when. */
  wroteAt?: string;
  /** It wrote to this conversation first (not a reply): when. */
  wroteUsAt?: string;
  lastAt: string;
  lastText: string;
  /** Whether the last message went to it (`out`) or came from it (`in`). */
  lastDirection: "out" | "in";
  messages: number;
}

type AgentMessage = Extract<RunEvent, { kind: "agent_message" }>;

const isReply = (event: AgentMessage) => event.messageId.endsWith(":reply");

/** The agents one thread exchanged messages with, in the order it first met them. */
export function contactsOf(items: readonly TimelineItem[]): FollowContact[] {
  const contacts = new Map<string, FollowContact>();
  for (const item of items) {
    const event = item.event;
    if (event?.kind !== "agent_message") continue;
    const node = `${event.peer.kind}:${event.peer.id}`;
    const known = contacts.get(node) ?? {
      node,
      kind: event.peer.kind,
      id: event.peer.id,
      title: event.peer.title,
      lastAt: item.at,
      lastText: event.text,
      lastDirection: event.direction,
      messages: 0,
    };
    known.title = event.peer.title;
    known.lastAt = item.at;
    known.lastText = event.text;
    known.lastDirection = event.direction;
    known.messages += 1;
    if (!isReply(event)) {
      if (event.direction === "out") known.wroteAt ??= item.at;
      else known.wroteUsAt ??= item.at;
    }
    contacts.set(node, known);
  }
  return [...contacts.values()];
}

/** One agent in the panel, with the agents that belong under its heading. */
export interface FollowNode {
  node: string;
  kind: FollowKind;
  id: string;
  title: string;
  lastAt: string;
  lastText: string;
  lastDirection: "out" | "in";
  /** The node it sits under (the root conversation for a top-level one). */
  parent: string;
  children: FollowNode[];
}

export interface FollowOptions {
  /** How many steps away from the root conversation agents are still looked for. */
  maxDepth?: number;
  /** At most this many agents in the panel. */
  maxNodes?: number;
}

/**
 * The agents `root` talks to, as a tree. `contactsFor` gives a node's contacts once its thread is loaded
 * (undefined until then, or for an agent without a thread); `leadOf` gives a bot's lead.
 *
 * Who sits under whom: a bot under its lead when the lead is in the panel; otherwise under the agent that
 * wrote to it first (the root last), so a lead's hand-offs show under the lead even when the root also
 * wrote to them. A choice that would loop falls back to the next one, and finally to the root.
 */
export function followTree(
  root: string,
  contactsFor: (node: string) => readonly FollowContact[] | undefined,
  leadOf: (node: string) => string | undefined,
  { maxDepth = 3, maxNodes = 16 }: FollowOptions = {},
): FollowNode[] {
  const found = new Map<string, FollowNode>();
  const order: string[] = [];
  const discoverer = new Map<string, string>();
  /** Who wrote to a node first (not a reply), with when. */
  const writers = new Map<string, { from: string; at: string }[]>();
  const wrote = (to: string, from: string, at: string) => {
    if (to === from) return;
    const list = writers.get(to) ?? [];
    if (!list.some((w) => w.from === from)) list.push({ from, at });
    writers.set(to, list);
  };

  let frontier = [root];
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const at of frontier) {
      for (const contact of contactsFor(at) ?? []) {
        if (contact.wroteAt) wrote(contact.node, at, contact.wroteAt);
        if (contact.wroteUsAt) wrote(at, contact.node, contact.wroteUsAt);
        if (contact.node === root) continue;
        const known = found.get(contact.node);
        if (known) {
          if (contact.lastAt > known.lastAt) {
            known.lastAt = contact.lastAt;
            known.lastText = contact.lastText;
            known.lastDirection = contact.lastDirection;
          }
          continue;
        }
        if (found.size >= maxNodes) continue;
        found.set(contact.node, {
          node: contact.node,
          kind: contact.kind,
          id: contact.id,
          title: contact.title,
          lastAt: contact.lastAt,
          lastText: contact.lastText,
          lastDirection: contact.lastDirection,
          parent: root,
          children: [],
        });
        order.push(contact.node);
        discoverer.set(contact.node, at);
        next.push(contact.node);
      }
    }
    frontier = next;
  }

  const parentOf = new Map<string, string>();
  const loops = (node: string, candidate: string) => {
    for (let at: string | undefined = candidate; at !== undefined && at !== root; at = parentOf.get(at))
      if (at === node) return true;
    return false;
  };
  for (const node of order) {
    const lead = leadOf(node);
    const firstWriters = (writers.get(node) ?? [])
      .filter((w) => w.from !== root)
      .sort((a, b) => a.at.localeCompare(b.at))
      .map((w) => w.from);
    const candidates = [lead, ...firstWriters, discoverer.get(node)].filter(
      (c): c is string => c !== undefined && c !== node && (c === root || found.has(c)),
    );
    const parent = candidates.find((c) => c === root || !loops(node, c)) ?? root;
    parentOf.set(node, parent);
  }

  const top: FollowNode[] = [];
  for (const node of order) {
    const entry = found.get(node) as FollowNode;
    entry.parent = parentOf.get(node) ?? root;
    if (entry.parent === root) top.push(entry);
    else found.get(entry.parent)?.children.push(entry);
  }
  // A heading is as recent as anything under it.
  const latest = (entry: FollowNode): string =>
    entry.children.reduce((max, child) => {
      const at = latest(child);
      return at.localeCompare(max) > 0 ? at : max;
    }, entry.lastAt);
  const sort = (list: FollowNode[]) => {
    list.sort((a, b) => latest(b).localeCompare(latest(a)));
    for (const entry of list) sort(entry.children);
    return list;
  };
  return sort(top);
}

/** Every node of a tree, headings first. */
export function flattenFollow(tree: readonly FollowNode[]): FollowNode[] {
  return tree.flatMap((entry) => [entry, ...flattenFollow(entry.children)]);
}

/** What a tool call does, in plain words, by the tool's name: the panel labels a step by it. */
export type ToolAction =
  | "shell"
  | "search"
  | "read"
  | "edit"
  | "web"
  | "plan"
  | "agents"
  | "device"
  | "design"
  | "other";

const TOOL_ACTIONS: Record<string, ToolAction> = {
  bash: "shell",
  shell: "shell",
  powershell: "shell",
  command: "shell",
  bashoutput: "shell",
  grep: "search",
  glob: "search",
  find: "search",
  search: "search",
  toolsearch: "search",
  lsp: "search",
  read: "read",
  read_file: "read",
  ls: "read",
  notebookread: "read",
  vidar_read: "read",
  edit: "edit",
  multiedit: "edit",
  write: "edit",
  notebookedit: "edit",
  apply_patch: "edit",
  web_search: "web",
  websearch: "web",
  webfetch: "web",
  fetch: "web",
  todo: "plan",
  todowrite: "plan",
  update_plan: "plan",
};

/** An MCP tool (`mcp__server__name`) counts by its own name; families go by their prefix. */
export function toolAction(name: string): ToolAction {
  const bare = name.toLowerCase().replace(/^mcp__.*__/, "");
  const known = TOOL_ACTIONS[bare];
  if (known) return known;
  if (bare.startsWith("plan_")) return "plan";
  if (bare.startsWith("agent_")) return "agents";
  if (bare.startsWith("device_")) return "device";
  if (bare.startsWith("cad_") || bare.startsWith("pcb_")) return "design";
  return "other";
}

/** One step of an agent's thread as the panel lists it. */
export interface FollowStep {
  key: string;
  at: string;
  kind: "tool" | "approval" | "answer" | "message" | "thinking" | "error" | "wake" | "told";
  /** The tool's name, or who a message went to or came from. */
  label?: string;
  /** For a tool call: what it does, in plain words. */
  action?: ToolAction;
  text: string;
  /** For a tool call: true or false once its result is in; for an approval, once it was allowed or denied. */
  ok?: boolean;
}

const short = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/**
 * An agent's name short enough for a card's heading: a chat still named after its first message gets that
 * message's first sentence or clause, or its first words. The full name stays for a tooltip.
 */
export function shortTitle(title: string, max = 48): string {
  const line = title.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  // Up to the first sentence or clause break.
  const sentence = (line.split(/(?<=[.!?…;:])\s/, 1)[0] ?? line).replace(/[;:]$/, "");
  if (sentence.length >= 12 && sentence.length <= max) return sentence;
  const cut = line.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—]+$/, "")}…`;
}

/** The text values a tool input holds, a few levels down (a plan's steps, a command, a path); not statuses. */
function texts(value: unknown, depth = 0): string[] {
  if (typeof value === "string") return [value];
  if (depth > 2 || value === null || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, v]) =>
    key === "status" ? [] : texts(v, depth + 1),
  );
}

/** What a tool was called with, in one line: the text it got, else its JSON. */
function callLine(input: unknown): string {
  const found = texts(input).filter((text) => text.trim() !== "");
  const line = found.length > 0 ? found.join(" · ") : (JSON.stringify(input) ?? "");
  return short(line.replace(/\s+/g, " "), 120);
}

/**
 * The delivery of another agent's message (`[vidar] @… says: …`, after a wake's `[Message] ` for a bot or a
 * device agent, and that wake itself): the `←` line says it already. The owner's (`[vidar] The owner says`)
 * stays: the panel shows it as told.
 */
const DELIVERY = /^(?:\[[^\]]*\] )?\[vidar\] @/;
const isDelivery = (item: TimelineItem) =>
  (item.role === "user" && DELIVERY.test(item.text ?? "")) ||
  (item.event?.kind === "wake" && item.event.trigger === "agent");

/** How a thread's tool calls went, by call id, and its approvals, by `approval:<id>`: true went through. */
function resultsOf(items: readonly TimelineItem[]): Map<string, boolean> {
  const results = new Map<string, boolean>();
  for (const item of items)
    if (item.event?.kind === "tool_result") results.set(item.event.callId, item.event.ok);
    else if (item.event?.kind === "approval_resolved")
      results.set(`approval:${item.event.approvalId}`, item.event.allowed);
  return results;
}

/** One timeline item as a step, or undefined for what the panel leaves out. */
function stepOf(item: TimelineItem, results: ReadonlyMap<string, boolean>): FollowStep | undefined {
  const { event } = item;
  const base = { key: item.key, at: item.at };
  if (isDelivery(item)) return undefined;
  if (item.role === "assistant" && item.text) return { ...base, kind: "answer", text: short(item.text, 400) };
  if (item.role === "user" && item.text) return { ...base, kind: "told", text: short(item.text, 200) };
  if (item.role === "error" && item.text) return { ...base, kind: "error", text: short(item.text, 200) };
  if (event?.kind === "tool_call" && event.name !== "agent_send") {
    const ok = results.get(event.callId);
    return {
      ...base,
      kind: "tool",
      label: event.name,
      action: toolAction(event.name),
      text: callLine(event.input),
      ...(ok === undefined ? {} : { ok }),
    };
  }
  if (event?.kind === "approval") {
    const ok = results.get(`approval:${event.approvalId}`);
    return {
      ...base,
      kind: "approval",
      label: event.tool,
      text: short(event.summary.replace(/\s+/g, " "), 120),
      ...(ok === undefined ? {} : { ok }),
    };
  }
  if (event?.kind === "agent_message")
    return {
      ...base,
      kind: "message",
      label: `${event.direction === "out" ? "→" : "←"} ${event.peer.title}`,
      text: short(event.text, 300),
    };
  if (event?.kind === "thinking") return { ...base, kind: "thinking", text: short(event.text, 200) };
  if (event?.kind === "wake") return { ...base, kind: "wake", text: short(event.text, 200) };
  if (event?.kind === "error") return { ...base, kind: "error", text: short(event.message, 200) };
  return undefined;
}

/** The last `limit` steps of a thread, oldest first: calls with their outcome, answers, messages, thoughts. */
export function latestSteps(items: readonly TimelineItem[], limit = 8): FollowStep[] {
  const results = resultsOf(items);
  const steps: FollowStep[] = [];
  for (let index = items.length - 1; index >= 0 && steps.length < limit; index--) {
    const step = stepOf(items[index] as TimelineItem, results);
    if (step) steps.push(step);
  }
  return steps.reverse();
}

/** One message between a conversation and another agent, as the conversation's own thread records it. */
export interface ExchangeMessage {
  key: string;
  /** The message's id; a reply carries the id of the message it answers. */
  messageId: string;
  at: string;
  /** `out`: the conversation wrote it to the agent; `in`: the agent wrote it to the conversation. */
  direction: "out" | "in";
  text: string;
  /** It answers an earlier message (the answer to a send that waited). */
  reply: boolean;
  /**
   * For a message that waits for its answer: whether the answer came, is still awaited, or never came. A
   * message the agent sent here waits for this conversation's answer.
   */
  answer?: "answered" | "waiting" | "none";
}

const baseId = (messageId: string) => messageId.replace(/:reply$/, "");

/**
 * The messages a thread exchanged with one agent (`node`, `<kind>:<id>`), oldest first, at most `limit`.
 * A send that waits is matched to its `agent_send` call by order: when the call ended without an answer
 * (it failed or was stopped), the message says no answer came.
 */
export function exchangeWith(items: readonly TimelineItem[], node: string, limit = 24): ExchangeMessage[] {
  const results = resultsOf(items);
  const pendingSends: string[] = [];
  const callOf = new Map<string, string>();
  const messages: ExchangeMessage[] = [];
  const replied = new Set<string>();
  for (const item of items) {
    const event = item.event;
    if (event?.kind === "tool_call" && event.name === "agent_send") pendingSends.push(event.callId);
    if (event?.kind !== "agent_message") continue;
    const reply = isReply(event);
    if (event.direction === "out" && !reply) {
      const call = pendingSends.shift();
      if (call) callOf.set(event.messageId, call);
    }
    if (`${event.peer.kind}:${event.peer.id}` !== node) continue;
    if (reply) replied.add(baseId(event.messageId));
    messages.push({
      key: item.key,
      messageId: baseId(event.messageId),
      at: item.at,
      direction: event.direction,
      text: event.text,
      reply,
      ...(event.wait && !reply ? { answer: "waiting" as const } : {}),
    });
  }
  for (const message of messages) {
    if (message.answer === undefined) continue;
    if (message.direction === "in") {
      message.answer = replied.has(message.messageId) ? "answered" : "waiting";
      continue;
    }
    const call = callOf.get(message.messageId);
    message.answer = replied.has(message.messageId)
      ? "answered"
      : call !== undefined && results.has(call)
        ? "none"
        : "waiting";
  }
  return messages.slice(-limit);
}

/** What an agent did with one message it got: its steps, oldest first. */
export interface MessageWork {
  steps: FollowStep[];
  /** Earlier steps left out to keep the list short. */
  hidden: number;
  /** It moved on: it answered, or another message or the user came next. Else it may still be on it. */
  ended: boolean;
}

/**
 * The steps the agent whose thread `items` is took on the message `messageId`: from its arrival up to the
 * answer going back, or to the next message or word from the user. Answers are left out once the reply
 * carries them. Undefined when the thread does not hold the message (not loaded yet, or another agent's).
 */
export function workOn(
  items: readonly TimelineItem[],
  messageId: string,
  limit = 12,
): MessageWork | undefined {
  const start = items.findIndex(
    (item) =>
      item.event?.kind === "agent_message" &&
      item.event.direction === "in" &&
      item.event.messageId === messageId,
  );
  if (start < 0) return undefined;
  const results = resultsOf(items);
  const steps: FollowStep[] = [];
  let ended = false;
  let replied = false;
  for (const item of items.slice(start + 1)) {
    const event = item.event;
    if (event?.kind === "agent_message" && event.messageId === `${messageId}:reply`) {
      ended = true;
      replied = true;
      break;
    }
    if (event?.kind === "agent_message" && event.direction === "in" && !isReply(event)) {
      ended = true;
      break;
    }
    if (item.role === "user" && !isDelivery(item)) {
      ended = true;
      break;
    }
    const step = stepOf(item, results);
    if (step) steps.push(step);
  }
  const kept = replied ? steps.filter((step) => step.kind !== "answer") : steps;
  return { steps: kept.slice(-limit), hidden: Math.max(0, kept.length - limit), ended };
}
