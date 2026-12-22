/**
 * Vidar's own tools for an agent that does not run in Vidar's loop (ADR 0067): a Claude Code or omp session
 * reaches the boards, the other agents, the memory, Jira and a bot's cards through the service's MCP server.
 * The tools are the ones Vidar's own agent calls (`deviceTools`, `agentTools`, `memoryTool`, `jiraTools`,
 * `botTools`), with their rules, so a tool behaves the same whichever engine calls it.
 *
 * What differs is who approves. In Vidar's loop a change waits for the owner by the session's approval mode.
 * Here the calling engine asks its own user before it calls a tool, so a call runs once it arrives. Two things
 * still hold: a call a tool refuses is refused, and a call that waits for the owner in every mode (a bot told
 * to ask first, Jira set to ask) is refused with the reason, because nothing here can show the owner an
 * approval. No tool is marked read-only for the caller: a tool's tier says when Vidar's loop asks, not that a
 * call changes nothing (`agent_send` starts another agent's turn, `memory` both recalls and retains).
 */
import type { JsonObject } from "@vidar/llm";
import { AGENT_RULES, type AgentAccess, agentTools } from "./agents.ts";
import { BOT_RULES, type BotAccess, botTools } from "./bots.ts";
import { DEVICE_RULES, type DeviceAccess, deviceTools } from "./devices.ts";
import { JIRA_RULES, type JiraAccess, jiraTools } from "./jira.ts";
import { memoryTool } from "./memory.ts";
import { MEMORY_RULE } from "./prompt.ts";
import { askingFirst, type HarnessTool, type ToolArgs, type ToolOutcome } from "./tools.ts";
import type { MemoryAccess } from "./turn.ts";

/** What the service offers one caller; a part left out is a group of tools the caller does not get. */
export interface ServedAccess {
  devices?: DeviceAccess;
  agents?: AgentAccess;
  /** The caller is nobody the other agents could answer: it lists and reads them, and cannot write to them. */
  agentsReadOnly?: boolean;
  memory?: MemoryAccess;
  jira?: JiraAccess;
  bot?: BotAccess;
}

export interface ServedTool {
  name: string;
  description: string;
  /** The JSON Schema of its arguments. */
  parameters: JsonObject;
  /** Runs one call; never rejects: a call that cannot work comes back as a failed outcome with the reason. */
  call(args: ToolArgs, context: { root: string; signal: AbortSignal }): Promise<ToolOutcome>;
}

export interface ServedTools {
  tools: ServedTool[];
  /** How the tools are meant to be used, in the words the system prompt of Vidar's own agent uses. */
  rules: string[];
}

const NEEDS_OWNER =
  "This call waits for the owner's approval in Vidar, and a call from outside Vidar cannot ask for it. Tell the owner what you wanted to do and why.";

function served(tool: HarnessTool): ServedTool {
  return {
    name: tool.definition.name,
    description: tool.definition.description,
    parameters: tool.definition.parameters,
    async call(args, { root, signal }) {
      try {
        const prepared = await tool.prepare(args, {
          root,
          signal,
          // No checkpoints outside a session: these tools change boards, cards and issues, not project files.
          beforeWrite: async () => {},
          callId: crypto.randomUUID(),
        });
        if (prepared.refusal !== undefined) return { ok: false, output: prepared.refusal };
        if (prepared.alwaysAsk) return { ok: false, output: NEEDS_OWNER };
        return await prepared.run();
      } catch (error) {
        return { ok: false, output: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

export function servedTools(access: ServedAccess): ServedTools {
  const tools: HarnessTool[] = [];
  const rules: string[] = [];
  if (access.devices) {
    tools.push(...askingFirst(deviceTools(access.devices), access.devices.ask?.bind(access.devices)));
    rules.push(...DEVICE_RULES);
  }
  if (access.agents) {
    const all = agentTools(access.agents);
    tools.push(
      ...(access.agentsReadOnly ? all.filter((tool) => tool.definition.name !== "agent_send") : all),
    );
    rules.push(
      ...(access.agentsReadOnly
        ? ["- agent_list and agent_read show the user's other agents and what each said lately."]
        : AGENT_RULES),
    );
  }
  if (access.memory) {
    tools.push(memoryTool(access.memory));
    rules.push(MEMORY_RULE);
  }
  if (access.jira) {
    tools.push(...jiraTools(access.jira));
    rules.push(...JIRA_RULES);
  }
  if (access.bot) {
    tools.push(...botTools(access.bot));
    rules.push(...BOT_RULES);
  }
  return { tools: tools.map(served), rules };
}
