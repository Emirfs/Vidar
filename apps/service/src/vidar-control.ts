/**
 * The service's side of the vidar_* tools (ADR 0031): what a conversation's agent may read of the app's
 * state and which requests it may send, in its owner's name. A request goes through the same `handle` a
 * window's does, so the owner's role and every check apply; what the service would send that window back
 * (a chat's history, a run's events) is collected and handed to the agent instead.
 */
import type { ControlKind, VidarControl } from "@vidar/harness";
import {
  type ApprovalMode,
  type ClientRequest,
  parseRequest,
  REQUEST_TYPES,
  requestFields,
  type WorkspaceState,
} from "@vidar/protocol";

/** Never sent by an agent, each with what to tell the user. */
const NEVER: ReadonlyMap<string, string> = new Map([
  ...[
    "account_add_key",
    "account_add_local",
    "account_login",
    "account_share",
    "account_move",
    "login_answer",
    "login_cancel",
    "telegram_set_token",
    "whatsapp_connect",
    "jira_connect",
    "jira_import_token_file",
    "part_keys",
    "device_add",
    "device_generate",
    "device_import",
    "mail_client_set",
    "mail_login",
    "mail_imap_add",
    "github_app_create",
    "github_app_set",
  ].map(
    (type) =>
      [
        type,
        "Keys, passwords and sign-ins are the user's to enter in the app (Settings › Accounts, Settings › Mail accounts, Settings › GitHub, the device or the connection's page); never through an agent.",
      ] as const,
  ),
  ...[
    "remote_pair",
    "remote_revoke",
    "remote_set",
    "remote_tunnel",
    "gateway_pair",
    "gateway_unpair",
    "telegram_remove",
    "whatsapp_remove",
    "jira_remove",
    "team_invite",
    "team_remove",
    "team_set_role",
    "team_share_engines",
    "worker_pair",
    "worker_join",
    "worker_leave",
    "worker_remove",
    "machine_consult_set",
    "machine_task_set",
    "status_widget_set",
    "mcp_server_set",
    "mcp_server_approve",
    "mcp_server_delete",
    "mcp_server_check",
  ].map(
    (type) =>
      [
        type,
        "Who and what may reach this computer (pairing, remote access, the team, joined computers, commands the app runs by itself) is the user's to change in the app.",
      ] as const,
  ),
  ...[
    "chat_answer",
    "run_answer",
    "notice_decide",
    "chat_plan_approve",
    "run_plan_approve",
    "finding_decide",
    "retro_finding_decide",
    "retro_run",
    "talk_resume",
    "talk_drop",
  ].map(
    (type) => [type, "Approvals and decisions are the user's: an agent never answers one for them."] as const,
  ),
  ...["jira_comment", "jira_transition", "jira_move"].map(
    (type) =>
      [
        type,
        "An agent writes to Jira with its jira tools (jira_comment, jira_transition, jira_assign, jira_edit), which show each write in the chat with its undo; never through the app's own requests.",
      ] as const,
  ),
  ...["jira_set_ask", "jira_undo"].map(
    (type) =>
      [
        type,
        "Whether agents ask before writing to Jira, and taking a Jira write back, are the user's in the app (the Jira page, the chat, the issue's panel).",
      ] as const,
  ),
  [
    "talk_send",
    "talk_send writes as the user; an agent writes to another agent with agent_send, in its own name.",
  ] as const,
  ...["note_list", "note_read", "note_search", "note_save", "note_delete", "note_pin"].map(
    (type) =>
      [
        type,
        "The notebook is private to the user: no agent reads or writes it. What agents should know, the user adds to memory from a note (Add to memory).",
      ] as const,
  ),
  [
    "run_remove",
    "Removing runs deletes their whole history; the user removes them in the app (the sidebar), never an agent.",
  ] as const,
  [
    "health_dismiss",
    "Dismissing a problem on Home says the user has seen it; only the user does that, in the app.",
  ] as const,
  [
    "plan_reminders_set",
    "How the agent is held to its plan is the user's to change in the app (Settings › Workspace › Plan reminders); an agent never loosens it for itself.",
  ] as const,
  [
    "github_pr_merge",
    "Merging from the GitHub page is the user's; an agent merges with github_merge, and only when its job says so.",
  ] as const,
  [
    "service_update",
    "Updating Vidar is the user's to do in the app, when it asks to restart; an agent never updates or restarts the service.",
  ] as const,
  [
    "tester_round",
    "A round of the tester is the user's to start in the app (the tester's page), as it counts toward the day; an agent writes to @tester instead.",
  ] as const,
  [
    "tester_settings_set",
    "The tester's working hours, daily cap and repository are the user's to set in the app (the tester's page); an agent never changes them.",
  ] as const,
  ...["fresh_start_distill", "fresh_start_stop", "fresh_start_clear"].map(
    (type) =>
      [
        type,
        "Starting over (distilling everything into memory, clearing the chats and bots) is the user's to do in the app (Settings › Agent › Behaviour); an agent never starts or stops it.",
      ] as const,
  ),
  [
    "gates_set",
    "The checks the agent has to pass are the user's to change in the app (Settings › Workspace › Gates); an agent never loosens them for itself.",
  ] as const,
  [
    "command_rules_set",
    "Which shell commands run unasked, ask or are denied is the user's to change in the app (Settings › Agent › Behaviour › Command rules); an agent never changes them for itself.",
  ] as const,
  ...[
    "raw_watch",
    "call_start",
    "call_audio",
    "call_barge",
    "call_end",
    "cad_attach",
    "cad_detach",
    "cad_result",
    "ui_attach",
    "ui_detach",
    "ui_result",
    "import_upload",
    "doc_asset",
    "claude_import",
    "voice_transcribe",
    "voice_speak",
    "voice_prepare",
    "voice_test",
    "layout_set",
    "layout_snapshot_restore",
    "layout_template_apply",
    "layout_template_export",
    "preview_input",
    "preview_live",
    "preview_open",
    "preview_describe",
    "artifact_preview",
    "open_external",
    "device_home_open",
  ].map(
    (type) =>
      [
        type,
        "This request belongs to a window (a call, a pane, a file the user drops, the layout); the cad_* and ui_* tools reach the panes.",
      ] as const,
  ),
]);

