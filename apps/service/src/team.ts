/**
 * Team mode (ADR 0015): who uses this Vidar and what each may do. The computer's owner is the user
 * `owner`; others are invited with a role and pair their own devices. Every request is decided here, on the
 * service, by the role of the user behind the connection: the app only hides what a role cannot use.
 *
 * - owner: everything. The desktop app on this computer (loopback) is always the owner.
 * - member: their own chats, runs and tasks, the shared board (any task they created or are assigned),
 *   approvals and questions of their own runs only; accounts and engines only as far as the owner shares
 *   them; runs on this computer only.
 * - viewer: reads what a member may see (their own things and the board), changes nothing.
 *
 * Requests that mint credentials or change who may connect (remote access, the team, workers) are taken
 * only from the computer's own app, whatever the role: a stolen device token cannot add users or devices.
 */
import {
  type ClientRequest,
  type EngineId,
  type InvitedRole,
  OWNER_USER_ID,
  type Role,
  type TeamView,
} from "@vidar/protocol";
import type { ServiceDatabase, UserRow } from "./db.ts";
import { RequestError } from "./runs.ts";

const SETTINGS_ID = "team";

/** Who a connection acts for. */
export interface Actor {
  userId: string;
  role: Role;
  /** The computer's own app on the loopback listener. */
  local: boolean;
}

/** The desktop app on this computer. */
export const LOCAL_OWNER: Actor = { userId: OWNER_USER_ID, role: "owner", local: true };

/** read: any role · member: members and the owner · owner: the owner only. */
type Need = "read" | "member" | "owner";

/**
 * Requests of need `read` that still store or do something: a look-only connection (ADR 0042 §3B) may not
 * send them either. Its layout stays in its own window.
 */
const STORES_FOR_READ: ReadonlySet<ClientRequest["type"]> = new Set<ClientRequest["type"]>([
  "layout_set",
  "preferences_set",
  "layout_template_save",
  "layout_template_apply",
  "layout_template_delete",
  "layout_snapshot_restore",
  "push_subscribe",
  "push_unsubscribe",
  "push_topics",
  "push_test",
  "voice_speak",
  "board_simulate",
]);

/** Why a look-only connection may not send `type`, or undefined when it only reads. */
export function lookOnlyRefusal(type: ClientRequest["type"]): string | undefined {
  return NEEDS[type] === "read" && !STORES_FOR_READ.has(type)
    ? undefined
    : "Look only: this page shows Vidar as it is and cannot change anything.";
}

