/**
 * Agents writing to agents (ADR 0021): a chat, a run or a device's agent can list the owner's other
 * agents, read what one said lately, and send one a message, optionally waiting for its answer. The
 * receiver works under its own approval mode, so sending needs no approval here; every message is stored
 * in both conversations (`agent_message`) and drawn on the Agents canvas.
 */
import { AGENT_HOPS } from "@cockpit/protocol";
import { ToolError } from "./paths.ts";
import { type HarnessTool, optionalPositiveInt, stringArg } from "./tools.ts";

export interface AgentListing {
  /** `chat:<id>`, `run:<id>`, `device:<id>` or `bot:<id>`. */
  id: string;
  kind: "chat" | "run" | "device" | "bot";
  title: string;
  /** working, idle, listening, … */
  status: string;
  /** What it is for or doing, in a few words (a device agent's goal). */
  detail?: string;
}

/** What the service offers a session: the other agents, and a way to reach them. */
export interface AgentAccess {
  /** Every agent this session may write to, itself left out. */
  list(): AgentListing[];
  /**
   * Delivers `text` to an agent; with `wait`, resolves with its answer once its turn ends. Rejects with a
   * message for the model (unknown agent, the chain is too long, the agent stopped).
   */
  send(to: string, text: string, wait: boolean, signal: AbortSignal): Promise<string | undefined>;
  /** The agent's last messages, oldest first, as plain lines. */
  read(to: string, last: number): Promise<string>;
}

/** Finds an agent by id, or by its title or a device's name when that is unambiguous. */
function resolveAgent(access: AgentAccess, asked: string): AgentListing {
  const all = access.list();
  const exact = all.find((agent) => agent.id === asked);
  if (exact) return exact;
  const key = asked.trim().toLocaleLowerCase();
  const named = all.filter((agent) => agent.title.toLocaleLowerCase().includes(key));
  if (named.length === 1) return named[0] as AgentListing;
  const list = all.map((agent) => `${agent.id} (${agent.title})`).join(", ") || "none";
  throw new ToolError(
    named.length > 1
      ? `"${asked}" matches more than one agent; use its id: ${named.map((a) => a.id).join(", ")}.`
      : `No agent called "${asked}". Agents: ${list}.`,
  );
}

export function agentTools(access: AgentAccess): HarnessTool[] {
  const list: HarnessTool = {
    definition: {
      name: "agent_list",
      description:
        "List the user's other agents you can write to: chats, runs, the ESP devices' own agents (a device's agent knows that board, keeps its notebook and works on its own) and the bots (named teammates with a job, reached as @handle). Each has an id, title and status.",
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
        "Send a message to another agent (see agent_list): a chat, a run or a device's agent. It works on it with its own tools and approval mode. " +
        "Hand long or state-changing work on a device to that device's agent instead of doing it yourself. " +
        `With wait: true you get its answer when its turn ends; otherwise it works on while you go on. A chain of messages between agents stops after ${AGENT_HOPS}.`,
      parameters: {
        type: "object",
        properties: {
          to: {
            type: "string",
            description: "The agent's id (chat:…, run:…, device:…, bot:…), or @handle for a bot.",
          },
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
        summary: `${wait ? "Ask" : "Tell"} ${target.title}: ${message.slice(0, 200)}`,
        run: async () => {
          try {
            const answer = await access.send(target.id, message, wait, signal);
            return {
              ok: true,
              output: wait
                ? `Answer from ${target.title}:\n\n${answer?.trim() || "(it answered nothing)"}`
                : `Sent to ${target.title}; it works on it now.`,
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
          to: { type: "string", description: "The agent's id or name." },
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
        summary: `Read ${target.title}`,
        run: async () => ({ ok: true, output: await access.read(target.id, last) }),
      };
    },
  };

  return [list, send, read];
}

/** What the system prompt says once agents can reach each other. */
export const AGENT_RULES = [
  '- agent_list, agent_send and agent_read reach the user\'s other agents. A message from another agent arrives as "[Message from …]": answer it in your reply, which goes back to the sender when it waits.',
];
