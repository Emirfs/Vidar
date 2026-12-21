/**
 * What shapes one turn of the agent loop beyond the user's text (F10): the approval mode and thinking the
 * user chose, an agent profile, the advisor, and the agent's persistent memory. The service builds these;
 * the loop (`engine.ts`) only applies them.
 */
import type { Llm, Message, ToolCall } from "@vidar/llm";
import type { AgentProfileView, ApprovalMode, ThinkingChoice } from "@vidar/protocol";

/** A profile read from disk (`profiles.ts`): its settings plus the instructions in its body. */
export interface AgentProfile extends AgentProfileView {
  /** The Markdown body, added to the system prompt while the profile is in use. */
  instructions: string;
}

/** One turn's controls. A message without them runs as `always-ask` with the model's default thinking. */
export interface TurnControls {
  approvals: ApprovalMode;
  /** `auto` picks a level for each message (`messageEffort`); without it, the model's default level. */
  thinking?: ThinkingChoice;
  /**
   * Applied for this turn: its instructions join the system prompt, `model` replaces the session's model,
   * `tools` filters the tool list, `advisor` and `prewalk` switch those on. The
   * profile's `approvals`/`thinking` are defaults the service already folded into the fields above.
   */
  profile?: AgentProfile;
}

/** The kinds of memory card (ADR 0028); the protocol's `MemoryKind` lists the same. */
export const MEMORY_KINDS = ["fact", "decision", "preference", "lesson", "project", "task", "log"] as const;
export type MemoryCardKind = (typeof MEMORY_KINDS)[number];

/** One remembered card. */
export interface MemoryItem {
  id: string;
  text: string;
  tags: string[];
  updatedAt: string;
  /** Card fields (ADR 0028). */
  title?: string;
  kind?: MemoryCardKind;
  pinned?: boolean;
  /** The session that wrote it, e.g. `chat:<id>`; a person's note says who. */
  source?: string;
  uses?: number;
}

/** What a new card says besides its text. */
export interface MemoryCard {
  kind?: MemoryCardKind;
  title?: string;
  pinned?: boolean;
  /** The card it replaces; that one stays for the timeline, out of recall. */
  replaces?: string;
}

/** Narrows recall (ADR 0028, M1). */
export interface MemoryFilter {
  kind?: MemoryCardKind;
  tag?: string;
  /** Changed at or after this ISO time. */
  since?: string;
}

/** The user's persistent memory, given to the agent through the `memory` tool (`memory.ts`). */
export interface MemoryAccess {
  /** The best matches for `query`, most relevant first. */
  recall(query: string, limit: number, filter?: MemoryFilter): Promise<MemoryItem[]>;
  /** Stores a card; a near-identical one is updated instead of duplicated. */
  retain(text: string, tags: string[], card?: MemoryCard): Promise<MemoryItem>;
  /** Unknown ids are ignored. */
  forget(id: string): Promise<void>;
  /** Everything remembered, newest change first, for consolidating (`reflect`). */
  all(): Promise<MemoryItem[]>;
  /** Whole cards by id (the second step of a search); counts as a use. */
  get?(ids: readonly string[]): Promise<MemoryItem[]>;
  /** The fixed block every new session starts with: pinned cards and preferences, within a budget. */
  pinned?(): Promise<MemoryItem[]>;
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