/** What every request needs. A new request type does not compile until it is placed here. */
const NEEDS: Record<ClientRequest["type"], Need> = {
  run_open: "read",
  raw_watch: "read",
  chat_open: "read",
  ledger_query: "read",
  // Each user has their own layout and preferences; saving them changes nobody else's view.
  layout_set: "read",
  preferences_set: "read",
  // Notes are the caller's own: the service keys every one of these by the caller.
  note_list: "read",
  note_read: "read",
  note_search: "read",
  note_save: "member",
  note_delete: "member",
  note_pin: "member",
  // Designs (ADR 0023): `Designs` checks each one against its owner and sharing; viewers only look.
  design_read: "read",
  board_view: "read",
  board_model: "read",
  board_simulate: "read",
  board_export: "owner",
  board_kicad_check: "owner",
  board_import: "owner",
  part_list: "read",
  part_search: "read",
  part_image: "read",
  part_sources: "read",
  part_import: "member",
  part_save: "member",
  part_delete: "member",
  part_model: "member",
  part_keys: "owner",
  board_edit: "member",
  design_create: "member",
  design_save: "member",
  design_set: "member",
  design_delete: "member",
  design_restore: "member",
  cad_prepare: "member",
  // A window's CAD pane takes the agent's calls for a design it may change (checked again per design).
  cad_attach: "member",
  cad_detach: "member",
  cad_result: "member",
  // Comments are read by whoever may open the design and written by those who may change it (Designs).
  design_comments_list: "read",
  design_comment_add: "member",
  design_comment_reply: "member",
  design_comment_resolve: "member",
  design_comment_delete: "member",
  design_fix: "member",
  // Files on the service's computer: the owner's, like documents.
  design_export: "owner",
  design_import: "owner",
  // A preview hosts content the caller already has; the list shows only conversations they may see.
  artifact_preview: "read",
  artifact_list: "read",
  // The preview proxy reaches whatever this computer can (ADR 0026): the owner's.
  preview_open: "owner",
  // The preview pane's calls and pins go with it: the owner's (checked again per conversation).
  ui_attach: "owner",
  ui_detach: "owner",
  ui_result: "owner",
  ui_pin_list: "owner",
  ui_pin_add: "owner",
  ui_pin_set: "owner",
  ui_pin_delete: "owner",
  ui_pin_send: "owner",
  ui_pin_clear: "owner",
  // The live view drives the service's headless browser, on any of the owner's devices.
  preview_live: "owner",
  preview_input: "owner",
  preview_describe: "owner",
  // A dev server runs the project's own scripts on this computer.
  dev_server_scripts: "owner",
  dev_server_start: "owner",
  dev_server_stop: "owner",
  dev_server_logs: "owner",
  ui_flow_list: "owner",
  ui_flow_save: "owner",
  ui_flow_delete: "owner",
  ui_flow_run: "owner",
  // A Claude export becomes the caller's own chats (ADR 0025); search reads only their own.
  import_upload: "member",
  claude_import: "member",
  // Claude Code's folder is the service computer's own: only its owner's (ADR 0029).
  claude_code_import: "owner",
  claude_code_sync: "owner",
  // Starting over (ADR 0049): everything into the owner's memory, then his chats and bots cleared.
  fresh_start_counts: "owner",
  fresh_start_distill: "owner",
  fresh_start_stop: "owner",
  fresh_start_clear: "owner",
  chat_search: "read",
  claude_code_session: "read",
  memory_list: "read",
  memory_save: "member",
  memory_forget: "member",
  memory_route_set: "member",
  memory_digest: "member",
  room_read: "read",
  room_send: "member",
  room_retract: "member",
  room_membership: "owner",
  pool_list: "read",
  pool_propose: "member",
  pool_review: "owner",
  pool_delete: "member",
  // Saved layouts and snapshots are as personal as the layout itself.
  layout_template_save: "read",
  layout_template_apply: "read",
  layout_template_delete: "read",
  layout_template_export: "read",
  layout_snapshot_restore: "read",
  voice_speak: "read",

  // It reads any folder's profile files; only those who can start chats and runs need it.
  agent_profiles_list: "member",
  run_start: "member",
  run_send: "member",
  run_plan_approve: "member",
  run_unqueue: "member",
  run_answer: "member",
  run_reply_question: "member",
  run_undo: "member",
  run_compact: "member",
  run_clear: "member",
  run_stop: "member",
  // Stopping one call of a turn is as much as stopping the turn: the same people may.
  run_tool_cancel: "member",
  run_forward: "member",
  // Deletes conversations with their whole history.
  run_remove: "owner",
  chat_create: "member",
  chat_send: "member",
  chat_plan_approve: "member",
  chat_unqueue: "member",
  chat_stop: "member",
  chat_tool_cancel: "member",
  chat_rename: "member",
  chat_topic: "member",
  chat_pin: "member",
  chat_forward: "member",
  chat_keep_warm: "member",
  chat_delete: "member",
  chat_answer: "member",
  chat_reply_question: "member",
  chat_undo: "member",
  chat_fork: "member",
  chat_compact: "member",
  chat_clear: "member",
  chat_plan_set: "member",
  task_set: "member",
  task_move: "member",
  task_remove: "member",
  task_remove_many: "owner",
  task_start: "member",
  inbox_read: "member",
  inbox_archive: "member",
  voice_transcribe: "member",
  call_start: "member",
  call_audio: "member",
  call_barge: "member",
  call_end: "member",
  // A shared quick action shows in everyone's composer; only its author changes it (`QuickActions`).
  quick_action_save: "member",
  quick_action_delete: "member",
  // The agent's memory is per user: the service keys these by the caller, so nobody reaches another's.
  memory_delete: "member",
  memory_clear: "member",
  memory_undo: "member",

  project_add: "owner",
  project_remove: "owner",
  project_inspect: "owner",
  project_git: "owner",
  git_read: "owner",
  git_run: "owner",
  git_cancel: "owner",
  account_add_key: "owner",
  account_add_local: "owner",
  account_login: "owner",
  login_answer: "owner",
  login_cancel: "owner",
  account_remove: "owner",
  account_move: "owner",
  account_rename: "owner",
  account_share: "owner",
  // Reads the plan windows of the accounts the caller sees; it changes no setting.
  quota_refresh: "member",
  rotation_set: "owner",
  provider_fallback_set: "owner",
  open_external: "owner",
  budget_set: "owner",
  budget_remove: "owner",
  telegram_set_token: "owner",
  telegram_remove: "owner",
  gateway_pair: "owner",
  gateway_unpair: "owner",
  gateway_test: "owner",
  gateway_notify: "owner",
  gateway_voice_replies: "owner",
  gateway_forward_default: "owner",
  whatsapp_connect: "owner",
  whatsapp_remove: "owner",
  voice_set: "owner",
  voice_prepare: "owner",
  voice_test: "owner",
  schedule_set: "owner",
  schedule_remove: "owner",
  schedule_run_now: "owner",
  schedule_check: "owner",
  // Health is the owner's list (only they get it in their state).
  health_dismiss: "owner",
  remote_set: "owner",
  remote_pair: "owner",
  remote_revoke: "owner",
  remote_tunnel: "owner",
  // Each user manages only their own phones' subscriptions.
  push_subscribe: "read",
  push_unsubscribe: "read",
  push_topics: "read",
  push_test: "read",
  team_invite: "owner",
  team_set_role: "owner",
  team_remove: "owner",
  team_share_engines: "owner",
  worker_pair: "owner",
  worker_remove: "owner",
  machine_consult_set: "owner",
  machine_task_set: "owner",
  worker_join: "owner",
  worker_leave: "owner",
  // A path can name any file the service can read.
  doc_read: "owner",
  files_suggest: "owner",
  doc_asset: "owner",
  // Lists tools, devices and folders of the service computer.
  test_hosts: "owner",
  // ESP devices are the owner's: their keys, their commands.
  device_add: "owner",
  device_import: "owner",
  device_agent_set: "owner",
  bot_create: "owner",
  bot_team_create: "owner",
  bot_set: "owner",
  goal_review: "owner",
  goal_template_save: "owner",
  goal_template_remove: "owner",
  bot_remove: "owner",
  bot_lesson_remove: "owner",
  bot_retry: "owner",
  // Conversations between the owner's agents: the owner writes into them and decides on held ones.
  talk_send: "owner",
  talk_resume: "owner",
  talk_drop: "owner",
  site_save: "owner",
  site_remove: "owner",
  box_profile_set: "owner",
  maintenance_start: "owner",
  maintenance_end: "owner",
  incident_open: "owner",
  incident_update: "owner",
  device_events_list: "owner",
  device_history: "owner",
  field_settings_set: "owner",
  field_scan: "owner",
  box_snapshot_take: "owner",
  box_snapshots_list: "owner",
  rollout_start: "owner",
  rollout_control: "owner",
  incident_photo: "owner",
  infra_settings_set: "owner",
  infra_scan: "owner",
  engineering_settings_set: "owner",
  engineering_link: "owner",
  engineering_poll: "owner",
  work_order_save: "owner",
  reach_settings_set: "owner",
  report_make: "owner",
  today_get: "owner",
  today_make: "owner",
  today_settings_set: "owner",
  incident_ack: "owner",
  // The technician reports on their own work order (checked by the handler).
  work_order_report: "member",
  notice_decide: "owner",
  stock_save: "owner",
  stock_remove: "owner",
  device_notes_read: "owner",
  protocol_card_list: "owner",
  protocol_view_list: "owner",
  device_generate: "owner",
  device_remove: "owner",
  device_rename: "owner",
  device_command: "owner",
  device_chat: "owner",
  device_home_open: "owner",
  device_cameras_set: "owner",
  device_camera_snapshot: "owner",
  device_home_list: "owner",
  device_home_read: "owner",
  device_worklog: "owner",
  device_port_link: "owner",
  device_usb_identify: "owner",
  device_serial_send: "owner",
  device_serial_reset: "owner",
  device_serial_read: "owner",
  device_refresh: "owner",
  device_request: "owner",
  device_camera: "owner",
  device_releases: "owner",
  device_firmware: "owner",
  device_firmware_cancel: "owner",
  device_firmware_settings: "owner",
  // Jira is the owner's account: its token, its name on every comment and transition (ADR 0019).
  jira_connect: "owner",
  jira_import_token_file: "owner",
  jira_test: "owner",
  jira_remove: "owner",
  jira_sync: "owner",
  jira_set_interval: "owner",
  jira_set_ask: "owner",
  jira_undo: "owner",
  jira_project_folder: "owner",
  jira_board: "owner",
  jira_backlog: "owner",
  jira_board_set: "owner",
  jira_issue: "owner",
  jira_comment: "owner",
  jira_transitions: "owner",
  jira_move: "owner",
  jira_transition: "owner",
  jira_draft_comment: "owner",
  // A Jira task's assignment is the owner's too: it hands their issue to their bots and chats.
  jira_assign: "owner",
  jira_hand: "owner",
  jira_unhand: "owner",
  // Mail accounts are the owner's mailboxes: their tokens and passwords (ADR 0033).
  mail_client_set: "owner",
  mail_login: "owner",
  mail_imap_add: "owner",
  mail_account_rename: "owner",
  mail_account_remove: "owner",
  mail_account_test: "owner",
  // Vidar's GitHub App: its private key and where it acts in public (ADR 0034).
  github_app_create: "owner",
  github_app_set: "owner",
  github_app_remove: "owner",
  github_refresh: "owner",
  github_settings_set: "owner",
  // The owner's own pull requests, read through their gh login.
  github_prs: "owner",
  // Merges as Vidar's app from the GitHub page.
  github_pr_merge: "owner",
  // It runs a command on this computer every interval.
  status_widget_set: "owner",
  // How every conversation's agent is held to its plan.
  plan_reminders_set: "owner",
  // The checks every conversation's agent has to pass (ADR 0041).
  gates_set: "owner",
  command_rules_set: "owner",
  // MCP servers run commands on this computer and reach services with the owner's secrets (ADR 0051).
  mcp_server_set: "owner",
  mcp_server_approve: "owner",
  mcp_server_delete: "owner",
  mcp_server_check: "owner",
  // The tester bot's test Vidar and settings (ADR 0042): processes on this computer.
  tester_settings_set: "owner",
  tester_env: "owner",
  tester_round: "owner",
  bot_tester_create: "owner",
  // Moving the service to a release restarts it for everyone (ADR 0044).
  service_update: "owner",
  // soul.md is drafted from the owner's whole history; only the owner sees and writes it.
  soul_draft: "owner",
  soul_save: "owner",
  // Approving starts a run on the owner's repository; rejecting teaches the tester.
  finding_decide: "owner",
  // The retro reads the owner's own conversations; approving merges into Vidar's repository (ADR 0050).
  retro_finding_decide: "owner",
  retro_run: "owner",
  // They write and remove files on this computer, in any folder.
  agent_profile_save: "owner",
  agent_profile_delete: "owner",
};

