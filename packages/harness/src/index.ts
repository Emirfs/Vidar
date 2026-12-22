/**
 * Vidar's own agent loop, exposed as the `vidar` engine. The parent owns this file's export shape:
 * `createVidarEngine(llm, extras?)` returns an `Engine` (see packages/engines/src/types.ts); `startChat`
 * runs the same loop for a chat.
 */

export type { AgentAccess, AgentListing } from "./agents.ts";
export { type ContextArchive, newArchiveId } from "./archive.ts";
export type { BotAccess, BotCard } from "./bots.ts";
export type { CadAccess, CadCallInput, CadDesignInfo } from "./cad.ts";
export { type ChatStart, startChat } from "./chat.ts";
export { keptCheckpoints, setSnapshotRoot } from "./checkpoints.ts";
export { type CommandClass, classifyCommand, type ShellKind } from "./command-check.ts";
export { type CommandRule, decideCommand, setCommandRules } from "./command-rules.ts";
export {
  cappedApprovals,
  checkPeerTask,
  describePeerTask,
  type PeerAccess,
  type PeerListing,
  type PeerTaskAccess,
  type PeerTaskRequest,
  type PeerTasks,
} from "./consult.ts";
export { answerConsultation, type ConsultStart } from "./consultation.ts";
export { frontMatter } from "./context.ts";
export { type ChatHistoryItem, notesFrom, toModelMessages } from "./conversation.ts";
export {
  type DecisionLayer,
  type DecisionPoint,
  type ShadowRecord,
  setDecisionLayer,
} from "./decisions.ts";
export { decisionReport, parseRecords } from "./decisions-report.ts";
export type {
  DeviceAccess,
  DeviceListing,
  DeviceSheet,
  DeviceUsbAccess,
  ProtocolCardInput,
} from "./devices.ts";
export {
  type AgentHandle,
  type AgentSink,
  type CompactOutcome,
  type ConversationChange,
  createVidarEngine,
  type RunExtras,
} from "./engine.ts";
export {
  type EvalOptions,
  type EvalResult,
  type EvalVariant,
  estimateCost,
  evalTable,
  firstRequestTokens,
  runEval,
  runEvalTask,
} from "./eval/runner.ts";
export { EVAL_TASKS, type EvalTask } from "./eval/tasks.ts";
export type { FieldAccess } from "./field.ts";
export { type Archive, openArchive } from "./files/archive.ts";
export { DEFAULT_GATES, DESKTOP_MIN_WIDTH, type GateSettings, PHONE_MAX_WIDTH, SURFACES } from "./gates.ts";
export {
  GITHUB_LIST_MAX,
  type GithubAccess,
  type GithubCheckout,
  type GithubCommentInfo,
  type GithubFileInfo,
  type GithubIssueChange,
  type GithubItemInfo,
  type GithubItemKind,
  type GithubItemSummary,
  type GithubListQuery,
  type GithubMergeInput,
  type GithubMergeMethod,
  type GithubRepoInfo,
  type GithubReviewEvent,
  type GithubReviewInput,
  untrustedGithub,
} from "./github.ts";
export type { JiraAccess, JiraFieldEdit, JiraIssueForAgent, JiraTransitionForAgent } from "./jira.ts";
export {
  MAIL_ACTIONS,
  MAIL_LIST_MAX,
  type MailAccess,
  type MailAccountInfo,
  type MailAction,
  type MailDraftInput,
  type MailFolderInfo,
  type MailHeaderInfo,
  type MailMessageInfo,
  type MailOutgoing,
  type MailQuery,
  untrustedMail,
} from "./mail.ts";
export type {
  McpAccess,
  McpCallResult,
  McpContent,
  McpServerTools,
  McpToolInfo,
  McpTrust,
} from "./mcp.ts";
export { memoryTool } from "./memory.ts";
export type { BoardAccess, BoardExportFormat, BoardInfo, BoardPictureView, BoardState } from "./pcb.ts";
export { DEFAULT_PLAN_REMINDERS, PLAN_REMINDERS_MAX, type PlanReminderSettings } from "./plan-reminders.ts";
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
export { type ServedAccess, type ServedTool, type ServedTools, servedTools } from "./served.ts";
export { runShell, type ShellResult } from "./shell.ts";
export type {
  FindingInput,
  FindingPictureData,
  TesterAccess,
  TesterEnvOp,
} from "./tester.ts";
export { describeTiming, type StepTimes, type Timing, timingOf } from "./timing.ts";
export type { ToolGroupName } from "./tool-groups.ts";
export { TOPIC_CHARS, type TopicAccess, topicTool } from "./topic.ts";
export type {
  Advice,
  AdviceLevel,
  AgentProfile,
  MemoryAccess,
  MemoryCard,
  MemoryCardKind,
  MemoryFilter,
  MemoryItem,
  TurnControls,
} from "./turn.ts";
export { pageText, type UiAccess } from "./ui.ts";
export type { ControlKind, VidarControl } from "./vidar-control.ts";
