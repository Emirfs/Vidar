/**
 * Tools on demand (ADR 0028, M0b): the schemas of every tool cost tokens on every call, so a session declares
 * its core tools and the groups its context implies, and keeps the other groups mounted: callable, but not in
 * the request's tool list. `load_tools` shows a mounted group's rules and schemas as a tool result, and
 * `call_tool` runs one of its tools. The tool list and the system prompt therefore never change during a
 * session, which keeps the provider's prompt cache: changing either rewrites the whole cached conversation,
 * which costs far more than the schemas it saved (omp mounts its rarely-used tools as commands for the same
 * reason).
 */
import type { Message, ToolCall } from "@vidar/llm";
import { ToolError } from "./paths.ts";
import { type HarnessTool, stringArg } from "./tools.ts";

export type ToolGroupName =
  | "devices"
  | "field"
  | "jira"
  | "mail"
  | "github"
  | "agents"
  | "bot"
  | "tester"
  | "peers"
  | "cad"
  | "pcb"
  | "ui"
  | "vidar"
  /** An MCP server the owner allowed (mcp.ts, ADR 0051). */
  | `mcp_${string}`;

export interface ToolGroup {
  name: ToolGroupName;
  /** One line: what the group reaches, for the catalog in `load_tools`. */
  summary: string;
  tools: readonly HarnessTool[];
  /** The group's prompt rules: in the system prompt when the group is declared, in `load_tools` when mounted. */
  rules: readonly string[];
}

/**
 * Groups whose tools the conversation called by their own names (a restored session from before tools were
 * mounted): they are declared from its first call, so its history matches its tool list.
 */
export function groupsUsed(messages: readonly Message[], groups: readonly ToolGroup[]): ToolGroupName[] {
  const called = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) if (block.type === "toolCall") called.add(block.name);
  }
  return groups
    .filter((group) => group.tools.some((tool) => called.has(tool.definition.name)))
    .map((group) => group.name);
}

export const LOAD_TOOLS = "load_tools";
export const CALL_TOOL = "call_tool";

/** A group's rules and tool schemas as `load_tools` shows them. */
function describeGroup(group: ToolGroup): string {
  return [
    `# ${group.name} tools`,
    ...(group.rules.length > 0 ? ["", ...group.rules] : []),
    "",
    `Run them with ${CALL_TOOL}: {"tool": "<name>", "arguments": {…}}, the arguments as each schema below says.`,
    ...group.tools.map(
      (tool) =>
        `\n## ${tool.definition.name}\n${tool.definition.description}\nArguments (JSON schema): ${JSON.stringify(tool.definition.parameters)}`,
    ),
  ].join("\n");
}

/** The tool that shows a mounted group. `offered` never changes during a session, so neither does its schema. */
export function loadToolsTool(offered: readonly ToolGroup[]): HarnessTool {
  const names = offered.map((group) => group.name);
  return {
    definition: {
      name: LOAD_TOOLS,
      description: [
        `Show a group of tools that is not in your tool list: its rules and the schemas of its tools, which you then run with ${CALL_TOOL}. Load only what the request needs; a group's description stays in this conversation, so load it again only when it is no longer there. Groups:`,
        ...offered.map(
          (group) =>
            `- ${group.name}: ${group.summary} (${group.tools.map((tool) => tool.definition.name).join(", ")})`,
        ),
      ].join("\n"),
      parameters: {
        type: "object",
        properties: { group: { type: "string", enum: names } },
        required: ["group"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const name = stringArg(args, "group");
      const group = offered.find((candidate) => candidate.name === name);
      if (group === undefined) throw new ToolError(`Unknown group. Groups: ${names.join(", ")}.`);
      return {
        summary: `show the ${name} tools`,
        run: async () => ({ ok: true, output: describeGroup(group) }),
      };
    },
  };
}

/**
 * The tool that runs a mounted tool. The loop unwraps a valid call before anything looks at it (`unwrapCall`),
 * so approvals, the advisor, the timeline and the result all see the tool it names; this tool's own `prepare`
 * only answers calls that name no known tool.
 */
export function callToolTool(offered: readonly ToolGroup[]): HarnessTool {
  const names = offered.flatMap((group) => group.tools.map((tool) => tool.definition.name));
  return {
    definition: {
      name: CALL_TOOL,
      description: `Run a tool of a group that ${LOAD_TOOLS} showed you, with the arguments its schema asks for.`,
      parameters: {
        type: "object",
        properties: {
          tool: { type: "string", enum: names },
          arguments: { type: "object", description: "The tool's arguments." },
        },
        required: ["tool"],
        additionalProperties: false,
      },
    },
    tier: "read",
    async prepare(args) {
      const tool = typeof args.tool === "string" ? args.tool : "";
      throw new ToolError(
        `${tool === "" ? "Name a tool" : `"${tool}" is not a tool you can run`}. Tools: ${names.join(", ")}. Call ${LOAD_TOOLS} first to see a group's schemas.`,
      );
    },
  };
}

/**
 * A `call_tool` call as the call of the tool it names, with the same id, when `known` knows that tool; any
 * other call as it is.
 */
export function unwrapCall(call: ToolCall, known: (name: string) => boolean): ToolCall {
  if (call.name !== CALL_TOOL) return call;
  const { tool, arguments: inner } = call.arguments as { tool?: unknown; arguments?: unknown };
  if (typeof tool !== "string" || tool === CALL_TOOL || !known(tool)) return call;
  const args = typeof inner === "object" && inner !== null && !Array.isArray(inner) ? inner : {};
  return { ...call, name: tool, arguments: args as ToolCall["arguments"] };
}
