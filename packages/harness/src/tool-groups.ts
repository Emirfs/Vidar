/**
 * Tools on demand (ADR 0028, M0b): the schemas of every tool cost tokens on every call, so a session can
 * start with its core tools and the groups its context implies, and load the others when the agent asks
 * (`load_tools`). A loaded group stays for the session, so the cached prefix changes once per group.
 */
import type { Message } from "@vidar/llm";
import { ToolError } from "./paths.ts";
import { type HarnessTool, stringArg } from "./tools.ts";

export type ToolGroupName =
  | "devices"
  | "field"
  | "jira"
  | "agents"
  | "bot"
  | "peers"
  | "cad"
  | "pcb"
  | "ui"
  | "vidar";

export interface ToolGroup {
  name: ToolGroupName;
  /** One line: what the group reaches, for the catalog in `load_tools`. */
  summary: string;
  tools: readonly HarnessTool[];
  /** The group's prompt rules, part of the system prompt while it is loaded. */
  rules: readonly string[];
}

/** Groups the conversation used already (a restored session): their tools' calls are in its history. */
export function groupsUsed(messages: readonly Message[], groups: readonly ToolGroup[]): ToolGroupName[] {
  const called = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) {
      if (block.type !== "toolCall") continue;
      called.add(block.name);
      if (block.name === LOAD_TOOLS && typeof block.arguments.group === "string")
        called.add(`#${block.arguments.group}`);
    }
  }
  return groups
    .filter(
      (group) => called.has(`#${group.name}`) || group.tools.some((tool) => called.has(tool.definition.name)),
    )
    .map((group) => group.name);
}

export const LOAD_TOOLS = "load_tools";

/**
 * The tool that loads a group. `offered` are the groups this session may load (its catalog never changes,
 * so this tool's schema stays the same); `load` adds one and says whether it was new.
 */
export function loadToolsTool(
  offered: readonly ToolGroup[],
  load: (name: ToolGroupName) => boolean,
): HarnessTool {
  const names = offered.map((group) => group.name);
  return {
    definition: {
      name: LOAD_TOOLS,
      description: [
        "Load a group of tools that is not loaded yet; its tools can be called from your next message on and stay for the session. Load only what the request needs. Groups:",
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
    // Only the agent's own tool list changes.
    tier: "read",
    async prepare(args) {
      const name = stringArg(args, "group") as ToolGroupName;
      const group = offered.find((candidate) => candidate.name === name);
      if (group === undefined) throw new ToolError(`Unknown group. Groups: ${names.join(", ")}.`);
      return {
        summary: `load the ${name} tools`,
        async run() {
          const added = load(name);
          const list = group.tools.map((tool) => tool.definition.name).join(", ");
          return {
            ok: true,
            output: added ? `Loaded ${name}: ${list}.` : `${name} was loaded already: ${list}.`,
          };
        },
      };
    },
  };
}
