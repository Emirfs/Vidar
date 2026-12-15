/**
 * Agents writing to agents (ADR 0021): a chat, a run or a device's agent can list the owner's other
 * agents by their handles, read what one said lately, and send one a message, optionally waiting for its
 * answer. The receiver works under its own approval mode, so sending needs no approval here; every message
 * is stored in both conversations (`agent_message`), kept in the pair's thread on the Conversations page and
 * drawn on the Agents canvas. A loop guard holds a pair that writes too fast or too long without the user.
 */
import { TALK_PAIR_PER_MINUTE, TALK_WITHOUT_OWNER, type TalkAgent } from "@vidar/protocol";
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalPositiveInt, stringArg } from "./tools.ts";

/** An agent this session may write to, with what it is for or doing in a few words (a goal, a job). */
export interface AgentListing extends TalkAgent {
  detail?: string;
}

/** What the service offers a session: the other agents, and a way to reach them. */
export interface AgentAccess {
  /** Every agent this session may write to, itself left out. */
  list(): AgentListing[];
  /**
   * Delivers `text` to an agent (its id); with `wait`, resolves with its answer once its turn ends, or with
   * the message it writes back. Rejects with a message for the model (unknown agent, held by the loop guard,
   * the agent stopped).
   */
  send(to: string, text: string, wait: boolean, signal: AbortSignal): Promise<string | undefined>;
  /** The agent's last messages, oldest first, as plain lines. */
  read(to: string, last: number): Promise<string>;
}

/** Finds an agent by its handle (a leading @ is fine), its id, or its title when that is unambiguous. */
function resolveAgent(access: AgentAccess, asked: string): AgentListing {
  const all = access.list();
  const name = asked.trim().replace(/^@/, "");
  const lower = name.toLocaleLowerCase();
  const exact =
    all.find((agent) => agent.handle === lower) ??
    all.find((agent) => agent.id === name) ??
    all.find((agent) => agent.title.toLocaleLowerCase() === lower);
  if (exact) return exact;
  const named = all.filter((agent) => agent.title.toLocaleLowerCase().includes(lower));
  if (named.length === 1) return named[0] as AgentListing;
  const list = all.map((agent) => `${agent.handle} (${agent.title})`).join(", ") || "none";
  throw new ToolError(
    named.length > 1
      ? `"${asked}" matches more than one agent; use its handle: ${named.map((a) => a.handle).join(", ")}.`
      : `No agent called "${asked}". Agents: ${list}.`,
  );
}

export function agentTools(access: AgentAccess): HarnessTool[] {
  const list: HarnessTool = {
    definition: {
      name: "agent_list",
      description:
        "List the user's other agents you can write to, each with the handle you write to: chats and runs that worked this week, the ESP devices' own agents (a device's agent knows that board, keeps its notebook and works on its own) and the bots (named teammates with a job). Each has a handle, title, engine, status, and whether it can write back (Claude Code and omp runs only receive).",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    tier: "read",
    async prepare() {
      return {
        summary: "List agents",
        run: async () => ({ ok: true, output: JSON.stringify(access.list()) }),
      };
    },
  };

  const send: HarnessTool = {
    definition: {
      name: "agent_send",
      description:
        "Send a message to another agent (see agent_list) by its handle: a chat, a run, a bot or a device's agent. It gets it once its current turn ends and works on it with its own tools and approval mode. " +
        "Hand long or state-changing work on a device to that device's agent instead of doing it yourself. " +
        `With wait: true you get its answer when its turn ends; otherwise you go on while it works. Two agents may exchange at most ${TALK_PAIR_PER_MINUTE} messages a minute and ${TALK_WITHOUT_OWNER} without the user; past that the user decides whether they go on.`,
      parameters: {
        type: "object",
        properties: {
          to: { type: "string", description: "The agent's handle, as agent_list shows it (no @ needed)." },
          message: { type: "string", description: "What you want from it, with everything it needs." },
          wait: { type: "boolean", description: "Wait for its answer (default false)." },
        },
        required: ["to", "message"],
        additionalProperties: false,
      },
    },
    // The receiver applies its own approval mode to what it does.
    tier: "read",
    async prepare(args, { signal }) {
      const target = resolveAgent(access, stringArg(args, "to"));
      const message = stringArg(args, "message").trim();
      if (message === "") throw new ToolError("message is empty.");
      const wait = args.wait === true;
      return {
        summary: `${wait ? "Ask" : "Tell"} ${target.handle}: ${message.slice(0, 200)}`,
        run: async () => {
          try {
            const answer = await access.send(target.id, message, wait, signal);
            return {
              ok: true,
              output: wait
                ? `Answer from ${target.handle}:\n\n${answer?.trim() || "(it answered nothing)"}`
                : `Sent to ${target.handle}; it reads it once its current turn ends.`,
            };
          } catch (error) {
            throw new ToolError(error instanceof Error ? error.message : String(error));
          }
        },
      };
    },
  };

  const read: HarnessTool = {
    definition: {
      name: "agent_read",
      description: "Read the last messages of another agent's conversation (see agent_list), oldest first.",
      parameters: {
        type: "object",
        properties: {
          to: { type: "string", description: "The agent's handle." },
          last: { type: "integer", description: "How many messages (default 20)." },
        },
        required: ["to"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const target = resolveAgent(access, stringArg(args, "to"));
      const last = Math.min(200, optionalPositiveInt(args, "last") ?? 20);
      return {
        summary: `Read ${target.handle}`,
        run: async () => ({ ok: true, output: await access.read(target.id, last) }),
      };
    },
  };

  return [list, send, read];
}

/** What the system prompt says once agents can reach each other. */
export const AGENT_RULES = [
  '- agent_list, agent_send and agent_read reach the user\'s other agents by handle. Another agent\'s message arrives as "[vidar] @name (engine) says: …": answer it only when it asks for something, with agent_send to its handle (when it waits, your reply is the answer); no thanks or acknowledgements. "[vidar] The owner says …" is the user. A send refused with "Held: …" waits for the user: do not retry it.',
];
