/**
 * F10: agent profiles and the agent's persistent memory, as clients see them.
 */
import { z } from "zod";
import { ApprovalMode, ThinkingEffort } from "./chats.ts";
import { request } from "./request.ts";

const ModelRef = z.string().regex(/^[^/\s]+\/\S+$/);

/**
 * A Markdown file with front matter in `<folder>/.vidar/agents/` (project) or `~/.vidar/agents/`
 * (user); a project profile hides a user profile of the same name.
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
  /** A second model that reviews the agent's file changes and commands before they run. */
  advisor: ModelRef.optional(),
  /** A cheaper model the turn hands over to at its first file change. */
  prewalk: ModelRef.optional(),
  /**
   * Model slots (protocol 118): the model for the work the loop does beside the agent's own calls. Absent:
   * that work runs on the turn's model, as before. `helpers`: the agents the `task` tool starts (they begin
   * with an empty context, so no prompt cache is lost); `summarizer`: the summary that replaces older
   * messages; `reviewer`: the completion review (before it fell back on `advisor`, then the turn's model).
   */
  helpers: ModelRef.optional(),
  summarizer: ModelRef.optional(),
  reviewer: ModelRef.optional(),
});
export type AgentProfileView = z.infer<typeof AgentProfileView>;

/** A profile with its body: the extra instructions the agent gets while it is in use. */
export const AgentProfileDetail = AgentProfileView.extend({ instructions: z.string() });
export type AgentProfileDetail = z.infer<typeof AgentProfileDetail>;

/** Answered with `agent_profiles` to this client only: the profiles a chat or run in `cwd` can use. */
export const AgentProfilesList = request("agent_profiles_list", { cwd: z.string().min(1).optional() });
export const AgentProfilesMessage = z.object({
  type: z.literal("agent_profiles"),
  /** The folder asked for, canonical; home when none was given. */
  cwd: z.string(),
  profiles: z.array(AgentProfileDetail),
  /** Files that could not be read as profiles, with why, so the user can fix them. */
  problems: z.array(z.object({ path: z.string(), error: z.string() })),
  /** Every tool name a profile's `tools` may list. */
  tools: z.array(z.string()),
});

/** Where a profile's file lives: the user's agents folder, or a folder's own. */
export const AgentProfileScope = z.enum(["user", "project"]);
export type AgentProfileScope = z.infer<typeof AgentProfileScope>;

/** What the in-app editor sends: a profile's settings and instructions; the service decides the file. */
export const AgentProfileSettings = AgentProfileView.omit({ source: true, path: true }).extend({
  instructions: z.string().max(60_000),
});
export type AgentProfileSettings = z.infer<typeof AgentProfileSettings>;

/**
 * Writes a profile's file (owner only: files on the service's computer). `cwd` names the folder of a
 * `project` profile; `originalName` is the profile being edited, which may be renamed. Answered, besides
 * the ack, with a fresh `agent_profiles` for that folder (home for `user`).
 */
export const AgentProfileSave = request("agent_profile_save", {
  scope: AgentProfileScope,
  cwd: z.string().min(1).optional(),
  originalName: z.string().min(1).max(80).optional(),
  profile: AgentProfileSettings,
});
/** Removes a profile's file (owner only); answered like `agent_profile_save`. */
export const AgentProfileDelete = request("agent_profile_delete", {
  scope: AgentProfileScope,
  cwd: z.string().min(1).optional(),
  name: z.string().min(1).max(80),
});

/** What the agent chose to remember across sessions, kept per user. */
export const MemoryView = z.object({
  id: z.string(),
  text: z.string(),
  tags: z.array(z.string()),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** Card fields (ADR 0028). */
  kind: z.string().optional(),
  pinned: z.boolean().optional(),
  source: z.string().optional(),
  uses: z.number().int().nonnegative().optional(),
  supersededBy: z.string().optional(),
  distilled: z.boolean().optional(),
});
export type MemoryView = z.infer<typeof MemoryView>;

export const MemoryDelete = request("memory_delete", { memoryId: z.string() });
/** Forgets every memory of the caller. */
export const MemoryClear = request("memory_clear", {});

/** One automatic or manual change to the user's memory, for the timeline (ADR 0028, M3). */
export const MemoryChange = z.object({
  id: z.string(),
  at: z.iso.datetime(),
  action: z.enum(["created", "updated", "replaced", "deleted"]),
  memoryId: z.string(),
  /** The card's text after the change (before it, for a deletion). */
  text: z.string(),
  /** Who changed it: the session (`chat:<id>`, `run:<id>`), `you`, or the distillation's session. */
  source: z.string().optional(),
  distilled: z.boolean().optional(),
  undone: z.boolean().optional(),
});
export type MemoryChange = z.infer<typeof MemoryChange>;
/** Puts the memory back as it was before one change. */
export const MemoryUndo = request("memory_undo", { changeId: z.string() });