/** Requests that change nothing: sent unasked. */
const READS: ReadonlySet<string> = new Set([
  "agent_profiles_list",
  "artifact_list",
  "board_view",
  "box_snapshots_list",
  "chat_open",
  "chat_search",
  "claude_code_session",
  "design_comments_list",
  "design_read",
  "dev_server_logs",
  "dev_server_scripts",
  "device_events_list",
  "device_history",
  "device_notes_read",
  "device_serial_read",
  "device_home_list",
  "device_home_read",
  "device_worklog",
  "device_releases",
  "doc_read",
  "files_suggest",
  "fresh_start_counts",
  "github_prs",
  "git_read",
  "jira_backlog",
  "jira_board",
  "jira_transitions",
  "ledger_query",
  "memory_list",
  "part_list",
  "part_search",
  "part_sources",
  "pool_list",
  "project_inspect",
  "protocol_card_list",
  "protocol_view_list",
  "room_read",
  "run_open",
  "test_hosts",
  "today_get",
  "ui_flow_list",
  "ui_pin_list",
]);

/** Changes that wait for the user in every approval mode: to other people, or not to be undone. */
const OUTWARD: ReadonlySet<string> = new Set(["room_send", "room_retract", "pool_propose"]);
const DESTRUCTIVE = /_(delete|remove|clear|forget)(_many)?$/;

/** Requests about one conversation, by the field that names it. */
const ABOUT_CHAT = /^chat_/;
const ABOUT_RUN = /^run_/;
/** What an agent may not do to its own conversation: the user ends, clears or rewinds it; its plan is its todo tool. */
const SELF_CHANGES = new Set([
  "delete",
  "clear",
  "compact",
  "undo",
  "stop",
  "tool_cancel",
  "unqueue",
  "plan_set",
]);

/** State the agent never reads: pairing codes and connections, window layout, and what it reads elsewhere. */
const HIDDEN_SECTIONS: ReadonlySet<string> = new Set([
  "layout",
  "layoutTemplates",
  "layoutSnapshots",
  "remote",
  "telegram",
  "whatsapp",
  "providers",
  "suggestions",
]);

/** Groups request types by their first word for the catalog. */
function groupedTypes(types: readonly string[]): string {
  const groups = new Map<string, string[]>();
  for (const type of types) {
    const area = type.split("_")[0] ?? type;
    groups.set(area, [...(groups.get(area) ?? []), type]);
  }
  return [...groups].map(([area, list]) => `${area}: ${list.join(", ")}`).join("\n");
}

/**
 * A run or chat an agent starts works in the approval mode of the turn that started it, unless the request
 * names its own controls: without any it would ask about every change, in YOLO too. omp takes no mode from
 * here, and always-ask is what a conversation without controls already does.
 */
function inTurnMode(
  request: Record<string, unknown>,
  approvals: ApprovalMode | undefined,
): Record<string, unknown> {
  const starts =
    request.type === "chat_create" ||
    (request.type === "run_start" && (request.engine === "vidar" || request.engine === "claude"));
  if (!starts || request.controls !== undefined || (approvals !== "write" && approvals !== "yolo"))
    return request;
  return { ...request, controls: { approvals } };
}

