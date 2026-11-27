/**
 * The Agents canvas (ADR 0021): every agent the owner has at work, as nodes, and what passes between them,
 * as edges. Device agents, chats and runs that are working or worked lately, and their helpers; messages
 * between agents (`agent_message`), a conversation's calls to a device, a helper's parent.
 */
import { z } from "zod";

export const AgentNodeKind = z.enum(["chat", "run", "device", "bot", "helper"]);
export type AgentNodeKind = z.infer<typeof AgentNodeKind>;

export const AgentNode = z.object({
  /** `chat:<id>`, `run:<id>`, `device:<id>`, `bot:<id>` or `helper:<parent node>:<name>`. */
  id: z.string(),
  kind: AgentNodeKind,
  title: z.string(),
  /** listening, thinking, acting, working, waiting, idle, done, failed, paused, slowed, off… */
  status: z.string(),
  /** A helper's conversation; a bot's lead. */
  parent: z.string().optional(),
  /** For chats and device agents: the chat to open; for runs: the run. */
  open: z.object({ kind: z.enum(["chat", "run"]), id: z.string() }).optional(),
  /** What it is doing, in a few words (a goal, the step in progress). */
  detail: z.string().optional(),
  updatedAt: z.iso.datetime().optional(),
});
export type AgentNode = z.infer<typeof AgentNode>;

export const AgentEdge = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  /** message: `agent_send` · device: a device tool call · helper: a helper of its conversation · team: a bot and its lead. */
  kind: z.enum(["message", "device", "helper", "team"]),
  at: z.iso.datetime(),
  /** The message, or the command sent to the device. */
  text: z.string().optional(),
});
export type AgentEdge = z.infer<typeof AgentEdge>;

export const AgentGraph = z.object({ nodes: z.array(AgentNode), edges: z.array(AgentEdge) });
export type AgentGraph = z.infer<typeof AgentGraph>;

/** How many recent edges the canvas gets. */
export const AGENT_GRAPH_EDGES = 100;

/**
 * Live text of a chat's or run's agent as the model writes it, not stored: its thinking, or its answer.
 * Sent to the clients that may see the conversation. The stored form is the `thinking` event and the answer.
 */
export const AgentStreamMessage = z.object({
  type: z.literal("agent_stream"),
  target: z.object({ kind: z.enum(["chat", "run"]), id: z.string() }),
  stream: z.enum(["thinking", "text"]),
  text: z.string(),
});
export type AgentStreamMessage = z.infer<typeof AgentStreamMessage>;
