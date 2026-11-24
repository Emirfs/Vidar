/**
 * cockpit's own agent loop, exposed as the `cockpit` engine. The parent owns this file's export shape:
 * `createCockpitEngine(llm, extras?)` returns an `Engine` (see packages/engines/src/types.ts); `startChat`
 * runs the same loop for a chat.
 */

export { type ChatStart, startChat } from "./chat.ts";
export type { PeerAccess, PeerListing } from "./consult.ts";
export { answerConsultation, type ConsultStart } from "./consultation.ts";
export { type ChatHistoryItem, notesFrom, toModelMessages } from "./conversation.ts";
export type { DeviceAccess, DeviceListing } from "./devices.ts";
export {
  type AgentHandle,
  type AgentSink,
  type ConversationChange,
  createCockpitEngine,
  type RunExtras,
} from "./engine.ts";
export type { JiraAccess, JiraIssueForAgent } from "./jira.ts";
export { memoryTool } from "./memory.ts";
export {
  findProfile,
  formatProfile,
  loadProfiles,
  loadScope,
  PROFILE_MAX_BYTES,
  type ProfileProblem,
  profileFileName,
  profileFolder,
  TOOL_NAMES,
} from "./profiles.ts";
export { runShell, type ShellResult } from "./shell.ts";
export type {
  Advice,
  AdviceLevel,
  AgentProfile,
  MemoryAccess,
  MemoryItem,
  TurnControls,
} from "./turn.ts";
