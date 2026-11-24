/**
 * F10: agent profiles and the agent's persistent memory, as clients see them.
 */
import { z } from "zod";
import { ApprovalMode, ThinkingEffort } from "./chats.ts";
import { request } from "./request.ts";

const ModelRef = z.string().regex(/^[^/\s]+\/\S+$/);

/**
 * A Markdown file with front matter in `<folder>/.cockpit/agents/` (project) or `~/.cockpit/agents/`
 * (user); a project profile hides a user profile of the same name. Only its settings travel; the body (the
 * extra instructions) stays on the service.
 */
export const AgentProfileView = z.object({
  name: z.string().min(1).max(80),
  description: z.string().optional(),
  source: z.enum(["project", "user"]),
  path: z.string(),
  model: ModelRef.optional(),
  approvals: ApprovalMode.optional(),
  thinking: ThinkingEffort.optional(),
  /** Tool names the profile allows; all tools when absent. */
  tools: z.array(z.string()).optional(),
  /** Model calls one turn may make. */
  maxCalls: z.number().int().positive().optional(),
  /** A second model that reviews the agent's file changes and commands before they run. */
  advisor: ModelRef.optional(),
  /** A cheaper model the turn hands over to at its first file change. */
  prewalk: ModelRef.optional(),
});
export type AgentProfileView = z.infer<typeof AgentProfileView>;

/** Answered with `agent_profiles` to this client only: the profiles a chat or run in `cwd` can use. */
export const AgentProfilesList = request("agent_profiles_list", { cwd: z.string().min(1).optional() });
export const AgentProfilesMessage = z.object({
  type: z.literal("agent_profiles"),
  /** The folder asked for, canonical; home when none was given. */
  cwd: z.string(),
  profiles: z.array(AgentProfileView),
  /** Files that could not be read as profiles, with why, so the user can fix them. */
  problems: z.array(z.object({ path: z.string(), error: z.string() })),
});

/** What the agent chose to remember across sessions, kept per user. */
export const MemoryView = z.object({
  id: z.string(),
  text: z.string(),
  tags: z.array(z.string()),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type MemoryView = z.infer<typeof MemoryView>;

export const MemoryDelete = request("memory_delete", { memoryId: z.string() });
/** Forgets every memory of the caller. */
export const MemoryClear = request("memory_clear", {});
