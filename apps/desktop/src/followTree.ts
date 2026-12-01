/**
 * Who a conversation is talking to, worked out from the `agent_message` events of its thread and of the
 * threads it reaches (ADR 0021, 0022), for the Agents panel (`AgentFollow.tsx`). Agents that
 * are related sit under one heading: a bot under its lead, an agent under the one that wrote to it first.
 * Pure: the panel hands in each conversation's timeline, this file never loads anything.
 */
import type { RunEvent } from "@cockpit/protocol";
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

/** One step of an agent's thread as the panel lists it. */
export interface FollowStep {
  key: string;
  at: string;
  kind: "tool" | "answer" | "message" | "thinking" | "error" | "wake" | "told";
  /** The tool's name, or who a message went to or came from. */
  label?: string;
  text: string;
  /** For a tool call: true or false once its result is in. */
  ok?: boolean;
}

const short = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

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
 * The delivery of another agent's message (`[Message from …]`, after a wake's `[Message] ` for a bot or a
 * device agent, and that wake itself): the `←` line says it already.
 */
const DELIVERY = /^(?:\[[^\]]*\] )?\[Message from /;
const isDelivery = (item: TimelineItem) =>
  (item.role === "user" && DELIVERY.test(item.text ?? "")) ||
  (item.event?.kind === "wake" && item.event.trigger === "agent");

/** The last `limit` steps of a thread, oldest first: calls with their outcome, answers, messages, thoughts. */
export function latestSteps(items: readonly TimelineItem[], limit = 8): FollowStep[] {
  const results = new Map<string, boolean>();
  for (const item of items)
    if (item.event?.kind === "tool_result") results.set(item.event.callId, item.event.ok);
  const steps: FollowStep[] = [];
  for (let index = items.length - 1; index >= 0 && steps.length < limit; index--) {
    const item = items[index] as TimelineItem;
    const { event } = item;
    const base = { key: item.key, at: item.at };
    if (isDelivery(item)) continue;
    if (item.role === "assistant" && item.text)
      steps.push({ ...base, kind: "answer", text: short(item.text, 400) });
    else if (item.role === "user" && item.text)
      steps.push({ ...base, kind: "told", text: short(item.text, 200) });
    else if (item.role === "error" && item.text)
      steps.push({ ...base, kind: "error", text: short(item.text, 200) });
    else if (event?.kind === "tool_call" && event.name !== "agent_send") {
      const ok = results.get(event.callId);
      steps.push({
        ...base,
        kind: "tool",
        label: event.name,
        text: callLine(event.input),
        ...(ok === undefined ? {} : { ok }),
      });
    } else if (event?.kind === "agent_message")
      steps.push({
        ...base,
        kind: "message",
        label: `${event.direction === "out" ? "→" : "←"} ${event.peer.title}`,
        text: short(event.text, 300),
      });
    else if (event?.kind === "thinking")
      steps.push({ ...base, kind: "thinking", text: short(event.text, 200) });
    else if (event?.kind === "wake") steps.push({ ...base, kind: "wake", text: short(event.text, 200) });
    else if (event?.kind === "error") steps.push({ ...base, kind: "error", text: short(event.message, 200) });
  }
  return steps.reverse();
}