export interface VidarControlOptions {
  /** The conversation the agent is in: what it may not do to itself. */
  self: { kind: "chat" | "run"; id: string };
  /** The state as its owner's windows see it now; undefined when the owner is gone. */
  state: () => WorkspaceState | undefined;
  /** Sends a request as the owner; resolves with the ack's fields and the frames a window would get. */
  handle: (request: ClientRequest) => Promise<{ answer: unknown; frames: unknown[] }>;
}

export function vidarControl({ self, state, handle }: VidarControlOptions): VidarControl {
  const kindOf = (request: Record<string, unknown>): { kind: ControlKind; reason?: string } => {
    const type = String(request.type ?? "");
    const never = NEVER.get(type);
    if (never) return { kind: "never", reason: never };
    if (!REQUEST_TYPES.includes(type))
      return { kind: "never", reason: `There is no request "${type}"; vidar_catalog lists them.` };
    const own =
      (self.kind === "chat" && ABOUT_CHAT.test(type) && request.chatId === self.id) ||
      (self.kind === "run" && ABOUT_RUN.test(type) && request.runId === self.id);
    if (own && SELF_CHANGES.has(type.slice(type.indexOf("_") + 1)))
      return {
        kind: "never",
        reason: "That is this conversation itself: the user stops, clears, rewinds or deletes it in the app.",
      };
    if (READS.has(type)) return { kind: "read" };
    if (OUTWARD.has(type) || DESTRUCTIVE.test(type)) return { kind: "ask" };
    // Which mailboxes a bot may open is the user's call: an agent that read a message never widens it unasked.
    if (type === "bot_set" && request.mailAccounts !== undefined) return { kind: "ask" };
    // Where a bot may act on GitHub in Vidar's name, and whether it asks first, is the user's call (ADR 0034).
    if (type === "bot_set" && request.github !== undefined) return { kind: "ask" };
    // Whether a bot asks before box commands and mail changes, and when it works, is the user's call too.
    if (type === "bot_set" && (request.askFirst !== undefined || request.hours !== undefined))
      return { kind: "ask" };
    // A wake check is a command the service runs by itself, outside any turn and its approvals: only the
    // user arms one.
    if (type === "bot_set" && request.check != null) return { kind: "ask" };
    if (type === "schedule_set" && (request.schedule as { check?: unknown } | undefined)?.check != null)
      return { kind: "ask" };
    return { kind: "change" };
  };

  const sendable = () => REQUEST_TYPES.filter((type) => kindOf({ type }).kind !== "never");

  return {
    sections() {
      const now = state();
      if (!now) return [];
      return Object.entries(now)
        .filter(([name]) => !HIDDEN_SECTIONS.has(name))
        .map(([name, value]) => ({
          name,
          size: Array.isArray(value)
            ? `${value.length} items`
            : typeof value === "object"
              ? "object"
              : "value",
        }));
    },
    read(section) {
      const now = state();
      if (!now) throw new Error("The conversation's owner is no longer on the team.");
      if (HIDDEN_SECTIONS.has(section) || !(section in now))
        throw new Error(
          `No section "${section}". Sections: ${this.sections()
            .map((s) => s.name)
            .join(", ")}.`,
        );
      return now[section as keyof WorkspaceState];
    },
    catalog(type) {
      if (type === undefined)
        return `Requests you can send with vidar_do, by area (vidar_catalog with a type gives its fields):\n${groupedTypes(sendable())}`;
      const { kind, reason } = kindOf({ type });
      if (kind === "never") return reason ?? `${type} is not sent by an agent.`;
      const fields = requestFields(type);
      const how =
        kind === "read"
          ? "Reads; runs unasked."
          : kind === "ask"
            ? "Asks the user every time."
            : "A change: waits for approval as the approval mode says.";
      return `${type}. ${how}\nFields (JSON Schema):\n${JSON.stringify(fields)}`;
    },
    kindOf,
    check(request) {
      const parsed = parseRequest({ ...request, id: "agent" });
      return "error" in parsed ? `${String(request.type)} does not fit:\n${parsed.error}` : undefined;
    },
    async send(request, _signal, approvals) {
      const parsed = parseRequest({ ...inTurnMode(request, approvals), id: "agent" });
      if ("error" in parsed) throw new Error(parsed.error);
      const { answer, frames } = await handle(parsed.request);
      const parts = [`Done: ${parsed.request.type}.`];
      if (answer !== undefined) parts.push(`Answer: ${JSON.stringify(answer)}`);
      for (const frame of frames) parts.push(JSON.stringify(frame));
      return parts.join("\n");
    },
  };
}