/** Requests taken only from the computer's own app, with what a device is told instead. */
const LOCAL_ONLY: Partial<Record<ClientRequest["type"], string>> = {
  remote_set: "Remote access is managed only from the computer Vidar runs on.",
  remote_pair: "Remote access is managed only from the computer Vidar runs on.",
  remote_revoke: "Remote access is managed only from the computer Vidar runs on.",
  remote_tunnel: "Remote access is managed only from the computer Vidar runs on.",
  team_invite: "The team is managed only from the computer Vidar runs on.",
  team_set_role: "The team is managed only from the computer Vidar runs on.",
  team_remove: "The team is managed only from the computer Vidar runs on.",
  room_membership: "Project room membership is managed on the service computer.",
  worker_pair: "Workers are managed only from the computer Vidar runs on.",
  worker_remove: "Workers are managed only from the computer Vidar runs on.",
  machine_consult_set: "Workers are managed only from the computer Vidar runs on.",
  machine_task_set: "Workers are managed only from the computer Vidar runs on.",
  worker_join: "Workers are managed only from the computer Vidar runs on.",
  worker_leave: "Workers are managed only from the computer Vidar runs on.",
  // It reads a file of this computer by its path.
  device_import: "Device files are imported only from the computer Vidar runs on.",
  // They read a firmware image or the signing key file of this computer by its path.
  device_firmware: "Firmware is flashed only from the computer Vidar runs on.",
  device_firmware_settings: "Firmware settings are changed only on the computer Vidar runs on.",
  // It opens a folder on the service computer's screen.
  device_home_open: "A device's folder opens only on the computer Vidar runs on.",
  // They pick and reset the service computer's own serial ports.
  device_port_link: "Serial ports are linked only on the computer Vidar runs on.",
  device_usb_identify: "Boards on USB are identified only on the computer Vidar runs on.",
  // It reads the token file of this computer.
  jira_import_token_file: "The Jira token file is imported only from the computer Vidar runs on.",
  status_widget_set: "The status bar command is set only from the computer Vidar runs on.",
  // A server is a command this computer runs, or an address its secrets are sent to.
  mcp_server_set: "MCP servers are set only from the computer Vidar runs on.",
  mcp_server_approve: "MCP servers are approved only from the computer Vidar runs on.",
  mcp_server_delete: "MCP servers are removed only from the computer Vidar runs on.",
};

