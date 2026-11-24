/**
 * What shapes one turn of the agent loop beyond the user's text (F10): the approval mode and thinking the
 * user chose, an agent profile, the advisor, and the agent's persistent memory. The service builds these;
 * the loop (`engine.ts`) only applies them.
 */
import type { Llm, Message, ToolCall } from "@cockpit/llm";
import type { AgentProfileView, ApprovalMode, ThinkingEffort } from "@cockpit/protocol";

/** A profile read from disk (`profiles.ts`): its settings plus the instructions in its body. */
export interface AgentProfile extends AgentProfileView {
  /** The Markdown body, added to the system prompt while the profile is in use. */
  instructions: string;
}

/** One turn's controls. A message without them runs as `always-ask` with the model's default thinking. */
export interface TurnControls {
  approvals: ApprovalMode;
  thinking?: ThinkingEffort;
  /**
   * Applied for this turn: its instructions join the system prompt, `model` replaces the session's model,
   * `tools` filters the tool list, `maxCalls` caps the turn, `advisor` and `prewalk` switch those on. The
   * profile's `approvals`/`thinking` are defaults the service already folded into the fields above.
   */
  profile?: AgentProfile;
}

/** One remembered fact. */
export interface MemoryItem {
  id: string;
  text: string;
  tags: string[];
  updatedAt: string;
}

/** The user's persistent memory, given to the agent through the `memory` tool (`memory.ts`). */
export interface MemoryAccess {
  /** The best matches for `query`, most relevant first. */
  recall(query: string, limit: number): Promise<MemoryItem[]>;
  /** Stores a fact; a near-identical one is updated instead of duplicated. */
  retain(text: string, tags: string[]): Promise<MemoryItem>;
  /** Unknown ids are ignored. */
  forget(id: string): Promise<void>;
  /** Everything remembered, newest change first, for consolidating (`reflect`). */
  all(): Promise<MemoryItem[]>;
}

export type AdviceLevel = "nit" | "concern" | "blocker";

export interface Advice {
  level: AdviceLevel;
  text: string;
  /** The pending tool call it is about, when it names one. */
  callId?: string;
}

/** What the advisor sees: the recent conversation and the calls the agent is about to make. */
export interface AdviceRequest {
  llm: Llm;
  /** `provider/modelId` of the advisor. */
  model: string;
  /** The providers' session id, for prompt caches and the ledger. */
  sessionId: string;
  /** The conversation so far; the advisor reads only its tail. */
  messages: readonly Message[];
  /** The write/exec calls about to run. */
  calls: readonly ToolCall[];
  signal: AbortSignal;
}
