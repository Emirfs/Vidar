/**
 * Chats run Vidar's agent loop (engine.ts) in the chat's folder, with every tool a run has. The service
 * stores what the loop reports; a chat's session starts from those stored rows (`toModelMessages`), so a
 * chat goes on after the service restarted.
 */
import type { Llm } from "@vidar/llm";
import type { AgentAccess } from "./agents.ts";
import type { ContextArchive } from "./archive.ts";
import type { BotAccess } from "./bots.ts";
import type { CadAccess } from "./cad.ts";
import type { PeerAccess } from "./consult.ts";
import { type ChatHistoryItem, notesFrom, toldFrom, toModelMessages } from "./conversation.ts";
import type { DeviceAccess } from "./devices.ts";
import { type AgentHandle, type AgentSink, startAgent } from "./engine.ts";
import type { FieldAccess } from "./field.ts";
import type { GateSettings } from "./gates.ts";
import type { GithubAccess } from "./github.ts";
import type { Handover } from "./handover.ts";
import type { JiraAccess } from "./jira.ts";
import type { MailAccess } from "./mail.ts";
import type { McpAccess } from "./mcp.ts";
import type { PlanReminderSettings } from "./plan-reminders.ts";
import type { TesterAccess } from "./tester.ts";
import type { ToolGroupName } from "./tool-groups.ts";
import type { TopicAccess } from "./topic.ts";
import type { MemoryAccess } from "./turn.ts";
import type { UiAccess } from "./ui.ts";
import type { VidarControl } from "./vidar-control.ts";

export interface ChatStart {
  chatId: string;
  /** Canonical absolute folder the chat's tools work in. */
  cwd: string;
  /** `provider/modelId`. */
  model: string;
  accountId?: string;
  /** The stored conversation so far; empty for a new chat. */
  history: readonly ChatHistoryItem[];
  /** The user's ESP devices, for the device_* tools; only the owner's chats get them. */
  devices?: DeviceAccess;
  /** Other joined computers, for the peer_* tools; only the owner's chats get them. */
  peers?: PeerAccess;
  /** The user's Jira issues, for the jira tools (read, comment, move, assign, edit); only the owner's chats get them. */
  jira?: JiraAccess;
  /** The mailboxes this chat may use (ADR 0033), for the mail_* tools; owner only, a bot only its own. */
  mail?: MailAccess;
  /** GitHub as Vidar's own app (ADR 0034), for the github_* tools; owner only, a bot only its repositories. */
  github?: GithubAccess;
  /** Added to the system prompt (a device chat says which device it is about). */
  context?: string;
  /** The user's persistent memory, for the memory tool. */
  memory?: MemoryAccess;
  /** The chat's topic in the user's sidebar, for the chat_topic tool. */
  topic?: TopicAccess;
  /** The agent's context notes; `notesFrom(history)` when not given. */
  notes?: string;
  /** The user's other agents, for the agent_* tools; only the owner's chats get them. */
  agents?: AgentAccess;
  /** The Vidar app itself (ADR 0031), for the vidar_* tools. */
  vidar?: VidarControl;
  /** The chat is a bot (ADR 0022): its cards, lessons, recipes and goal, for the bot tools. */
  bot?: BotAccess;
  /** The tester bot's test Vidar and findings (ADR 0042). */
  tester?: TesterAccess;
  /** Sites, boxes, their history, incidents and maintenance, for the field tools; owner only. */
  field?: FieldAccess;
  /** Designs and the CAD pane that holds them (ADR 0023), for the cad_* tools. */
  cad?: CadAccess;
  /** Web pages in the preview pane beside the chat (ADR 0026), for the ui_* tools; owner only. */
  ui?: UiAccess;
  /** The owner's MCP servers (ADR 0051), each a mounted tool group; owner only. */
  mcp?: McpAccess;
  /** Tool groups declared from the start; the others stay mounted behind `load_tools` (ADR 0028). All when not given. */
  toolGroups?: readonly ToolGroupName[];
  /** Where shortened parts of the conversation are kept word for word (ADR 0028); in memory when not given. */
  archive?: ContextArchive;
  /** Opens the chat that goes on from a handover (ADR 0028); without it the agent cannot hand over. */
  handover?: Handover;
  /** Keeps the chat's prompt cache warm for this long after each turn (`AgentHandle.keepWarm`). */
  keepWarmMs?: number;
  /** The user's plan reminder settings, read at each turn (`AgentStart.planReminders`). */
  planReminders?: () => PlanReminderSettings;
  /** The owner's gate settings, read at each check (`AgentStart.gates`, ADR 0041). */
  gates?: () => GateSettings;
}

/** Starts a chat's session, idle and holding its history; each `send` is one turn of the agent. */
export function startChat(llm: Llm, chat: ChatStart, sink: AgentSink): AgentHandle {
  const notes = chat.notes ?? notesFrom(chat.history);
  const told = toldFrom(chat.history);
  return startAgent(
    llm,
    {
      sessionId: chat.chatId,
      cwd: chat.cwd,
      model: chat.model,
      accountId: chat.accountId,
      mode: "chat",
      history: toModelMessages(chat.history),
      ...(chat.devices ? { devices: chat.devices } : {}),
      ...(chat.peers ? { peers: chat.peers } : {}),
      ...(chat.jira ? { jira: chat.jira } : {}),
      ...(chat.mail ? { mail: chat.mail } : {}),
      ...(chat.github ? { github: chat.github } : {}),
      ...(chat.context ? { context: chat.context } : {}),
      ...(chat.memory ? { memory: chat.memory } : {}),
      ...(chat.topic ? { topic: chat.topic } : {}),
      ...(chat.agents ? { agents: chat.agents } : {}),
      ...(chat.vidar ? { vidar: chat.vidar } : {}),
      ...(chat.bot ? { bot: chat.bot } : {}),
      ...(chat.tester ? { tester: chat.tester } : {}),
      ...(chat.field ? { field: chat.field } : {}),
      ...(chat.cad ? { cad: chat.cad } : {}),
      ...(chat.ui ? { ui: chat.ui } : {}),
      ...(chat.mcp ? { mcp: chat.mcp } : {}),
      ...(chat.toolGroups ? { toolGroups: chat.toolGroups } : {}),
      ...(chat.archive ? { archive: chat.archive } : {}),
      ...(chat.handover ? { handover: chat.handover } : {}),
      ...(chat.keepWarmMs ? { keepWarmMs: chat.keepWarmMs } : {}),
      ...(chat.planReminders ? { planReminders: chat.planReminders } : {}),
      ...(chat.gates ? { gates: chat.gates } : {}),
      ...(notes === undefined ? {} : { notes }),
      ...(told === undefined ? {} : { told }),
    },
    sink,
  );
}