/** Engines that use this computer's own logins rather than Vidar's accounts. */
const LOGIN_ENGINES: readonly EngineId[] = ["claude", "omp"];

const NAME_CHARS = 60;

export class Team {
  readonly #db: ServiceDatabase;
  readonly #changed: () => void;
  /** Every user by id, the database's rows kept in memory: each request looks its sender up. */
  readonly #users = new Map<string, UserRow>();
  #sharedEngines: EngineId[];

  constructor(db: ServiceDatabase, changed: () => void) {
    this.#db = db;
    this.#changed = changed;
    for (const user of db.listUsers()) this.#users.set(user.id, user);
    const stored = (db.getGatewayConfig(SETTINGS_ID) ?? {}) as { sharedEngines?: unknown };
    this.#sharedEngines = Array.isArray(stored.sharedEngines)
      ? LOGIN_ENGINES.filter((e) => (stored.sharedEngines as unknown[]).includes(e))
      : [];
  }

  /** Who a remote connection of this user acts as; undefined once the user was removed. */
  actor(userId: string): Actor | undefined {
    const user = this.#users.get(userId);
    return user ? { userId, role: user.role, local: false } : undefined;
  }

  name(userId: string): string {
    return this.#users.get(userId)?.name ?? "Removed user";
  }

  has(userId: string): boolean {
    return this.#users.has(userId);
  }

  view(actor: Actor): TeamView {
    return {
      me: { userId: actor.userId, name: this.name(actor.userId), role: actor.role },
      users: [...this.#users.values()],
      sharedEngines: this.#sharedEngines,
    };
  }

  /** Creates a user with a role; their devices pair with a code bound to them. */
  invite(name: string, role: InvitedRole): UserRow {
    const clean = name
      .replace(/[\p{Cc}\s]+/gu, " ")
      .trim()
      .slice(0, NAME_CHARS);
    if (!clean) throw new RequestError("Give the person a name.");
    const user: UserRow = { id: crypto.randomUUID(), name: clean, role, createdAt: new Date().toISOString() };
    this.#db.addUser(user);
    this.#users.set(user.id, user);
    this.#changed();
    return user;
  }

  setRole(userId: string, role: InvitedRole): void {
    const user = this.#invited(userId, "The owner's role cannot change.");
    user.role = role;
    this.#db.setUserRole(userId, role);
    this.#changed();
  }

  /** Removes a user; returns the ids of their devices, which the database deleted with them. */
  remove(userId: string): string[] {
    this.#invited(userId, "The owner cannot be removed.");
    const devices = this.#db.removeUser(userId);
    this.#users.delete(userId);
    this.#changed();
    return devices;
  }

  setSharedEngines(engines: readonly EngineId[]): void {
    this.#sharedEngines = LOGIN_ENGINES.filter((e) => engines.includes(e));
    this.#db.setGatewayConfig(SETTINGS_ID, { sharedEngines: this.#sharedEngines });
    this.#changed();
  }

  /** A run is visible to its owner, to the owner of the computer, and to everyone when a task started it. */
  canSeeRun(actor: Actor, run: { id: string; ownerUserId: string }): boolean {
    return (
      actor.role === "owner" || run.ownerUserId === actor.userId || this.#db.taskForRun(run.id) !== undefined
    );
  }

  /** Chats are private: their owner's, and the computer owner's. */
  canSeeChat(actor: Actor, ownerUserId: string): boolean {
    return actor.role === "owner" || ownerUserId === actor.userId;
  }

  /** Throws the reason a request is refused for this actor; returns when it may go ahead. */
  authorize(actor: Actor, request: ClientRequest): void {
    const need = NEEDS[request.type];
    if (actor.role === "viewer" && need !== "read")
      throw new RequestError("Viewers can look at the workspace but not change it.");
    if (actor.role === "member" && need === "owner") throw new RequestError("Only the owner can do this.");
    const localOnly = LOCAL_ONLY[request.type];
    if (localOnly !== undefined && !actor.local) throw new RequestError(localOnly);
    if (actor.role === "owner") return;
    this.#owns(actor, request);
  }

  /** Refuses what is someone else's, for members and viewers. */
  #owns(actor: Actor, request: ClientRequest): void {
    switch (request.type) {
      case "run_open":
      case "raw_watch": {
        const run = this.#db.getRun(request.runId);
        if (run && !this.canSeeRun(actor, run)) throw new RequestError("This run is someone else's.");
        return;
      }
      case "run_send":
      case "run_plan_approve":
      case "run_unqueue":
      case "run_answer":
      case "run_reply_question":
      case "run_undo":
      case "run_compact":
      case "run_clear":
      case "run_forward":
      case "run_stop":
      case "run_tool_cancel": {
        const run = this.#db.getRun(request.runId);
        if (run && run.ownerUserId !== actor.userId)
          throw new RequestError("Only the person who started this run can answer or steer it.");
        return;
      }
      case "run_start":
        this.#mayRun(request);
        return;
      case "chat_create":
        this.#mayUseAccount(request.accountId);
        return;
      case "chat_send":
        this.#chat(actor, request.chatId);
        this.#mayUseAccount(request.accountId || undefined);
        return;
      case "chat_open":
      case "chat_stop":
      case "chat_tool_cancel":
      case "chat_unqueue":
      case "chat_rename":
      case "chat_topic":
      case "chat_pin":
      case "chat_forward":
      case "chat_keep_warm":
      case "chat_delete":
      case "chat_answer":
      case "chat_reply_question":
      case "chat_undo":
      case "chat_fork":
      case "chat_compact":
      case "chat_clear":
      case "chat_plan_set":
      case "chat_plan_approve":
      case "call_start":
        this.#chat(actor, request.chatId);
        return;
      case "task_set": {
        const existing = this.#db.getTask(request.task.id);
        if (existing) this.#task(actor, request.task.id);
        this.#mayRun(request.task);
        return;
      }
      case "task_move":
      case "task_remove":
        this.#task(actor, request.taskId);
        return;
      case "task_start": {
        const row = this.#task(actor, request.taskId);
        this.#mayRun(row.task);
        return;
      }
      case "inbox_read":
      case "inbox_archive":
        if (this.#db.inboxItemsOf(actor.userId, request.itemIds).length !== new Set(request.itemIds).size)
          throw new RequestError("These inbox items are someone else's.");
        return;
      default:
        return;
    }
  }

  #chat(actor: Actor, chatId: string): void {
    const chat = this.#db.getChat(chatId);
    if (chat && !this.canSeeChat(actor, chat.ownerUserId))
      throw new RequestError("This chat is someone else's.");
  }

  /** A task on the board may be changed by whoever created it and whoever it is assigned to. */
  #task(actor: Actor, taskId: string) {
    const row = this.#db.getTask(taskId);
    if (!row) throw new RequestError("This task no longer exists.");
    if (row.ownerUserId !== actor.userId && row.task.assigneeId !== actor.userId)
      throw new RequestError("Only the person who created this task or is assigned to it can change it.");
    return row;
  }

  /** What a member may start: this computer only, shared engines, shared accounts. */
  #mayRun(params: { engine: EngineId; machineId?: string; accountId?: string }): void {
    if (params.machineId !== undefined)
      throw new RequestError("Only the owner can run work on another machine.");
    if (LOGIN_ENGINES.includes(params.engine) && !this.#sharedEngines.includes(params.engine))
      throw new RequestError("The owner has not shared this engine with the team.");
    this.#mayUseAccount(params.accountId);
  }

  #mayUseAccount(accountId: string | undefined): void {
    if (accountId !== undefined && !this.#db.sharedAccounts().has(accountId))
      throw new RequestError("The owner has not shared this account with the team.");
  }

  #invited(userId: string, ownerRefusal: string): UserRow {
    if (userId === OWNER_USER_ID) throw new RequestError(ownerRefusal);
    const user = this.#users.get(userId);
    if (!user) throw new RequestError("This person is no longer on the team.");
    return user;
  }
}
