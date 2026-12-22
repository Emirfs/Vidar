import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Engine, RunStart } from "@vidar/engines";
import type { WhatsAppLink, WhatsAppLinkEvents } from "@vidar/gateways";
import type {
  BoardAccess,
  BoardState,
  CadAccess,
  CadDesignInfo,
  DeviceSheet,
  MemoryAccess,
  MemoryItem,
  PeerTasks,
  ProtocolCardInput,
  RunExtras,
  TesterAccess,
  UiAccess,
} from "@vidar/harness";
import { servedTools, setSnapshotRoot } from "@vidar/harness";
import type { Llm, SecretStore } from "@vidar/llm";
import {
  type Ack,
  type BoardIssue,
  type BoardView,
  ClientMessage,
  type ClientRequest,
  clientFrameProblem,
  currentModels,
  DEFAULT_ENGINEERING_SETTINGS,
  DEFAULT_FIELD_SETTINGS,
  DEFAULT_INFRA_SETTINGS,
  DEFAULT_PREFERENCES,
  DEFAULT_REACH_SETTINGS,
  type DesignSummary,
  type DevServerView,
  DIRECT_RECALL,
  type EngineInfo,
  type GatewayId,
  JIRA_DEFAULT_INTERVAL_MINUTES,
  type MachineInfo,
  type MachineModel,
  MIN_CLIENT_PROTOCOL,
  newestModel,
  OWNER_USER_ID,
  PROTOCOL_VERSION,
  type Preferences,
  type ProtocolCommand,
  type ProtocolField,
  parseFrame,
  type RunEvent,
  type ServiceMessage,
  type ServiceStatus,
  TALK_PAIR_PER_MINUTE,
  TALK_WITHOUT_OWNER,
  type UiCall,
  type UiElement,
  type UiPin,
  type WorkspaceState,
} from "@vidar/protocol";
import type { ToolboxOptions } from "@vidar/voice";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { LoginRelay, openExternal, providerViews } from "./accounts.ts";
import { AgentDirectory } from "./agents.ts";
import { databaseArchive } from "./archive.ts";
import { ARTIFACT_PATH, ArtifactPreviews, summarizeArtifacts } from "./artifacts.ts";
import { type BoardFileFormat, boardFromKicad, fileStem, findKicadCli, kicadIssues } from "./board-files.ts";
import { describeResult } from "./board-sim.ts";
import { netsOf } from "./board-worker.ts";
import { Boards, WorkerCompiler } from "./boards.ts";
import { BotManager } from "./bots.ts";
import { EXPORT_FORMATS, fileNameOf, HeadlessCad } from "./cad-headless.ts";
import { CadRelay } from "./cad-relay.ts";
import { CallManager } from "./calls.ts";
import { CameraFeeds } from "./camera-feeds.ts";
import { ChatImports } from "./chat-imports.ts";
import { ChatManager } from "./chats.ts";
import { ClaudeCodeMemory } from "./claude-code-memory.ts";
import { ClaudeCodeSync } from "./claude-code-sync.ts";
import { CommandRules } from "./command-rules.ts";
import { Consultations } from "./consultations.ts";
import type { ServiceDatabase } from "./db.ts";
import { Designs, fixMessage } from "./designs.ts";
import { DevServers, devScripts } from "./dev-servers.ts";
import { DeviceAgents } from "./device-agents.ts";
import { DeviceHomes, openFolder } from "./device-homes.ts";
import { Devices } from "./devices.ts";
import { chatTranscript, Distiller, type DistillSource } from "./distill.ts";
import { readDoc, readDocAsset } from "./docs.ts";
import { EngineeringManager } from "./engineering.ts";
import { DeviceManager, type DeviceManagerOptions, deviceEventText } from "./esp-devices.ts";
import { BY_USER, FieldManager } from "./field.ts";
import { FieldOps } from "./field-ops.ts";
import { FieldScanner } from "./field-scan.ts";
import { suggestFiles } from "./files-suggest.ts";
import { FINDING_PATH, type Finding, Findings } from "./findings.ts";
import { FreshStart } from "./fresh-start.ts";
import { Gates } from "./gates.ts";
import { type GatewayServices, readForwardByDefault, saveForwardByDefault } from "./gateway.ts";
import { GitOperations, readGit } from "./git.ts";
import { GithubManager } from "./github.ts";
import { Health } from "./health.ts";
import { Inbox } from "./inbox.ts";
import { InfraScanner } from "./infra-health.ts";
import { JiraManager, type JiraManagerOptions } from "./jira.ts";
import { Layouts } from "./layouts.ts";
import type { Ledger } from "./ledger.ts";
import { onFailure } from "./log.ts";
import { LookPages } from "./look.ts";
import { Machines, type MachinesOptions } from "./machines.ts";
import { MailManager } from "./mail.ts";
import { McpEndpoint, type McpSession } from "./mcp-server.ts";
import { McpServers } from "./mcp-servers.ts";
import { Memories } from "./memory.ts";
import { recallMessage } from "./memory-recall.ts";
import { MemorySelector } from "./memory-selector.ts";
import { Parts } from "./parts.ts";
import { PeerTaskService } from "./peer-tasks.ts";
import { PiSessionLog } from "./pi-sessions.ts";
import { PlanReminders } from "./plan-reminders.ts";
import { PlanUsagePoller } from "./plan-usage.ts";
import { PrTimeline } from "./pr-timeline.ts";
import { deleteProfile, listProfiles, RunControls, saveProfile } from "./profiles.ts";
import { newProject, pathKey, projectFor, resolveFile, resolveFolder } from "./projects.ts";
import { pushMessageOfItem, WebPush } from "./push.ts";
import { QuickActions } from "./quick-actions.ts";
import { Reach } from "./reach.ts";
import { RemoteAccess, type RemoteOptions } from "./remote.ts";
import { changeRepository, inspectRepository } from "./repository.ts";
import { RepositoryScanner } from "./repository-scan.ts";
import { RETRO_WATCH_MINUTES, Retro, retroFixPrompt } from "./retro.ts";
import { RolloutManager } from "./rollouts.ts";
import { RequestError, RunManager, type RunManagerOptions, UNUSED_FAILURE_DAYS } from "./runs.ts";
import { Scheduler } from "./scheduler.ts";
import { SERVICE_CHECKOUT, setAsideStashes } from "./self-update.ts";
import { adoptDownloads, CAD_PATH, SolidCraft } from "./solidcraft.ts";
import { draftSoul, type SoulSources, writeSoul } from "./soul.ts";
import { StatusWidget } from "./status-widget.ts";
import { TaskManager } from "./tasks.ts";
import { type Actor, LOCAL_OWNER, lookOnlyRefusal, Team } from "./team.ts";
import { TelegramChannel } from "./telegram.ts";
import { detectTestHosts } from "./test-hosts.ts";
import { Tester } from "./tester.ts";
import { testerExec } from "./tester-env.ts";
import { fixPrompt, WATCH_MINUTES, watchMain } from "./tester-watch.ts";
import { DAY_REPORT_PREFIX, TodayManager } from "./today.ts";
import { flowsText, outcomeText, runFlow, UiFlows } from "./ui-flows.ts";
import { HeadlessPreviews } from "./ui-headless.ts";
import { pinsText, UiPins, fixMessage as uiFixMessage } from "./ui-pins.ts";
import { UiPreviews } from "./ui-preview.ts";
import { UiRelay } from "./ui-relay.ts";
import { SerialHub, type SerialSystem, systemSerial } from "./usb-serial.ts";
import { vidarControl } from "./vidar-control.ts";
import { VoiceService } from "./voice.ts";
import { WEB_ROOT } from "./web-app.ts";
import { WhatsAppChannel } from "./whatsapp.ts";
import { MAIN_PEER, WorkerLink } from "./worker.ts";

export interface ServiceOptions {
  /** 0 picks a free port (tests). */
  port: number;
  /**
   * Any page on this computer may connect (`http://127.0.0.1:*`, `http://localhost:*`): a test Vidar the
   * tester bot runs (ADR 0042 §3A), whose web app is on a port of its own. Never for the owner's service.
   */
  loopbackOrigins?: boolean;
  /**
   * Moves the service to a release and restarts it (`service_update`, ADR 0044); without it (tests, a test
   * Vidar) the request is refused.
   */
  selfUpdate?: (version: string) => Promise<void>;
  /** The service's own git checkout: Health reads the stashes its updates left there (`setAsideStashes`). */
  checkout?: string;
  /**
   * Follows the retro's fixes and starts its weekly turn (ADR 0050): merges green pull requests on Vidar's
   * repository. Off in tests and in a test Vidar.
   */
  retroWatch?: boolean;
  /**
   * Where Vidar writes its own model calls as Pi session logs for tools that count tokens, such as tokscale
   * (`pi-sessions.ts`); off when undefined, as in tests and a test Vidar.
   */
  piSessions?: string;
  db: ServiceDatabase;
  version: string;
  engines: readonly Engine[];
  /**
   * Folders scanned for git repositories to offer in the folder pickers and as projects; undefined walks
   * every local disk (`defaultScanRoots`).
   */
  projectRoots: readonly string[] | undefined;
  /** Accounts and model access for the Vidar engine and chats; metered by `ledger`. */
  llm: Llm;
  /** Where runs start when no folder is chosen: the user's home folder (a temp folder in tests). */
  homeDir: string;
  ledger: Ledger;
  /** Where gateway secrets are kept: the OS credential store (memory in tests). */
  secrets: SecretStore;
  /** Vidar's data folder: WhatsApp's session and voice's programs and models live inside. */
  dataDir: string;
  /** Checkpoints of Vidar's agent go to `<dataDir>/snapshots` and survive a restart (ADR 0055); on unless false. */
  snapshots?: boolean;
  /** Downloads shared by every service on the computer (SolidCraft); inside `dataDir` when not given (tests). */
  cacheDir?: string;
  /** Where each ESP device's home folder goes (ADR 0035); inside `dataDir` when not given (tests). */
  deviceHomes?: string;
  /** The serial ports; the computer's own when not given, a fake in tests. */
  serialSystem?: SerialSystem;
  /** Telegram Bot API address and long-poll timeout; tests point them at a local fake. */
  telegram?: { apiBase?: string; pollSeconds?: number };
  /** A fake Baileys link and a fake Graph API address, for tests. */
  whatsapp?: {
    baileys?: (events: WhatsAppLinkEvents, authDir: string) => WhatsAppLink;
    cloudApiBase?: string;
  };
  /** Fixed programs for voice (tests use stubs); found on PATH or downloaded otherwise. */
  voice?: Omit<ToolboxOptions, "dir">;
  /** Where the web app is and which tunnel programs to use (tests use a temp folder and stubs). */
  remote?: RemoteOptions;
  /** How often joined workers send a heartbeat (tests use a short one). */
  machines?: MachinesOptions;
  /** When an idle run's engine is released (tests use a short delay). */
  runs?: RunManagerOptions;
  /** Brokers and watchdog timing for ESP devices (tests use a local fake broker and short times). */
  devices?: DeviceManagerOptions;
  /** Where `jira_import_token_file` reads and how long a Jira request may take (tests). */
  jira?: JiraManagerOptions;
}

export interface RunningService {
  readonly port: number;
  /** Stops every live run, then the server. */
  stop(): Promise<void>;
  /**
   * What a vidar-engine run gets beyond its folder and model: the Jira tools for the owner's runs while
   * Jira is connected, aimed at the issue of the run's task. `createVidarEngine` asks it as a run starts.
   */
  runExtras(run: RunStart): RunExtras;
}

/** What each WebSocket carries, on either listener. */
export interface Connection {
  greeted: boolean;
  /** Runs whose raw frames this client asked for. */
  rawRuns: Set<string>;
  /** Logins this client started; cancelled when it disconnects. */
  logins: Set<string>;
  /** The paired device on the remote listener; absent for the computer's own app on loopback. */
  deviceId?: string;
  /** The user the device belongs to; absent on loopback, which is the owner. */
  userId?: string;
  /** A joined worker's socket on the remote listener (ADR 0016); it speaks the worker protocol only. */
  workerId?: string;
  /** The look-only page's socket (ADR 0042 §3B): the owner's view, but only requests that read. */
  lookOnly?: boolean;
}

/** How many recent run folders the state offers to the folder picker. */
const RECENT_FOLDERS = 12;
/** How often the providers are asked for models the catalog lacks. */
const MODEL_REFRESH_HOURS = 6;
/**
 * With a window open but no pane on the design, how long the agent waits for one before it works without
 * a window (a pane opens beside the conversation only while that conversation is on screen).
 */
const CAD_PANE_WAIT_MS = 15_000;
/** State frames of a long burst go out at most this often; a short one goes out frame by frame. */
const STATE_EVERY_MS = 100;
/** Frames a burst sends as they come before it is held to `STATE_EVERY_MS`. */
const STATE_BURST = 20;
/** How long the agent waits for a window to open the preview pane it asked for (ADR 0026). */
const UI_PANE_WAIT_MS = 15_000;
/** At most this many designs come back from one recall. */
const RECALLED_DESIGNS = 3;
/** Imported conversation messages one recall brings at most (ADR 0025). */
const RECALLED_IMPORTS = 3;
/** Topic every greeted loopback client subscribes to: the computer's own app sees everything. */
const CLIENTS_TOPIC = "clients";
/** Close code for a client that speaks another protocol version (4000-4999 is reserved for applications). */
const CLOSE_PROTOCOL_MISMATCH = 4001;
/** Close code for a remote client whose device was revoked or whose user was removed. */
const CLOSE_REVOKED = 4003;
/**
 * Pages that may open the loopback WebSocket: the desktop app (Tauri) and the dev server. Browsers let any
 * website open a WebSocket to 127.0.0.1, so without this check a page the user visits could drive the
 * service. Programs send no Origin and are let in, as before. A Set, not an object: the Origin header is
 * untrusted and must never match an inherited property name.
 */
/** The message an approved plan sends when the app gave no words of its own (ADR 0041 §3). */
const PLAN_APPROVED = "The plan is approved. Go ahead with it, step by step, and prove each step.";

/** A message needs words or something attached: with attachments the text may be empty. */
function checkMessage({ text, attachments }: { text: string; attachments?: readonly unknown[] | undefined }) {
  if (!text.trim() && !attachments?.length) throw new RequestError("Write a message or attach something.");
}

/** A page served from this computer, any port. */
const LOOPBACK_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/;

const LOCAL_ORIGINS = new Set([
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "http://localhost:1420",
  "http://127.0.0.1:1420",
]);

export function startService({
  port,
  db,
  version,
  engines,
  projectRoots,
  llm,
  homeDir,
  ledger,
  secrets,
  dataDir,
  cacheDir = join(dataDir, "cache"),
  deviceHomes: deviceHomesRoot = join(dataDir, "device-homes"),
  serialSystem,
  telegram: telegramOptions,
  whatsapp: whatsappOptions,
  voice: voiceOptions,
  remote: remoteOptions,
  machines: machinesOptions,
  devices: devicesOptions,
  runs: runsOptions,
  jira: jiraOptions,
  loopbackOrigins = false,
  selfUpdate,
  checkout,
  retroWatch = false,
  piSessions,
  snapshots = true,
}: ServiceOptions): RunningService {
  const startedAt = new Date();
  const memorySelector = new MemorySelector(db, ledger);
  // Checkpoints of Vidar's agent are written here, so a turn can be undone after a restart.
  setSnapshotRoot(snapshots ? join(dataDir, "snapshots") : undefined);
  const roomRevisions = new Map<string, number>();
  const invalidateRooms = (users: Iterable<string>) => {
    for (const user of new Set(users)) roomRevisions.set(user, (roomRevisions.get(user) ?? 0) + 1);
    publishState();
  };
  /** The registered project a conversation's folder is in: its preferences and distilled cards are that project's (ADR 0047). */
  const projectOfFolder = (cwd: string | undefined) =>
    cwd === undefined ? undefined : projectFor(cwd, db.listProjects())?.id;
  let poolRevision = 0;
  const poolChanged = () => {
    poolRevision++;
    publishState();
  };
  /**
   * `/recall` reads the asker's own memories first, then the approved team pool items they may see, then the
   * designs they may open (ADR 0023): a design is found by what it is and what it measures.
   */
  const recallSearch = (userId: string, query: string, projectId: string | undefined) => [
    ...memories.search(userId, query, projectId),
    ...db.pool.search(userId, query, projectId).map((item) => ({
      title: item.title,
      text: item.text,
      source: `Team pool, by ${item.authorName}, approved: ${item.source}`,
    })),
    ...designs.search({ userId }, query, RECALLED_DESIGNS).map(({ design, card }) => ({
      title: `Design: ${design.name}`,
      text: card,
      source: `Design ${design.id}, revision ${design.revision}, by ${design.ownerName}`,
    })),
    ...chatImports.search(userId, query, RECALLED_IMPORTS).map((hit) => ({
      title: `Imported chat: ${hit.title}`,
      text: hit.excerpt,
      source: `Chat ${hit.chatId}, message ${hit.seq} (${hit.role}, ${hit.at.slice(0, 10)}), imported from Claude`,
    })),
  ];
  /**
   * The agent's memory with the designs its owner may open: `recall` finds them too, as `design:<id>` items
   * (forgetting one forgets nothing; designs are deleted in the app).
   */
  const withDesigns = (memory: MemoryAccess, ownerOf: () => string | undefined): MemoryAccess => {
    /** Designs and imported messages the latest recall found, so `get` can read them like cards. */
    const extras = new Map<string, MemoryItem>();
    return {
      ...memory,
      recall: async (query, limit, filter) => {
        const remembered = await memory.recall(query, limit, filter);
        const userId = ownerOf();
        // A filter (kind, tag, since) asks for cards; designs and imported chats have none of those.
        const filtered = filter !== undefined && Object.keys(filter).length > 0;
        if (userId === undefined || query.trim() === "" || filtered) return remembered;
        const room = Math.max(0, limit - remembered.length);
        const found = designs.search({ userId }, query, Math.min(RECALLED_DESIGNS, room));
        // What the user talked about in Claude before Vidar (ADR 0025), as `chat:<id>#<seq>` items.
        const said = chatImports.search(userId, query, Math.min(RECALLED_IMPORTS, room));
        const more: MemoryItem[] = [
          ...found.map(({ design, card }) => ({
            id: `design:${design.id}`,
            title: `Design: ${design.name}`,
            text: card,
            tags: ["design"],
            updatedAt: design.updatedAt,
            source: `design ${design.id}, revision ${design.revision}`,
          })),
          ...said.map((hit) => ({
            id: `chat:${hit.chatId}#${hit.seq}`,
            title: `Imported chat: ${hit.title}`,
            text: `${hit.title} (${hit.role === "user" ? "the user" : "Claude"}, ${hit.at.slice(0, 10)}): ${hit.excerpt}`,
            tags: ["imported-chat"],
            updatedAt: hit.at,
            source: `chat ${hit.chatId}, message ${hit.seq}`,
          })),
        ];
        for (const item of more) extras.set(item.id, item);
        return [...remembered, ...more].slice(0, limit);
      },
      ...(memory.get
        ? {
            get: async (ids: readonly string[]) => {
              const cards = await memory.get?.(ids.filter((id) => !extras.has(id)));
              const byId = new Map((cards ?? []).map((card) => [card.id, card]));
              return ids.flatMap((id) => {
                const item = byId.get(id) ?? extras.get(id);
                return item === undefined ? [] : [item];
              });
            },
          }
        : {}),
    };
  };
  let greetedClients = 0;
  const sockets = new Set<ServerWebSocket<Connection>>();
  /** Every open WebSocket, greeted or not, so revoking a device closes all of its connections. */
  const connected = new Set<ServerWebSocket<Connection>>();
  let engineInfo: EngineInfo[] = engines.map((e) => ({
    id: e.id,
    label: e.label,
    ok: false,
    reason: "Checking…",
  }));
  // The repositories found on this computer, from the last scan's file at once, walked again in the background.
  const repositoryScanner = new RepositoryScanner({
    roots: projectRoots,
    cacheFile: projectRoots === undefined ? join(dataDir, "repositories.json") : undefined,
    onChange: () => publishState(),
  });
  /** What new runs and chats start with: sent to the gateways or not (`gateway_forward_default`). */
  let forwardByDefault = readForwardByDefault(db);

  const status = (): ServiceStatus => ({
    serviceVersion: version,
    startedAt: startedAt.toISOString(),
    uptimeMs: Date.now() - startedAt.getTime(),
    database: { schemaVersion: db.schemaVersion, workspaces: db.countWorkspaces() },
    clients: greetedClients,
    gateways: [
      ...(telegram.configured ? ["telegram" as const] : []),
      ...(whatsapp.configured ? ["whatsapp" as const] : []),
    ],
  });

  /** Each user's layout, saved layouts and snapshots; every state frame carries the layout. */
  const layouts = new Layouts(db);
  /** Each user's preferences, kept in memory: only `preferences_set` changes them. */
  const preferences = new Map<string, Preferences>();
  const preferencesOf = (userId: string): Preferences => {
    let found = preferences.get(userId);
    if (!found) {
      found = db.getPreferences(userId) ?? DEFAULT_PREFERENCES;
      preferences.set(userId, found);
    }
    return found;
  };
  /**
   * What each user's agent remembers across chats and runs through its `memory` tool (F10); the Settings list
   * follows every change. Since ADR 0028 the same cards as the memory page (`memory_items`): one store, one
   * search (`Memories.search`), every write logged.
   */
  const memories = new Memories(db, () => publishState());
  /** Set once chats, runs and bots exist; status changes before that need no distillation. */
  let distiller: Distiller | undefined;

  /**
   * The workspace as `actor` may see it (ADR 0015). The owner sees everything; members and viewers see
   * their own runs and chats, the shared board and the runs of its tasks, their own inbox, spend, budgets
   * and devices, and only the accounts the owner shares. Gateway and worker settings are the owner's, and
   * pairing codes go only to the computer's own app.
   */
  const state = (actor: Actor): WorkspaceState => {
    const owner = actor.role === "owner";
    const mine = owner ? undefined : actor.userId;
    const projects = db.listProjects();
    const taken = new Set(projects.map((p) => pathKey(p.path)));
    const shared = db.sharedAccounts();
    const layout = layouts.get(actor.userId);
    const widget = owner ? statusWidget.view() : undefined;
    const telegramView = telegram.view();
    const whatsappView = whatsapp.view();
    return {
      projects,
      preferences: preferencesOf(actor.userId),
      runs: runs.summaries(mine),
      engines: engineInfo,
      suggestions: owner ? repositoryScanner.repositories().filter((path) => !taken.has(pathKey(path))) : [],
      homeDir,
      recentFolders: db.recentFolders(RECENT_FOLDERS, mine),
      providers: providerViews(llm),
      accounts: llm
        .accounts()
        .filter((a) => owner || shared.has(a.id))
        .map((a) => ({ ...a, shared: shared.has(a.id) })),
      chats: chats.summaries(mine),
      ...(layout === undefined ? {} : { layout }),
      budgets: ledger.budgets(mine),
      spendToday: ledger.spendToday(mine),
      schedules: owner ? scheduler.views() : [],
      health: owner ? health.items() : [],
      telegram: owner
        ? telegramView
        : { state: telegramView.state, notify: telegramView.notify, voiceReplies: false },
      whatsapp: owner
        ? whatsappView
        : { state: whatsappView.state, selfChat: false, notify: whatsappView.notify, voiceReplies: false },
      voice: voice.view(),
      forwardByDefault,
      tasks: tasks.views(),
      inbox: inbox.items(actor.userId),
      inboxUnread: inbox.unread(actor.userId),
      remote: remote.view(actor.local, mine),
      push: push.view(actor.userId),
      team: { ...team.view(actor), roomRevision: roomRevisions.get(actor.userId) ?? 0, poolRevision },
      machines: owner ? machines.view(actor.local) : { list: [] },
      worker: owner ? worker.view() : { state: "off" },
      devices: owner ? espDevices.view() : { list: [], brokers: [], signingKey: false },
      jira: owner
        ? jira.view()
        : {
            state: "off",
            intervalMinutes: JIRA_DEFAULT_INTERVAL_MINUTES,
            projectFolders: {},
            projects: [],
            statuses: {},
            ask: false,
          },
      mail: owner ? mail.view() : { accounts: [], google: {} },
      github: owner ? github.view() : { installations: [], settings: github.settings() },
      quickActions: quickActions.visibleTo(actor.userId),
      layoutTemplates: layouts.templates(actor.userId),
      layoutSnapshots: layouts.snapshots(actor.userId),
      memories: memories.views(actor.userId),
      memoryChanges: memories.changes(actor.userId),
      ...(owner ? { claudeCodeSync: claudeCodeSync.settings() } : {}),
      agentGraph: owner ? agents.graph() : { nodes: [], edges: [] },
      bots: owner ? bots.list() : [],
      goalTemplates: owner ? bots.templates() : [],
      designs: designs.visibleTo(actor),
      cad: solidcraft.view(),
      devServers: owner ? devServers.list() : [],
      talk: owner
        ? agents.talk()
        : {
            agents: [],
            threads: [],
            limits: { pairPerMinute: TALK_PAIR_PER_MINUTE, withoutOwner: TALK_WITHOUT_OWNER },
          },
      reach: owner
        ? reports.view()
        : { settings: DEFAULT_REACH_SETTINGS, reports: [], escalations: [], held: 0, quietNow: false },
      engineering: owner
        ? engineering.view()
        : { settings: DEFAULT_ENGINEERING_SETTINGS, ci: [], pullRequests: [] },
      field: owner
        ? field.view({
            settings: scanner.settings(),
            rollouts: rollouts.list(),
            lastScanAt: scanner.lastScanAt,
            ops: fieldOps.view(),
            infra: {
              settings: infra.settings(),
              ...(infra.reading ? { reading: infra.reading } : {}),
            },
          })
        : {
            sites: [],
            boxes: [],
            maintenance: [],
            incidents: [],
            infra: { settings: DEFAULT_INFRA_SETTINGS },
            // A technician on the team sees the work orders they are sent on, to report back.
            ops: {
              workOrders: fieldOps.view().workOrders.filter((o) => o.technicianId === actor.userId),
              notices: [],
              stock: [],
            },
            settings: DEFAULT_FIELD_SETTINGS,
            rollouts: [],
          },
      ...(widget ? { statusWidget: widget } : {}),
      ...(owner
        ? {
            planReminders: planReminders.get(),
            gates: gates.get(),
            commandRules: commandRules.get(),
            mcpServers: mcpServers.views(),
            tester: tester.view(),
            findings: findings.views(),
            retro: retro.view(),
            retroFindings: retro.views(),
          }
        : {}),
    };
  };
  const logins = new LoginRelay(llm);
  /** The Git client's running actions, so a fetch or push can be cancelled. */
  const gitOperations = new GitOperations();

  /** The model list depends on accounts; recomputed (local servers are queried) only when accounts change. */
  let modelsCache: Promise<ServiceMessage> | undefined;
  /** The models last listed, for what is decided without waiting (`defaultModel`). */
  let knownModels: readonly { ref: string }[] = [];
  const modelsMessage = () => {
    modelsCache ??= llm
      .models()
      .then((models): ServiceMessage => {
        knownModels = models;
        return { type: "models", models };
      })
      .catch((error: unknown): ServiceMessage => {
        console.error("Listing models failed:", error);
        return { type: "models", models: [] };
      });
    return modelsCache;
  };
  /**
   * The model Vidar's own agent takes when none is named (a schedule or a task an agent made without one, a
   * new device chat or bot): the newest version of the line the owner's latest chat runs on, else the first
   * model offered (`model-lines.ts`). Undefined while no account offers a model.
   */
  const defaultModel = (): string | undefined => {
    const last = db.listChats(1, OWNER_USER_ID)[0]?.model;
    // Not listed yet (the service just started): the latest chat's model as it is.
    if (knownModels.length === 0) return last;
    return (last ? newestModel(knownModels, last) : undefined) ?? currentModels(knownModels)[0]?.ref;
  };
  /** The same once the models are listed; with nothing to go by, the accounts are asked again. */
  const listedDefaultModel = async (): Promise<string | undefined> => {
    await modelsMessage();
    return defaultModel() ?? currentModels(await llm.models())[0]?.ref;
  };
  const accountsChanged = () => {
    modelsCache = undefined;
    publishState();
    void modelsMessage().then(publish);
  };
  /**
   * Offers the models the providers started serving after the catalog was written (`discover.ts` in
   * `@vidar/llm`): at start, every few hours and when an account is added.
   */
  const refreshModels = () =>
    void llm
      .refreshModels?.()
      .then(({ changed, failed }) => {
        for (const failure of failed) console.warn("Listing models failed:", failure);
        if (!changed) return;
        modelsCache = undefined;
        void modelsMessage().then(publish);
      })
      .catch((error: unknown) => console.warn("Refreshing models failed:", error));
  refreshModels();
  // Listed once at start: a run that names no model is given one without waiting (`defaultModel`).
  void modelsMessage();
  const modelRefresh = setInterval(refreshModels, MODEL_REFRESH_HOURS * 3_600_000);

  const send = (ws: ServerWebSocket<Connection>, message: ServiceMessage) => ws.send(JSON.stringify(message));
  /** Who a socket acts for: the owner on loopback, else its device's user; undefined once they were removed. */
  const actorOf = (ws: ServerWebSocket<Connection>): Actor | undefined =>
    ws.data.userId === undefined ? LOCAL_OWNER : team.actor(ws.data.userId);
  /**
   * To every greeted client that may see it: the computer's own app always, a remote one when `visible`
   * says so for its user (everyone without it).
   */
  const publish = (message: ServiceMessage, visible?: (actor: Actor) => boolean) => {
    const frame = JSON.stringify(message);
    server.publish(CLIENTS_TOPIC, frame);
    for (const ws of sockets) {
      if (ws.data.userId === undefined) continue;
      const actor = actorOf(ws);
      if (actor && (!visible || visible(actor))) ws.send(frame);
    }
  };
  const runVisible = (runId: string) => (actor: Actor) =>
    team.canSeeRun(actor, { id: runId, ownerUserId: runs.ownerOf(runId) ?? OWNER_USER_ID });
  const chatVisible = (chatId: string) => (actor: Actor) =>
    team.canSeeChat(actor, chats.ownerOf(chatId) ?? OWNER_USER_ID);
  /** Gateways are the owner's channels: they hear about the owner's runs, chats and items only. */
  const ownersRun = (runId: string) => runs.ownerOf(runId) === OWNER_USER_ID;
  const ownersChat = (chatId: string) => chats.ownerOf(chatId) === OWNER_USER_ID;

  // Coalesces bursts (a usage event right after a status change) into one state frame per user. A frame is
  // the whole state, so once a burst runs past `STATE_BURST` frames (a distillation writing card after card,
  // ADR 0049) at most one goes out every `STATE_EVERY_MS`, the last one always: hundreds of large frames a
  // second filled a slow window's socket until the service dropped frames, the last progress among them.
  let stateQueued = false;
  let stateSentAt = 0;
  /** Frames sent in the burst going on: each one less than two `STATE_EVERY_MS` after the one before. */
  let stateBurst = 0;
  let stateTimer: ReturnType<typeof setTimeout> | undefined;
  let stateClosed = false;
  const publishState = () => {
    if (stateQueued || stateClosed) return;
    stateQueued = true;
    const wait = stateBurst >= STATE_BURST ? stateSentAt + STATE_EVERY_MS - Date.now() : 0;
    if (wait <= 0) queueMicrotask(sendState);
    else {
      stateTimer = setTimeout(sendState, wait);
      stateTimer.unref?.();
    }
  };
  function sendState(): void {
    stateTimer = undefined;
    stateQueued = false;
    if (stateClosed) return;
    const now = Date.now();
    stateBurst = now - stateSentAt < 2 * STATE_EVERY_MS ? stateBurst + 1 : 0;
    stateSentAt = now;
    server.publish(
      CLIENTS_TOPIC,
      JSON.stringify({ type: "state", state: state(LOCAL_OWNER) } satisfies ServiceMessage),
    );
    const frames = new Map<string, string>();
    for (const ws of sockets) {
      const actor = ws.data.userId === undefined ? undefined : actorOf(ws);
      if (!actor) continue;
      let frame = frames.get(actor.userId);
      if (frame === undefined) {
        frame = JSON.stringify({ type: "state", state: state(actor) } satisfies ServiceMessage);
        frames.set(actor.userId, frame);
      }
      ws.send(frame);
    }
  }

  const team = new Team(db, publishState);
  /** Designs made in the CAD pane (ADR 0023) and the SolidCraft editor that shows them. */
  const designs = new Designs(db.designs, (userId) => team.name(userId), publishState);
  /** Circuit boards (ADR 0027): designs of kind `board`, compiled with tscircuit in a worker. */
  /** The parts library boards use (phase 5): photos and models under `<data>/pcb/parts`. */
  const parts = new Parts({ store: db.parts, dir: join(dataDir, "pcb", "parts"), secrets });
  const boards = new Boards(designs, new WorkerCompiler(), (source) => parts.expand(source));
  // Claude Code sessions in the temp folder are throwaway work (ADR 0047), unless home itself is in there.
  const tempDir = realpathSync.native(tmpdir());
  const homeInTemp = pathKey(realpathSync.native(homeDir)).startsWith(pathKey(tempDir));
  const chatImports = new ChatImports(
    db,
    db.imports,
    publishState,
    undefined,
    homeInTemp ? undefined : tempDir,
  );
  // Claude Code's folder (ADR 0029); Claude Code honours CLAUDE_CONFIG_DIR in place of ~/.claude.
  const claudeCodeDir = process.env.CLAUDE_CONFIG_DIR || join(homeDir, ".claude");
  const claudeCodeSync = new ClaudeCodeSync(db, chatImports, memories, claudeCodeDir, publishState);
  // SolidCraft is downloaded once per computer; a copy this data folder downloaded before moves there.
  const solidcraftDir = join(cacheDir, "solidcraft");
  const adopted = adoptDownloads(join(dataDir, "solidcraft"), solidcraftDir);
  if (adopted.length > 0) console.log(`SolidCraft moved to the shared cache: ${adopted.join(", ")}`);
  const solidcraft = new SolidCraft({ dir: solidcraftDir, changed: publishState });
  /** Designs no window holds, and files in and out (phase 5): SolidCraft's command-line program. */
  const headless = new HeadlessCad({
    dir: join(dataDir, "solidcraft", "sessions"),
    designs,
    cli: () => solidcraft.prepareCli(),
  });
  /** Where a design is exported when no folder is named: `Designs` in the home folder. */
  const exportPath = (name: string, format: keyof typeof EXPORT_FORMATS, folder?: string) =>
    join(
      folder ? resolveFolder(folder) : join(homeDir, "Designs"),
      `${fileNameOf(name)}.${EXPORT_FORMATS[format]}`,
    );
  /** A window of this user is open (on this computer or a paired device). */
  const hasWindow = (userId: string) => [...sockets].some((ws) => actorOf(ws)?.userId === userId);
  /** The agent's calls into the CAD pane that holds a design (phase 2). */
  const cadRelay = new CadRelay<ServerWebSocket<Connection>>((ws, message) =>
    send(ws, { type: "cad_call", ...message }),
  );
  /**
   * The cad_* tools of a conversation: the designs its owner may open, made in (and bound to) a chat. A call
   * waits for a window's CAD pane to hold the design: the tools ask the app to open one with a `design`
   * event, and the first design ever opened downloads SolidCraft first.
   */
  const cadAccessFor = (
    ownerOf: () => string | undefined,
    conversation: { kind: "chat" | "run"; id: string },
  ): CadAccess => {
    const actor = (): Actor => {
      const userId = ownerOf() ?? OWNER_USER_ID;
      return team.actor(userId) ?? { userId, role: "viewer", local: false };
    };
    const info = (d: DesignSummary): CadDesignInfo => ({
      id: d.id,
      name: d.name,
      description: d.description,
      revision: d.revision,
      ownerName: d.ownerName,
      sharing: d.sharing,
      updatedAt: d.updatedAt,
      here: d.chatId !== undefined && d.chatId === conversation.id,
    });
    return {
      list: async (query) =>
        query?.trim()
          ? designs.search(actor(), query, 20).map(({ design }) => info(design))
          : designs
              .visibleTo(actor())
              .map(info)
              .sort((a, b) => Number(b.here) - Number(a.here)),
      details: async (designId) => designs.details(actor(), designId),
      create: async ({ name, description }) => {
        const id = designs.create(actor(), {
          name,
          ...(conversation.kind === "chat" ? { chatId: conversation.id } : {}),
        });
        if (description) designs.set(actor(), { designId: id, description });
        return info(designs.summary(actor(), id));
      },
      get: async (designId) => info(designs.summary(actor(), designId)),
      describe: async (designId, description) => designs.set(actor(), { designId, description }),
      comments: async (designId) => designs.comments(actor(), designId),
      reply: async (commentId, text) => designs.reply(actor(), commentId, text, true),
      resolve: async (commentId, note) => designs.resolve(actor(), commentId, true, note, true),
      holds: (designId) => cadRelay.held(designId),
      call: async (designId, call, signal) => {
        const who = actor();
        const record = designs.record(who, designId);
        if (record.kind === "board")
          throw new RequestError("This design is a circuit board: work on it with the pcb_* tools.");
        if (!Designs.canEdit(who, record))
          throw new RequestError("This design may be looked at but not changed.");
        if (cadRelay.held(designId)) return cadRelay.call(designId, call);
        // Already worked on without a window: go on there until a pane takes the design.
        if (headless.active(designId)) return headless.call(who, designId, call);
        if (hasWindow(who.userId)) {
          if (!solidcraft.ready) await solidcraft.prepare();
          const opened = await cadRelay.waitForHolder(designId, CAD_PANE_WAIT_MS, signal).then(
            () => true,
            () => false,
          );
          if (opened) return cadRelay.call(designId, call);
        }
        return headless.call(who, designId, call);
      },
      exportTo: async (designId, format, path) => {
        const design = designs.summary(actor(), designId);
        return headless.exportTo(
          actor(),
          designId,
          format,
          path ?? exportPath(design.name, format, design.folder),
        );
      },
      importFile: async (path, name) =>
        info(
          designs.summary(
            actor(),
            await headless.importFile(actor(), path, {
              ...(name ? { name } : {}),
              ...(conversation.kind === "chat" ? { chatId: conversation.id } : {}),
            }),
          ),
        ),
      boards: boardAccess(actor, info, conversation),
    };
  };
  /**
   * The pcb_* tools of a conversation (ADR 0027): the boards its owner may open. The service holds every
   * board, so the agent's steps need no window; the pane shows each one as it lands.
   */
  const boardAccess = (
    actor: () => Actor,
    info: (d: DesignSummary) => CadDesignInfo,
    conversation: { kind: "chat" | "run"; id: string },
  ): BoardAccess => {
    const board = (designId: string): CadDesignInfo => {
      const summary = designs.summary(actor(), designId);
      if (summary.kind !== "board")
        throw new RequestError("This design is a CAD part: work on it with the cad_* tools.");
      return info(summary);
    };
    const state = (view: BoardView): BoardState => ({
      revision: view.revision,
      source: view.source,
      nets: netsOf(view.circuit),
      problems: view.issues.map((i) => ({
        level: i.level,
        ...(i.category ? { category: i.category } : {}),
        message: i.message,
      })),
      ms: view.ms,
    });
    return {
      list: async (query) =>
        (query?.trim()
          ? designs.search(actor(), query, 40).map(({ design }) => design)
          : designs.visibleTo(actor())
        )
          .filter((d) => d.kind === "board")
          .map(info)
          .sort((a, b) => Number(b.here) - Number(a.here)),
      details: async (designId) => {
        board(designId);
        return designs.details(actor(), designId);
      },
      create: async ({ name, description }) => {
        const id = designs.create(actor(), {
          name,
          kind: "board",
          ...(conversation.kind === "chat" ? { chatId: conversation.id } : {}),
        });
        if (description) designs.set(actor(), { designId: id, description });
        return board(id);
      },
      get: async (designId) => board(designId),
      describe: async (designId, description) => {
        board(designId);
        designs.set(actor(), { designId, description });
      },
      read: async (designId) => state(await boards.view(actor(), designId)),
      edit: async (designId, ops, step) => {
        const who = actor();
        if (!Designs.canEdit(who, designs.record(who, designId)))
          throw new RequestError("This board may be looked at but not changed.");
        return state((await boards.edit(who, { designId, ops, summary: step }, "agent")).view);
      },
      picture: async (designId, view) => boards.picture(actor(), designId, view),
      simulate: async (designId, setup) => {
        board(designId);
        const { simulation, picture } = await boards.simulate(actor(), designId, setup, { plot: true });
        return { text: describeResult(simulation), ...(picture ? { picture } : {}) };
      },
      comments: async (designId) => {
        board(designId);
        return designs.comments(actor(), designId);
      },
      reply: async (commentId, text) => designs.reply(actor(), commentId, text, true),
      resolve: async (commentId, note) => designs.resolve(actor(), commentId, true, note, true),
      files: {
        export: (designId, format, folder) => exportBoard(actor(), board(designId).id, format, folder),
        kicadCheck: async (designId) =>
          (await kicadCheck(actor(), board(designId).id)).map((i) => ({
            level: i.level,
            ...(i.category ? { category: i.category } : {}),
            message: i.message,
          })),
        importKicad: async (path, name) =>
          board(
            await importBoard(
              actor(),
              path,
              name,
              conversation.kind === "chat" ? conversation.id : undefined,
            ),
          ),
      },
      parts: {
        search: (query, source) => parts.search(query, source),
        import: async (source, sourceId) => parts.get(await parts.import(source, sourceId)),
        list: async () => parts.list(),
        get: async (partId) => parts.get(partId),
        makeModel: async (partId) => {
          const part = parts.get(partId);
          const name = `${part.name} 3D model`;
          const designId = designs.create(actor(), {
            name,
            ...(conversation.kind === "chat" ? { chatId: conversation.id } : {}),
          });
          designs.set(actor(), {
            designId,
            description: `3D model of the part ${part.name}${part.package ? ` (${part.package})` : ""} for circuit boards: origin at the part's centre on the board's surface, z up, millimetres.`,
          });
          return { designId, name };
        },
        linkModel: (partId, designId) => linkPartModel(actor(), partId, designId),
      },
    };
  };
  /** Writes a board's files to a folder (default `Boards/<name>` in the home folder); the folder. */
  const exportBoard = async (
    who: Actor,
    designId: string,
    format: BoardFileFormat,
    folder?: string,
  ): Promise<string> => {
    const design = designs.summary(who, designId);
    const target = folder ? resolveFolder(folder) : join(homeDir, "Boards", fileStem(design.name));
    const files = await boards.files(who, designId, format);
    mkdirSync(target, { recursive: true });
    for (const [file, body] of Object.entries(files)) await Bun.write(join(target, file), body);
    return target;
  };
  /** KiCad's own DRC and ERC on the board's exported KiCad project, when KiCad is installed. */
  const kicadCheck = async (who: Actor, designId: string): Promise<BoardIssue[]> => {
    const cli = findKicadCli();
    if (!cli)
      throw new RequestError(
        "KiCad is not installed on this computer, so its checks cannot run; Vidar's own DRC and ERC still do.",
      );
    const folder = mkdtempSync(join(tmpdir(), "vidar-kicad-"));
    try {
      const files = await boards.files(who, designId, "kicad");
      for (const [file, body] of Object.entries(files)) await Bun.write(join(folder, file), body);
      const pcb = Object.keys(files).find((f) => f.endsWith(".kicad_pcb"));
      const sch = Object.keys(files).find((f) => f.endsWith(".kicad_sch"));
      const run = async (args: string[], report: string, check: "drc" | "erc") => {
        const child = Bun.spawn([cli, ...args], { cwd: folder, stdout: "pipe", stderr: "pipe" });
        await child.exited;
        const file = Bun.file(join(folder, report));
        return (await file.exists()) ? kicadIssues(await file.json(), check) : [];
      };
      return [
        ...(pcb
          ? await run(["pcb", "drc", "--format", "json", "--output", "drc.json", pcb], "drc.json", "drc")
          : []),
        ...(sch
          ? await run(["sch", "erc", "--format", "json", "--output", "erc.json", sch], "erc.json", "erc")
          : []),
      ];
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
  /** A KiCad board file (and its schematic beside it) brought in as a new circuit board. */
  const importBoard = async (who: Actor, path: string, name?: string, chatId?: string): Promise<string> => {
    const file = resolveFile(path);
    if (!/\.kicad_pcb$/i.test(file)) throw new RequestError("Bring in a KiCad board: a .kicad_pcb file.");
    const files: Record<string, string> = { [basename(file)]: await Bun.file(file).text() };
    const schematic = file.replace(/\.kicad_pcb$/i, ".kicad_sch");
    if (await Bun.file(schematic).exists()) files[basename(schematic)] = await Bun.file(schematic).text();
    const { source } = await boardFromKicad(files);
    return boards.create(who, {
      name: name ?? basename(file).replace(/\.kicad_pcb$/i, ""),
      source,
      ...(chatId ? { chatId } : {}),
    });
  };
  /** Exports a CAD design as GLB with SolidCraft's command-line program and keeps it as a part's model. */
  const linkPartModel = async (who: Actor, partId: string, designId: string): Promise<void> => {
    parts.get(partId);
    if (designs.record(who, designId).kind !== "cad")
      throw new RequestError("A part's model is a CAD design.");
    const file = join(dataDir, "pcb", "parts", `${partId}-export.glb`);
    const written = await headless.exportTo(who, designId, "glb", file);
    parts.setModel(partId, new Uint8Array(await Bun.file(written).arrayBuffer()), "glb", designId);
    await Bun.file(written)
      .delete()
      .catch(() => undefined);
  };

  /** Pages of artifacts, kept in memory for the app's preview iframes (`/artifacts/<token>`). */
  const artifactPreviews = new ArtifactPreviews();
  /** The built web app, look-only, for the tester bot (ADR 0042 §3B). */
  const lookPages = new LookPages(remoteOptions?.webRoot ?? WEB_ROOT);
  /** The tester bot's test Vidar, settings and rounds (ADR 0042). */
  const tester = new Tester({
    db,
    folder: join(dataDir, "tester"),
    changed: () => publishState(),
    lookUrl: () =>
      lookPages.available && server.port !== undefined ? lookPages.url(server.port) : undefined,
  });
  /** Web interfaces shown in the preview pane, each origin through a loopback proxy with the bridge (ADR 0026). */
  const uiPreviews = new UiPreviews(
    [...LOCAL_ORIGINS],
    // The service's own artifact pages are shown as they are, sandboxed, with the bridge inline.
    (url) =>
      (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
      Number(url.port) === server.port &&
      url.pathname.startsWith(ARTIFACT_PATH),
  );
  /** The agent's calls into the preview pane that holds a conversation's preview (phase 2). */
  const uiRelay = new UiRelay<ServerWebSocket<Connection>>((ws, message) =>
    send(ws, { type: "ui_call", ...message }),
  );
  /** UI pins: the owner's, as the preview pane is (`ui_pins` frames go to owner windows). */
  const uiPins = new UiPins(db.uiPins, (conversation, pins) =>
    publish({ type: "ui_pins", conversation, pins }, (actor) => actor.role === "owner"),
  );
  /** Recorded flows, the owner's like the pins. */
  const uiFlows = new UiFlows(db.uiFlows, (conversation, flows) =>
    publish({ type: "ui_flows", conversation, flows }, (actor) => actor.role === "owner"),
  );
  /** Dev servers started from Vidar (phase 4), kept while the service runs. */
  const devServers = new DevServers(publishState);
  /** How long starting a dev server waits for it to print its address. */
  const DEV_SERVER_WAIT_MS = 60_000;
  const devInfo = (view: DevServerView) => ({
    id: view.id,
    script: view.script,
    command: view.command,
    status: view.status,
    ...(view.url ? { url: view.url } : {}),
    ...(view.lastLine ? { lastLine: view.lastLine } : {}),
  });
  /** Pages no window holds, and screenshots a window cannot take (phase 3): a headless Edge or Chrome. */
  const headlessUi = new HeadlessPreviews({
    dir: join(dataDir, "preview-browser"),
    toProxy: (url) => uiPreviews.open(url),
    toUpstream: (url) => uiPreviews.upstreamOf(url) ?? url,
  });
  /** A call in the pane; a screenshot the app could not take is taken beside it, at the same address. */
  const inPane = async (conversation: string, call: UiCall): Promise<unknown> => {
    const result = await uiRelay.call(conversation, call);
    const answer = (result ?? {}) as { fallback?: unknown; url?: unknown; width?: unknown; height?: unknown };
    if (call.op !== "screenshot" || answer.fallback !== true || typeof answer.url !== "string") return result;
    const size = {
      width: typeof answer.width === "number" ? answer.width : 1280,
      height: typeof answer.height === "number" ? answer.height : 800,
    };
    return headlessUi.mirror(answer.url, size, call.maxWidth);
  };
  /**
   * The ui_* tools of a conversation (the owner's only): the preview pane that holds its page, as the CAD
   * pane is a design's live session; with no pane, the headless browser. A conversation already worked on
   * headless goes on there until a pane takes it over.
   */
  const uiAccessFor = (conversation: string, options: { headless?: boolean } = {}): UiAccess => ({
    holds: () => !options.headless && uiRelay.held(conversation),
    call: async (call, signal) => {
      // A bot working in the background (the tester) never takes over the owner's pane.
      if (options.headless) return headlessUi.call(conversation, call);
      if (uiRelay.held(conversation)) return inPane(conversation, call);
      if (headlessUi.active(conversation)) return headlessUi.call(conversation, call);
      if (hasWindow(OWNER_USER_ID)) {
        // The tool asked the app to open the pane (a `preview` event): wait a moment for it to attach.
        const opened = await uiRelay.waitForHolder(conversation, UI_PANE_WAIT_MS, signal).then(
          () => true,
          () => false,
        );
        if (signal?.aborted) throw new RequestError("Stopped.");
        if (opened) return inPane(conversation, call);
      }
      return headlessUi.call(conversation, call);
    },
    pins: async () => pinsText(uiPins.list(conversation)),
    resolve: async (numbers, note) => {
      const resolved = uiPins.resolve(conversation, numbers, note);
      // The resolved elements as they look now, beside how they looked when pinned; never in the way.
      void pictureResolved(conversation, resolved);
      return resolved.map((pin) => pin.n);
    },
    flows: {
      list: async () => flowsText(uiFlows.list(conversation)),
      run: async (name, signal) => {
        const flow = uiFlows.named(conversation, name);
        if (!flow) {
          const names = uiFlows.list(conversation).map((f) => `"${f.name}"`);
          throw new RequestError(
            `No flow named "${name}"${names.length > 0 ? `; the flows are ${names.join(", ")}` : ""}.`,
          );
        }
        const access = uiAccessFor(conversation, options);
        const outcome = await runFlow(flow, (call) => access.call(call, signal), signal);
        return { ok: !outcome.failed, text: outcomeText(flow, outcome) };
      },
      save: async (name, start, steps) => {
        uiFlows.save(conversation, { name, start, steps, by: "agent" });
      },
    },
    devServer: {
      scripts: async (folder) => devScripts(folder),
      list: async (folder) =>
        devServers
          .list()
          .filter((view) => view.folder === folder)
          .map(devInfo),
      start: async (folder, script) => {
        const started = devServers.start(folder, script);
        return devInfo(await devServers.ready(started.id, DEV_SERVER_WAIT_MS));
      },
      stop: async (id) => devServers.stop(id),
      logs: async (id) => devServers.logs(id),
    },
  });
  /**
   * Pictures each resolved pin's element where the page is open now (the pane, or the headless tab), once the
   * dev server has had a moment to reload; a pin on another page, or one whose element is gone, gets none.
   */
  const pictureResolved = async (conversation: string, pins: readonly UiPin[]) => {
    if (pins.length === 0 || (!uiRelay.held(conversation) && !headlessUi.active(conversation))) return;
    await Bun.sleep(1_000);
    for (const pin of pins) {
      try {
        const call: UiCall = { op: "screenshot", selector: pin.element.selector, maxWidth: 480 };
        const shot = (
          uiRelay.held(conversation)
            ? await uiRelay.call(conversation, call, 15_000)
            : await headlessUi.call(conversation, call)
        ) as { image?: unknown; url?: unknown } | undefined;
        if (typeof shot?.image !== "string" || typeof shot.url !== "string") continue;
        const at = new URL(shot.url);
        const page = at.pathname.startsWith("/artifacts/")
          ? `artifact:${at.searchParams.get("artifact")}`
          : at.origin + at.pathname;
        if (page === pin.page) uiPins.setAfter(pin.id, shot.image);
      } catch {
        // No picture this time; the pin is resolved all the same.
      }
    }
  };
  /** The folder a conversation works in. */
  const conversationFolder = (conversation: string): string => {
    const [kind, id = ""] = conversation.split(/:(.*)/s);
    const folder = kind === "chat" ? db.getChat(id)?.cwd : db.getRun(id)?.cwd;
    if (!folder) throw new RequestError("This conversation no longer exists.");
    return resolveFolder(folder);
  };
  /** A conversation the caller may see, as `chat:<id>` or `run:<id>`; refused when it does not exist. */
  const previewConversation = (actor: Actor, conversation: string): string => {
    const [kind, id = ""] = conversation.split(/:(.*)/s);
    if (kind === "chat") {
      const chat = db.getChat(id);
      if (chat && team.canSeeChat(actor, chat.ownerUserId)) return conversation;
    } else if (kind === "run") {
      const owner = runs.ownerOf(id);
      if (owner !== undefined && team.canSeeRun(actor, { id, ownerUserId: owner })) return conversation;
    }
    throw new RequestError("This conversation no longer exists.");
  };
  const canSeePreview = (actor: Actor, conversation: string): boolean => {
    try {
      previewConversation(actor, conversation);
      return true;
    } catch {
      return false;
    }
  };
  const consultations = new Consultations(llm);
  const quickActions = new QuickActions(db, publishState);
  const statusWidget = new StatusWidget({ db, cwd: homeDir, changed: publishState });
  const planReminders = new PlanReminders(db);
  const gates = new Gates(db);
  const commandRules = new CommandRules(db);
  // The owner's MCP servers and those projects propose (ADR 0051): each a tool group of the owner's agents.
  const mcpServers = new McpServers({ db, secrets, onChange: publishState });
  const machines = new Machines(db, publishState, consultations, machinesOptions);
  const runControls = new RunControls(db, homeDir);

  const runs = new RunManager(
    db,
    engines,
    {
      event: (runId, stored) => {
        publish({ type: "run_event", runId, ...stored }, runVisible(runId));
        // Gateways first: they ask the scheduler whether a run's result is a schedule's to report.
        if (ownersRun(runId)) for (const gateway of gateways()) gateway.runEvent(runId, stored.event);
        scheduler.runEvent(runId, stored.event);
        tasks.runEvent(runId, stored.event);
        peerTasks.runEvent(runId, stored.event);
        inbox.runEvent(runId, stored.event);
        agents.event("run", runId, stored.event);
        if (stored.event.kind === "status") {
          agents.status("run", runId, stored.event.status);
          distiller?.status(`run:${runId}`, stored.event.status);
        }
        // A run the main service forwarded to this computer reports back to it.
        worker.runEvent(runId, stored.event);
      },
      raw: (runId, line) => {
        for (const ws of sockets) if (ws.data.rawRuns.has(runId)) send(ws, { type: "run_raw", runId, line });
        worker.runRaw(runId, line);
      },
      stream: (runId, stream, text) =>
        publish(
          { type: "agent_stream", target: { kind: "run", id: runId }, stream, text },
          runVisible(runId),
        ),
      changed: publishState,
    },
    homeDir,
    () => forwardByDefault,
    machines,
    { ...runsOptions, controls: (runId) => runControls.controls(runId), defaultModel },
  );

  /**
   * Each ESP device's home folder (ADR 0035): its events, journal, memory, notebook and protocol reports as
   * files. Writing there never stops what a device or chat does: a failure is logged and dropped.
   */
  const deviceHomes = new DeviceHomes({ root: deviceHomesRoot });
  const inHome = (what: string, write: () => void) => {
    try {
      write();
    } catch (error) {
      console.error(`Writing a device home (${what}) failed:`, error);
    }
  };
  /** Web Push to paired phones (ADR 0039): the same news Telegram gets, while the phone app is closed. */
  const push = new WebPush({
    store: db.push,
    secrets,
    deviceName: (id) => db.listDevices().find((device) => device.id === id)?.name,
    changed: publishState,
  });
  void push.start().catch((error: unknown) => {
    console.error("Web Push could not load its key:", error);
  });
  /** ESP devices (ADR 0017): owner-only, told to the owner's clients, the device's chat and its topic. */
  const espDevices = new DeviceManager({
    db,
    secrets,
    dataDir,
    options: devicesOptions ?? {},
    listener: {
      changed: publishState,
      event: (deviceId, event) => {
        publish({ type: "device_event", deviceId, event }, (actor) => actor.role === "owner");
        serialHub.deviceEvent(deviceId, event);
        inHome("event", () => {
          deviceHomes.event(deviceId, event);
          deviceHomes.label(deviceId, event);
          const row = event.name === "online" ? espDevices.get(deviceId) : undefined;
          if (row) deviceHomes.describe(row);
        });
        field.record(deviceId, event);
        scanner.event(deviceId, event);
        rollouts.event(deviceId, event);
        // A device with its agent on wakes it; the agent gets the event itself instead of a note. A box in
        // maintenance is left alone: someone is working on it.
        if (!field.maintenanceOf({ deviceId })) deviceAgents.event(deviceId, event);
        const device = espDevices.get(deviceId);
        const text = device && deviceEventText(device.label, event);
        if (!device || !text) return;
        if (device.chatId && db.getChat(device.chatId) && !deviceAgents.view(deviceId).enabled)
          chats.note(device.chatId, text);
        void telegram.deviceNews(deviceId, device.label, text);
        void push.notify(OWNER_USER_ID, {
          topic: "devices",
          title: device.label,
          body: text,
          tag: `device:${deviceId}`,
          view: { page: "device", deviceId },
        });
      },
      added: (deviceId) => {
        void telegram.syncTopics();
        inHome("added", () => deviceAgents.home(deviceId));
        // Every device gets its own bot (ADR 0032), off until the owner turns it on.
        void deviceAgents.adopt(deviceId).catch((error: unknown) => {
          console.error(`The agent of device ${deviceId} could not be made:`, error);
        });
      },
      renamed: (deviceId) => {
        void telegram.renameTopic(deviceId);
        const device = espDevices.get(deviceId);
        if (device) bots.deviceRenamed(deviceId, device.label);
        if (device) inHome("renamed", () => deviceHomes.describe(device));
      },
      removed: (deviceId) => telegram.forgetDevice(deviceId),
    },
  });
  /** Device cameras through the service (ADR 0035 phase 5): a random path per start, the owner's only. */
  const cameraFeeds = new CameraFeeds({ homes: deviceHomes, devices: espDevices });
  /** Boards on USB (ADR 0035 phase 3): monitors on linked ports, reset, identify and esptool. */
  const serialHub = new SerialHub({
    system: serialSystem ?? systemSerial,
    homes: deviceHomes,
    devices: {
      list: () => espDevices.list(),
      get: (deviceId) => espDevices.get(deviceId),
    },
    publish: (deviceId, lines) =>
      publish({ type: "device_serial", deviceId, lines }, (actor) => actor.role === "owner"),
    changed: publishState,
  });
  /**
   * A device's own chat, with the model of the latest chat, else the first model the accounts offer (as a new
   * chat in the app picks): started by the first message in its topic, or opened empty from the Devices page
   * (`text` undefined), which reuses the one it already has.
   */
  const startDeviceChat = async (deviceId: string, text?: string): Promise<string> => {
    const device = espDevices.get(deviceId);
    if (!device) throw new RequestError("This device was removed from Vidar.");
    if (text === undefined && device.chatId && db.getChat(device.chatId)) return device.chatId;
    // Its bot's chat is the device's chat (ADR 0032): the bot makes it with its own model and folder.
    const bot = text === undefined ? bots.botOfDevice(deviceId) : undefined;
    if (bot) return bots.chatOf(bot.id);
    // Only the model: the latest chat's account was picked for that chat, and copying it would pin every
    // device chat to one account instead of the provider's rotation.
    const source = { model: await listedDefaultModel(), accountId: undefined };
    if (!source.model)
      throw new RequestError(
        "No model to use yet: add an account in Settings › Accounts, then open this chat again.",
      );
    return chats.create({
      model: source.model,
      ...(source.accountId ? { accountId: source.accountId } : {}),
      ...(text === undefined ? {} : { text }),
      title: device.label,
      context: espDevices.chatContext(deviceId),
      linked: (chatId) => espDevices.setChat(deviceId, chatId),
      // Written from the device's topic, so answered there, like the gateway's own chat.
      forward: true,
    });
  };

  const chats: ChatManager = new ChatManager(
    db,
    llm,
    {
      message: (chatId, message) => {
        publish({ type: "chat_message", chatId, message }, chatVisible(chatId));
        // A device's chat is journaled in its home: every wake, tool call and answer (ADR 0035).
        const homeDevice = espDevices.count === 0 ? undefined : espDevices.deviceOfChat(chatId);
        if (homeDevice) inHome("journal", () => deviceHomes.journal(homeDevice.id, message));
        if (ownersChat(chatId)) for (const gateway of gateways()) gateway.chatMessage(chatId, message);
        scheduler.chatMessage(chatId, message);
        inbox.chatMessage(chatId, message);
        calls.chatMessage(chatId, message);
        if (message.role === "event" && message.event) agents.event("chat", chatId, message.event);
        // A bot hears its chat's events, errors and answers: what it does now and how its turn ended.
        bots.chatMessage(chatId, message);
      },
      thinking: (chatId, text) =>
        publish(
          { type: "agent_stream", target: { kind: "chat", id: chatId }, stream: "thinking", text },
          chatVisible(chatId),
        ),
      delta: (chatId, text) => {
        publish({ type: "chat_delta", chatId, text }, chatVisible(chatId));
        if (ownersChat(chatId)) for (const gateway of gateways()) gateway.chatDelta(chatId, text);
        calls.chatDelta(chatId, text);
      },
      deleted: (chatId) => {
        // Only an id: whoever held the chat drops it.
        publish({ type: "chat_deleted", chatId });
        inbox.chatDeleted(chatId);
        calls.chatDeleted(chatId);
      },
      status: (chatId, chatStatus) => {
        if (ownersChat(chatId)) for (const gateway of gateways()) gateway.chatStatus(chatId, chatStatus);
        scheduler.chatStatus(chatId, chatStatus);
        calls.chatStatus(chatId, chatStatus);
        bots.chatStatus(chatId, chatStatus);
        agents.status("chat", chatId, chatStatus);
        distiller?.status(`chat:${chatId}`, chatStatus);
      },
      changed: publishState,
    },
    homeDir,
    () => forwardByDefault,
    // Everyone's agent gets the memory of whoever owns the chat at each call (a hand-over moves it).
    // Devices, other computers and Jira are the owner's: only the owner's chats get their tools, once set up.
    (row) => {
      const memory = withDesigns(
        memories.accessFor(
          () => chats.ownerOf(row.id),
          `chat:${row.id}`,
          () => projectOfFolder(db.getChat(row.id)?.cwd),
          // Counted for the chat's bot when it is one's, looked up at each call.
          () => bots.botOfChat(row.id)?.id ?? DIRECT_RECALL,
        ),
        () => chats.ownerOf(row.id),
      );
      const cad = cadAccessFor(() => chats.ownerOf(row.id), { kind: "chat", id: row.id });
      // Every chat's agent can work the app in its owner's name, within that person's rights (ADR 0031).
      const vidar = vidarFor({ kind: "chat", id: row.id }, () => chats.ownerOf(row.id));
      if (row.ownerUserId !== OWNER_USER_ID) return { memory, cad, vidar, toolGroups: ["vidar"] };
      const ui = uiAccessFor(`chat:${row.id}`, { headless: bots.botOfChat(row.id)?.role === "tester" });
      const device = espDevices.count === 0 ? undefined : espDevices.deviceOfChat(row.id);
      const linked = machines.peers().length > 0 || worker.peers().length > 0;
      // A bot's chat is that bot (ADR 0022): its tools, its job in the prompt, and it writes in its own name.
      // A device bot (ADR 0032) is its device's agent too: the device is its tools' home, it writes in the
      // device's name, and its prompt has the device and its notebook.
      const bot = bots.botOfChat(row.id);
      if (bot)
        return {
          memory,
          cad,
          ui,
          vidar,
          // Asking first (the bot's setting) is read at each call, so the Crew page's switch takes effect at once.
          devices: { ...deviceAccess(bot.deviceId), ask: () => bots.botOfChat(row.id)?.askFirst === true },
          agents: agents.accessFor(
            bot.deviceId ? { kind: "device", id: bot.deviceId } : { kind: "bot", id: bot.id },
          ),
          bot: bots.access(bot.id),
          ...(bot.role === "tester" ? { tester: testerAccess() } : {}),
          field: field.access(`@${bot.handle}`, bot.id),
          context: bot.deviceId
            ? [
                bots.context(bot.id),
                espDevices.chatContext(bot.deviceId),
                deviceAgents.context(bot.deviceId),
              ].join("\n")
            : bots.context(bot.id),
          // Its job is the field: those groups from the start, the rest on demand (ADR 0028); a bot with mail
          // accounts starts with the mail tools too (ADR 0033).
          toolGroups: [
            "bot",
            ...(bot.role === "tester" ? (["tester", "ui"] as const) : []),
            "field",
            "devices",
            "agents",
            ...(bot.mailAccounts?.length ? ["mail" as const] : []),
            ...(bot.github && github.connected ? ["github" as const] : []),
          ],
          noHandover: true,
          ...(jira.connected ? { jira: jira.access(() => undefined, { chatId: row.id }) } : {}),
          ...(bot.mailAccounts?.length
            ? {
                mail: {
                  ...mail.access(() => bots.botOfChat(row.id)?.mailAccounts ?? []),
                  ask: () => bots.botOfChat(row.id)?.askFirst === true,
                },
              }
            : {}),
          // Vidar's own GitHub App (ADR 0034): only its repositories, asking before posting unless told not to.
          ...(bot.github && github.connected
            ? {
                github: github.access(
                  () => bots.botOfChat(row.id)?.github?.repositories ?? [],
                  () => bots.botOfChat(row.id)?.github?.post ?? "ask",
                  bot.handle,
                ),
              }
            : {}),
        };
      return {
        memory,
        cad,
        ui,
        vidar,
        // Always offered to the owner: with no device yet the agent can still add them (`device_add`).
        devices: deviceAccess(device?.id),
        // The owner's MCP servers, mounted (ADR 0051); a bot's chat works with its own job's tools only.
        mcp: mcpServers,
        field: field.access(device ? `${device.label}'s agent` : "your agent"),
        // A device's chat is that device's agent: it writes to others in the device's name.
        agents: agents.accessFor(device ? { kind: "device", id: device.id } : { kind: "chat", id: row.id }),
        ...(device
          ? { context: [espDevices.chatContext(device.id), deviceAgents.context(device.id)].join("\n") }
          : {}),
        ...(jira.connected ? { jira: jira.access(() => undefined, { chatId: row.id }) } : {}),
        ...(mail.any("all") ? { mail: mail.access(() => "all") } : {}),
        ...(github.connected
          ? {
              github: github.access(
                () => "all",
                () => "mode",
                "owner",
              ),
            }
          : {}),
        // Core tools and the app itself (ADR 0031), plus a device chat's own groups; the agent loads others
        // when needed (ADR 0028).
        toolGroups: device ? ["devices", "field", "agents"] : ["vidar"],
        ...(device ? { noHandover: true } : {}),
        ...(linked
          ? {
              peers: {
                list: () => [...machines.peers(), ...worker.peers()],
                ask: (peerId, folder, question, signal) => {
                  const request = { folder, question, model: row.model };
                  return peerId === MAIN_PEER
                    ? worker.consult(request, signal)
                    : machines.consult(peerId, request, signal);
                },
                // Tasks handed over by this chat's agent; followed on the side that runs them.
                tasks: peerTaskAccess(device ? `${device.label}'s agent` : `chat:${row.id}`),
              },
            }
          : {}),
      };
    },
    () => planReminders.get(),
    () => gates.get(),
  );
  chats.importedOf = (chatId) => chatImports.imported(chatId);
  // A Claude Code session followed live shows its new messages in open threads as they come in.
  chatImports.onMessage = (chatId, message) =>
    publish({ type: "chat_message", chatId, message }, chatVisible(chatId));
  claudeCodeSync.start();

  /**
   * The plan quota a chat spends: its pinned account's, else the account that answered its last call, else its
   * provider's freshest snapshot.
   */
  const quotaOf = (chatId: string) => {
    const row = db.getChat(chatId);
    if (!row) return undefined;
    const accounts = llm.accounts();
    const spends = row.accountId ?? chats.answeredBy(chatId);
    if (spends) return accounts.find((a) => a.id === spends)?.quota;
    const provider = row.model.split("/")[0];
    return accounts
      .filter((a) => a.provider === provider && a.quota)
      .sort((a, b) => Date.parse(b.quota?.observedAt ?? "") - Date.parse(a.quota?.observedAt ?? ""))[0]
      ?.quota;
  };

  /**
   * Device agents (ADR 0021), now device bots (ADR 0032): each device's own bot, made with the device and
   * reached here by the Devices page, the device tools and other agents. `bots` is made further down.
   */
  const deviceAgents: DeviceAgents = new DeviceAgents({
    db,
    devices: espDevices,
    homes: deviceHomes,
    clearChat: (chatId) => chats.clear(chatId, { keepPlan: true }),
    portOf: (deviceId) => serialHub.portOf(deviceId).port,
    get bots() {
      return bots;
    },
    // A new device bot takes its device chat's model, else the default one (`defaultModel`).
    modelFor: async (deviceId) => {
      const device = espDevices.get(deviceId);
      const own = device?.chatId ? db.getChat(device.chatId) : undefined;
      if (own) return { model: own.model, ...(own.accountId ? { accountId: own.accountId } : {}) };
      // Another chat's account was picked for that chat: the bot takes the model and the provider's rotation.
      const model = await listedDefaultModel();
      return model ? { model } : undefined;
    },
    changed: publishState,
  });
  espDevices.agentFields = (deviceId) => {
    const usb = serialHub.portOf(deviceId);
    const cameras = cameraFeeds.feeds(deviceId);
    return {
      ...deviceAgents.summary(deviceId),
      ...(usb.port ? { port: usb.port, serialOpen: usb.open } : {}),
      ...(cameras.length > 0 ? { cameras } : {}),
    };
  };
  // With no device there is nothing to link a port to.
  espDevices.usbView = () => (espDevices.count === 0 ? undefined : serialHub.view());
  espDevices.cameraFolder = (deviceId) => deviceHomes.cameraFolder(deviceId);
  /** What the owner's agents get for the devices: the boards, and each one's notebook, cards and goal. */
  const deviceAccess = (home?: string) => ({
    ...espDevices.access(),
    notes: (deviceId: string) => deviceAgents.notes(deviceId),
    writeNotes: (deviceId: string, text: string) => deviceAgents.writeNotes(deviceId, text),
    cards: (deviceId: string) => deviceAgents.cards(deviceId),
    saveCard: (deviceId: string, card: ProtocolCardInput) => deviceAgents.saveCard(deviceId, card),
    saveFinding: (
      deviceId: string,
      cardId: string,
      finding: { command: ProtocolCommand } | { field: ProtocolField },
    ) => deviceAgents.saveFinding(deviceId, cardId, finding),
    // Device cameras on the network (ADR 0035 phase 5).
    feeds: {
      list: (deviceId: string) =>
        cameraFeeds.feeds(deviceId).map(({ name, url, kind }) => ({ name, url, kind })),
      snapshot: async (deviceId: string, camera: number) => {
        const file = await cameraFeeds.snapshot(deviceId, camera);
        return join(deviceHomes.pathOf(deviceId) ?? "", file.path);
      },
    },
    // Boards on USB (ADR 0035 phase 3).
    usb: {
      ports: () => serialHub.view().ports,
      link: (deviceId: string, port: string | undefined) => {
        deviceAgents.home(deviceId);
        serialHub.link(deviceId, port);
      },
      read: (deviceId: string, lines: number, filter?: string) => serialHub.read(deviceId, lines, filter),
      send: (deviceId: string, text: string) => serialHub.send(deviceId, text),
      reset: (deviceId: string) => serialHub.reset(deviceId),
      identify: () => serialHub.identify(),
      flash: (deviceId: string, image: string, offset: string) => serialHub.flash(deviceId, image, offset),
      esptool: () => serialHub.esptool?.join(" "),
    },
    writeSheet: (deviceId: string, path: string, sheets: DeviceSheet[]) => {
      if (!espDevices.get(deviceId)) throw new RequestError("This device was removed from Vidar.");
      deviceAgents.home(deviceId);
      return deviceHomes.writeSheet(deviceId, path, sheets);
    },
    finishGoal: (deviceId: string, summary: string, proof: { criterion: number; evidence: string }[]) =>
      deviceAgents.finishGoal(deviceId, summary, proof),
    waitGoal: (deviceId: string, minutes: number, reason: string) =>
      deviceAgents.waitGoal(deviceId, minutes, reason),
    ...(home === undefined ? {} : { home }),
  });
  /** The owner's agents as one directory they write to each other through, and the Agents canvas. */
  const agents: AgentDirectory = new AgentDirectory({
    db,
    chats,
    runs,
    devices: espDevices,
    deviceAgents,
    deviceChat: (deviceId) => startDeviceChat(deviceId),
    bots: {
      list: () => bots.list(),
      message: (botId, text, reached) => bots.message(botId, text, reached),
      chatOf: async (botId) => bots.chatOf(botId),
    },
    // A held conversation waits for the owner like an approval: the gateways and the phone hear of it.
    inbox: {
      add: (item, waitingOn) => inbox.add(item, OWNER_USER_ID, waitingOn),
      settle: (waitingOn) => inbox.settle(waitingOn),
    },
    owner: OWNER_USER_ID,
    changed: publishState,
  });

  /** Reports, quiet hours and escalation (phase 7); set up once the field and the bots are. */
  let reach: Reach | undefined;
  const inbox = new Inbox(
    db,
    llm,
    {
      changed: publishState,
      added: (item, userId) => {
        // Quiet hours hold back everything but critical incidents.
        if (userId !== OWNER_USER_ID) void push.notify(userId, pushMessageOfItem(item));
        else if (reach?.pass(item) ?? true) {
          for (const gateway of gateways()) gateway.inboxItem(item);
          void push.notify(userId, pushMessageOfItem(item));
        }
      },
    },
    ledger.budgets(),
  );

  const tasks = new TaskManager(
    db,
    { startRun: (params) => runs.start(params) },
    inbox,
    { changed: publishState },
    homeDir,
  );

  /**
   * The models Vidar's engine has here, as other computers' agents pick from them; refreshed in the
   * background at most once a minute, since a machine's offer is read synchronously.
   */
  let offeredModels: MachineModel[] | undefined;
  let modelsReadAt = 0;
  const refreshOfferedModels = () => {
    if (Date.now() - modelsReadAt < 60_000) return;
    modelsReadAt = Date.now();
    void llm
      .models()
      .then((list) => {
        const next = list.map((m) => ({
          ref: m.ref,
          name: m.name,
          ...(m.thinkingLevels ? { thinkingLevels: m.thinkingLevels } : {}),
        }));
        if (JSON.stringify(next) === JSON.stringify(offeredModels)) return;
        offeredModels = next;
        machines.projectsChanged();
      })
      .catch(() => {});
  };
  const localOffer = () => {
    refreshOfferedModels();
    return { engines: engineInfo, ...(offeredModels ? { models: offeredModels } : {}) };
  };
  /** Tasks one computer's agent hands to another, both ways (peer-tasks.ts). */
  const peerTasks = new PeerTaskService({ db, tasks, runs, machines, runControls, localOffer });
  machines.localOffer = localOffer;
  machines.onPeerTask = (workerId, request) => peerTasks.handle(workerId, request);
  /**
   * What an agent here does with tasks on other computers: a worker's run here through the board, the main
   * computer's through the link. A task id is followed where it was handed over from this computer.
   */
  const peerTaskAccess = (agent: string): PeerTasks => {
    const local = { kind: "local" } as const;
    // Not handed over from here: the main computer knows it, when this computer works for one.
    const viaMain = (taskId: string) => !peerTasks.isLocal(taskId) && worker.peers().length > 0;
    return {
      start: async (peerId, request) =>
        peerId === MAIN_PEER
          ? worker.peerTask({ action: "start", start: { ...request, agent } })
          : peerTasks.startOnWorker(peerId, agent, request),
      status: async (taskId) =>
        viaMain(taskId) ? worker.peerTask({ action: "status", taskId }) : peerTasks.view(taskId, local),
      send: async (taskId, text) =>
        viaMain(taskId)
          ? worker.peerTask({ action: "send", taskId, text })
          : peerTasks.send(taskId, text, local),
      stop: async (taskId) =>
        viaMain(taskId) ? worker.peerTask({ action: "stop", taskId }) : peerTasks.stop(taskId, local),
    };
  };

  /** Bots (ADR 0022): named agents that hold a job, each in its own chat and folder, woken by the service. */
  const bots: BotManager = new BotManager({
    db,
    dataDir,
    tester,
    // A device bot's wake starts from its home folder, its conversation cleared (ADR 0035).
    prepareWake: (botId, chatId) => deviceAgents.prepareWake(botId, chatId),
    chats: {
      create: (params) => chats.create(params),
      send: (params) => chats.send(params),
      record: (chatId, event) => chats.record(chatId, event),
      statusOf: (chatId) => chats.statusOf(chatId),
      exists: (chatId) => chats.exists(chatId),
      setModel: (chatId, model, accountId) => chats.setModel(chatId, model, accountId),
    },
    tasks: {
      views: () => tasks.views(),
      set: (task) => tasks.set(task),
      move: (taskId, status) => tasks.move(taskId, status),
      isJira: (taskId) => db.getJiraLink(taskId) !== undefined,
    },
    inbox,
    devices: {
      get: (deviceId) => espDevices.get(deviceId),
      setChat: (deviceId, chatId) => espDevices.setChat(deviceId, chatId),
    },
    quotaOf,
    changed: publishState,
  });
  /** The tester's findings (ADR 0042 §5–6): a card each, pictures in its folder, the fix loop. */
  const findings = new Findings({
    store: db.findings,
    folder: join(dataDir, "tester", "findings"),
    tasks: {
      set: (task, _schedule, ownerUserId) => tasks.set(task, undefined, ownerUserId),
      get: (taskId) => tasks.views().find((view) => view.task.id === taskId)?.task,
      move: (taskId, status) => tasks.move(taskId, status),
    },
    inbox: ({ title, detail, taskId }) =>
      void inbox.add({ kind: "task", tone: "waiting", title, detail, taskId }, OWNER_USER_ID),
    tester: () => {
      const bot = bots.tester();
      return bot
        ? {
            id: bot.id,
            model: bot.model,
            ...(bot.accountId ? { accountId: bot.accountId } : {}),
            chatId: bots.chatOf(bot.id),
          }
        : undefined;
    },
    learn: (botId, text) => void bots.learn(botId, text),
    startFix: (finding) => startFix(finding),
    changed: publishState,
    repo: () => {
      const repo = tester.settings().repo;
      return repo && existsSync(repo) ? repo : undefined;
    },
    ownerUserId: OWNER_USER_ID,
  });

  /**
   * The retro (ADR 0050): friction from the owner's distilled conversations, grouped weekly into findings; a
   * memory finding becomes a pinned preference, a code finding a pull request on Vidar's own repository that
   * Vidar merges as its GitHub App once its checks pass.
   */
  const retro = new Retro({
    store: db.retro,
    llm,
    route: () => db.memoryRoute(OWNER_USER_ID),
    ui: {
      get: (key) => db.getUiValue(key),
      set: (key, value) => db.setUiValue(key, value),
      remove: (key) => db.deleteUiValue(key),
    },
    tasks: {
      set: (task, _schedule, ownerUserId) => tasks.set(task, undefined, ownerUserId),
      move: (taskId, status) => tasks.move(taskId, status),
    },
    inbox: ({ title, detail, taskId }) =>
      void inbox.add({ kind: "task", tone: "waiting", title, detail, taskId }, OWNER_USER_ID),
    remember: (finding) =>
      memories.retain(OWNER_USER_ID, finding.suggestion, ["retro"], {
        kind: "preference",
        title: finding.title,
        pinned: true,
        source: `retro:${finding.id}`,
      }).id,
    startFix: async (finding, branch) => {
      const folder = join(dataDir, "fixes", `${finding.id}-${finding.attempts ?? 1}`);
      await testerExec(["git", "fetch", "origin"], { cwd: SERVICE_CHECKOUT });
      const added = await testerExec(["git", "worktree", "add", "-B", branch, folder, "origin/main"], {
        cwd: SERVICE_CHECKOUT,
      });
      if (added.code !== 0)
        throw new RequestError(`git worktree add: ${(added.stderr || added.stdout).trim()}`);
      const route = db.memoryRoute(OWNER_USER_ID);
      const accountId = route ? route.accountId : finding.accountId;
      const params = {
        engine: "vidar" as const,
        cwd: folder,
        prompt: retroFixPrompt(finding, branch),
        model: route?.model ?? finding.model,
        ...(accountId ? { accountId } : {}),
        ownerUserId: OWNER_USER_ID,
      };
      const pinned = await runControls.pin(params, { approvals: "yolo" });
      return finding.taskId
        ? tasks.startQuiet(finding.taskId, { ...params, ...pinned })
        : runs.start({ ...params, ...pinned });
    },
    repo: SERVICE_CHECKOUT,
    exec: testerExec,
    merge: async (repo, number, { sha, title }) => {
      await github
        .access(
          () => "all",
          () => "own",
          "retro",
        )
        .merge(repo, number, { method: "squash", sha, title });
    },
    changed: publishState,
    ownerUserId: OWNER_USER_ID,
  });

  /**
   * An approved finding's fix (ADR 0042 §6): a worktree of the repository on `fix/finding-<id>` from
   * origin/main, and a run of Vidar's agent in it, in YOLO with the gates on, linked to the finding's card.
   */
  const startFix = async (finding: Finding): Promise<{ runId: string; branch: string }> => {
    const repo = tester.settings().repo;
    if (!repo || !existsSync(repo))
      throw new RequestError("Set the Vidar repository folder on the tester's page first.");
    const bot = bots.tester();
    if (!bot) throw new RequestError("There is no tester to take the model from.");
    const branch = `fix/finding-${finding.id.slice(2)}`;
    const folder = join(dataDir, "fixes", finding.id);
    await testerExec(["git", "fetch", "origin"], { cwd: repo });
    const added = await testerExec(["git", "worktree", "add", "-B", branch, folder, "origin/main"], {
      cwd: repo,
    });
    if (added.code !== 0)
      throw new RequestError(`git worktree add: ${(added.stderr || added.stdout).trim()}`);
    const params = {
      engine: "vidar" as const,
      cwd: folder,
      prompt: fixPrompt(finding, branch, join(dataDir, "tester", "findings", finding.id)),
      model: bot.model,
      ...(bot.accountId ? { accountId: bot.accountId } : {}),
      ownerUserId: OWNER_USER_ID,
    };
    const pinned = await runControls.pin(params, { approvals: "yolo" });
    const runId = finding.taskId
      ? tasks.startQuiet(finding.taskId, { ...params, ...pinned })
      : runs.start({ ...params, ...pinned });
    if (finding.taskId) tasks.move(finding.taskId, "in_progress");
    return { runId, branch };
  };

  tasks.onCard = (task, before) => {
    engineering.cardSaved(task, before);
    fieldOps.cardSaved(task, before);
    bots.cardChanged(task, before);
    findings.cardMoved(task, before);
    retro.cardMoved(task, before);
  };

  /** The tester's watch on main (ADR 0042 §6): merged fixes are marked fixed and the tester is woken. */
  const testerWatch = setInterval(
    () =>
      void watchMain({
        exec: testerExec,
        repo: () => tester.settings().repo || undefined,
        active: () => bots.tester()?.enabled === true,
        seen: () => db.getUiValue("tester_main") as string | undefined,
        remember: (head) => db.setUiValue("tester_main", head),
        fixing: () => findings.fixing(),
        merged: (id) => findings.merged(id),
        wake: (text) => {
          const bot = bots.tester();
          if (bot) bots.merged(bot.id, text);
        },
      }).catch((error: unknown) => console.warn("tester watch:", error)),
    WATCH_MINUTES * 60_000,
  );

  /** Session-end distillation (ADR 0028, M2): quiet chats and runs become memory cards. */
  const runText = (event: RunEvent): string | undefined =>
    event.kind === "message"
      ? `### ${event.role === "user" ? "User" : "Assistant"}\n${event.text}`
      : undefined;
  /**
   * A chat as the distiller reads it. A bot's or a device's chat keeps its own notebook and lessons, so a
   * quiet spell does not fill the user's memory with it; only the owner's distil-everything (`everything`,
   * ADR 0049) reads it, its cards tagged with the bot's or the box's name.
   */
  const chatSource = (id: string, everything: boolean): DistillSource | undefined => {
    const row = db.getChat(id);
    if (!row) return undefined;
    const bot = bots.botOfChat(id);
    const device = bot || espDevices.count === 0 ? undefined : espDevices.deviceOfChat(id);
    if ((bot || device) && !everything) return undefined;
    const projectId = projectOfFolder(row.cwd);
    const tag = bot?.name ?? device?.label;
    return {
      ref: `chat:${id}`,
      ownerUserId: row.ownerUserId,
      model: row.model,
      ...(row.accountId ? { accountId: row.accountId } : {}),
      ...(projectId === undefined ? {} : { projectId }),
      ...(tag ? { tags: [tag] } : {}),
      read: (afterSeq) => chatTranscript(db, id, afterSeq),
    };
  };
  /** A run of Vidar's own engine on this computer as the distiller reads it; other runs are not read. */
  const runSource = (id: string): DistillSource | undefined => {
    const row = db.getRun(id);
    const owner = runs.ownerOf(id);
    if (!row || owner === undefined || row.engine !== "vidar" || row.machineId !== undefined)
      return undefined;
    const projectId = projectOfFolder(row.cwd);
    return {
      ref: `run:${id}`,
      ownerUserId: owner,
      model: row.requestedModel ?? row.model ?? "",
      ...(row.accountId ? { accountId: row.accountId } : {}),
      ...(projectId === undefined ? {} : { projectId }),
      read: (afterSeq) =>
        db.listEvents(id).flatMap((stored) => {
          const text = stored.seq > afterSeq ? runText(stored.event) : undefined;
          return text === undefined ? [] : [{ seq: stored.seq, text }];
        }),
    };
  };
  distiller = new Distiller(db, llm, memories, (ref) => {
    const [kind, id = ""] = ref.split(":", 2) as [string, string];
    if (kind === "chat") return chatSource(id, false);
    if (kind === "run") return runSource(id);
    if (kind === "claude-code") return claudeCodeMemory.source(id);
    return undefined;
  });
  /** Claude Code's sessions distilled into cards once quiet, and the last 30 days once (ADR 0047). */
  const claudeCodeMemory = new ClaudeCodeMemory(db, chatImports, distiller);
  /** Everything into memory, then the chats cleared (ADR 0049); the owner's. */
  const freshStart = new FreshStart({
    db,
    imports: chatImports,
    distiller,
    memories,
    chatSource: (chatId) => chatSource(chatId, true),
    sessionSource: (sessionId) => claudeCodeMemory.source(sessionId),
    runSource,
    bots,
    deviceExists: (deviceId) => espDevices.get(deviceId) !== undefined,
    deviceChat: (chatId) => espDevices.count > 0 && espDevices.deviceOfChat(chatId) !== undefined,
    gatewayChats: () => gateways().flatMap((gateway) => (gateway.chatId ? [gateway.chatId] : [])),
    deleteChats: (chatIds) => chats.deleteMany(chatIds),
    projectOf: projectOfFolder,
    dataDir,
    progress: (progress) => publish({ type: "fresh_start", progress }, (actor) => actor.role === "owner"),
  });
  distiller.onFriction = (source, friction) => retro.signal(source, friction);
  const retroTimer = retroWatch
    ? setInterval(
        () => void retro.watch().catch((error: unknown) => console.warn("retro watch:", error)),
        RETRO_WATCH_MINUTES * 60_000,
      )
    : undefined;
  claudeCodeSync.onSession = (sessionId) => claudeCodeMemory.touched(sessionId);
  claudeCodeSync.onScanned = () =>
    void claudeCodeMemory.catchUp().catch((error: unknown) => console.warn("Claude Code memory:", error));

  /** The field (ADR 0022, phase 2): box history, sites, identity cards, maintenance and incidents. */
  const field: FieldManager = new FieldManager({
    db,
    devices: espDevices,
    inbox,
    bots: {
      list: () => bots.list(),
      assign: (botId, incident) => bots.assignIncident(botId, incident),
    },
    camera: (deviceId) => espDevices.camera(deviceId),
    changed: publishState,
  });
  bots.field = { assigned: (botId) => field.assigned(botId), context: () => field.context() };
  /** The health rules (phase 3): every few minutes and soon after a box drops, restarts or errs. */
  const scanner: FieldScanner = new FieldScanner({
    db,
    field,
    devices: espDevices,
    bots: { list: () => bots.list() },
    changed: publishState,
  });
  /** Staged firmware rollouts (phase 3): canary first, each box backed up before and watched after. */
  const rollouts: RolloutManager = new RolloutManager({
    db,
    devices: espDevices,
    field,
    scanner,
    inbox,
    owner: OWNER_USER_ID,
    changed: publishState,
  });
  /** The infrastructure checks (phase 4): brokers, disk, memory, CPU, certificates, the way out. */
  const infra: InfraScanner = new InfraScanner({
    db,
    field,
    probes: { brokers: () => espDevices.view().brokers, dataDir },
    bots: { list: () => bots.list() },
    changed: publishState,
  });
  /** The engineer's repository (phase 5): CI and pull requests on GitHub, issues for lasting incidents. */
  const engineering: EngineeringManager = new EngineeringManager({
    db,
    field,
    bots: {
      list: () => bots.list(),
      setWorkspace: (botId, path) => bots.set({ botId, workspace: path }),
      notify: (botId, text) => bots.notify(botId, text),
    },
    tasks: {
      set: (task) => tasks.set(task),
      isJira: (taskId) => db.getJiraLink(taskId) !== undefined,
    },
    changed: publishState,
  });
  field.onResolved = (incident) => engineering.resolved(incident);
  /** Field operations (phase 6): work orders, customer notices (drafts the owner approves), stock. */
  const fieldOps: FieldOps = new FieldOps({
    db,
    field,
    devices: espDevices,
    tasks: { set: (task) => tasks.set(task) },
    inbox,
    users: () => db.listUsers().map((user) => ({ id: user.id, name: user.name })),
    bots: { list: () => bots.list(), notify: (botId, text) => bots.notify(botId, text) },
    changed: publishState,
  });
  /** The Today page: a day's timeline, and its summary written by the lead (else counted). */
  const today = new TodayManager({
    db,
    boxes: () => espDevices.list().map((device) => ({ id: device.id, label: device.label })),
    journal: (deviceId, day) => deviceHomes.journalOf(deviceId, day),
    lead: () => bots.list().find((bot) => bot.role === "lead" && bot.enabled && !bot.paused),
    wake: (botId, text) => bots.schedule(botId, text),
    inbox,
    changed: (view) => publish({ type: "today", view }, (actor) => actor.role === "owner"),
  });
  reach = new Reach({
    db,
    field,
    devices: espDevices,
    bots: { list: () => bots.list(), wake: (botId, text) => bots.schedule(botId, text) },
    ops: fieldOps,
    users: () => db.listUsers().map((user) => ({ id: user.id, name: user.name })),
    inbox,
    gateways: () => gateways().filter((gateway) => gateway.forOwner),
    morningExtra: () => today.morningPart(),
    changed: publishState,
  });
  const reports: Reach = reach;
  // A field outage says when the infrastructure is down at the same time.
  scanner.cause = () => infra.cause();
  field.ops = {
    infraStatus: () => infra.reading,
    engineering: () => engineering.view(),
    fieldOps: (by) => fieldOps.tools(by),
    reportFacts: (days) => reports.facts(days),
    // The lead writes day summaries with the same tool: `day:<day>` names one.
    publishReport: (id, text, by) =>
      id.startsWith(DAY_REPORT_PREFIX)
        ? today.publish(id.slice(DAY_REPORT_PREFIX.length), text, by)
        : reports.publish(id, text, by),
    engineeringPoll: () => engineering.poll().then(() => engineering.view()),
    infraCheck: () => infra.scan(true).then(() => infra.reading),
    snapshot: (deviceId, by) => scanner.snapshot(deviceId, "asked for", by),
    snapshots: (deviceId) => scanner.snapshots(deviceId),
    rollouts: () => rollouts.list(),
    startRollout: (params) => rollouts.begin(params),
    controlRollout: (id, action) => rollouts.control(id, action),
  };

  /** Jira Cloud (ADR 0019): the owner's connection, synced into Jira tasks on the board. */
  const jira = new JiraManager({
    db,
    secrets,
    tasks,
    agents: {
      bot: (botId) => bots.glance(botId),
      wakeBot: (botId, brief) => bots.takeIssue(botId, brief),
      chat: (chatId) => {
        const chat = chats.summary(chatId);
        return chat
          ? {
              title: chat.title,
              status: chat.status,
              ownerUserId: chat.ownerUserId,
              approvals: chat.pendingApprovals,
              bot: bots.botOfChat(chatId) !== undefined,
            }
          : undefined;
      },
      sendChat: (chatId, brief) => chats.send({ chatId, text: brief }),
      // Read when a repository is assigned: the GitHub App's manager is made below.
      repositories: () => github.repositories(),
    },
    homeDir,
    // The model of the owner's latest chat, else of the latest Vidar run that called one (a run's summary
    // names the model without its provider, so its `model` event says which).
    lastModel: () => {
      const chat = db.listChats(1, OWNER_USER_ID)[0];
      // The model only: the chat's account was picked for that chat; a drafted comment uses the rotation.
      if (chat) return { model: chat.model };
      for (const run of runs.summaries()) {
        if (run.engine !== "vidar") continue;
        const used = db.listEvents(run.id).find((stored) => stored.event.kind === "model")?.event;
        if (used?.kind === "model") return { model: `${used.provider}/${used.model}` };
      }
      return undefined;
    },
    changed: publishState,
    ...(jiraOptions ? { options: jiraOptions } : {}),
  });
  tasks.jiraAssignments = (linked) => jira.assignments(linked);

  /** Mail accounts (ADR 0033): the owner's mailboxes, for the mail tools. */
  const mail = new MailManager({ db, secrets, onChange: publishState });

  /** Vidar's own GitHub App (ADR 0034): reviews, triage and contributions as `<slug>[bot]`. */
  const github = new GithubManager({
    db,
    secrets,
    bots: { list: () => bots.list(), notify: (botId, text) => bots.notify(botId, text) },
    onChange: publishState,
  });
  /** The owner's pull requests on their way to the installed app, read through their own `gh`. */
  const prTimeline = new PrTimeline({ db, version });

  const scheduler = new Scheduler(
    db,
    {
      startRun: (params) => runs.start(params),
      sendRun: (runId, prompt, model, accountId) => {
        if (model !== undefined || accountId !== undefined) runs.setModel(runId, model, accountId);
        runs.send(runId, prompt);
      },
      releaseRun: (runId) => runs.release(runId),
      createChat: (params) => chats.create(params),
      sendChat: (chatId, text) => chats.send({ chatId, text }),
      startTask: (params, scheduleId) => tasks.create(params, scheduleId),
    },
    {
      changed: publishState,
      result: (schedule, fire) => inbox.scheduleResult(schedule, fire),
    },
    {
      // Asked once at start; a fire missed while the service was down waits for the answer.
      engines: () => engineCheck,
      models: () =>
        modelsMessage().then((m) => (m.type === "models" && m.models.length > 0 ? m.models : undefined)),
      defaultModel: listedDefaultModel,
    },
  );
  const health = new Health({ db, accounts: () => llm.accounts(), changed: publishState });
  if (checkout) void setAsideStashes(checkout).then((stashes) => health.setAside(stashes));
  ledger.onCallEnd = (account, message) => health.callEnded(account, message);
  const stopHearingFailures = onFailure((failure) => health.failed(failure));

  const gatewayChanged = () => {
    publishState();
    publish({ type: "status", status: status() });
  };
  const voice = new VoiceService(db, { dir: join(dataDir, "voice"), ...voiceOptions }, publishState);
  const services: GatewayServices = {
    db,
    runs,
    chats,
    ledger,
    scheduler,
    voice,
    homeDir,
    version,
    startedAt,
    field: field.access(BY_USER),
    reach: {
      ack: (incidentId) => {
        const incident = field.openIncidents().find((i) => i.id === incidentId);
        if (!incident) return `No open incident ${incidentId}. /incidents lists them.`;
        reports.ack(incident.id);
        return `You have "${incident.title}": its escalation stopped.`;
      },
    },
    notices: {
      drafts: () => {
        const sites = new Map(db.listSites().map((s) => [s.id, s.name]));
        return fieldOps
          .view()
          .notices.filter((n) => n.status === "draft")
          .map((n) => ({
            id: n.id,
            to: n.to,
            channel: n.channel,
            body: n.body,
            ...(n.siteId && sites.has(n.siteId) ? { site: sites.get(n.siteId) as string } : {}),
          }));
      },
      decide: (id, status, note) => {
        const notice = fieldOps.decide(id, { status, ...(note ? { note } : {}) });
        return {
          to: notice.to,
          body: notice.body,
          ...(status === "approved" ? { link: FieldOps.sendLink(notice) } : {}),
        };
      },
    },
    bots: {
      list: () => bots.list(),
      phone: (botId, text) => bots.phone(botId, text),
      learn: (botId, text) => {
        bots.learn(botId, text);
      },
      reviewGoal: (botId, decision, note) => bots.reviewGoal(botId, decision, note),
    },
  };
  const telegram = new TelegramChannel({
    services,
    secrets,
    changed: gatewayChanged,
    ...telegramOptions,
    devices: {
      list: () => espDevices.list(),
      topic: (deviceId) => espDevices.telegramTopic(deviceId),
      setTopic: (deviceId, topic) => espDevices.setTelegramTopic(deviceId, topic),
      chatOf: (deviceId) => espDevices.get(deviceId)?.chatId,
      startChat: startDeviceChat,
    },
  });
  const whatsapp = new WhatsAppChannel({
    services,
    secrets,
    dir: join(dataDir, "whatsapp"),
    changed: gatewayChanged,
    ...whatsappOptions,
  });
  const gateways = () => [...telegram.gateways(), whatsapp.gateway];
  const channel = (id: GatewayId) => (id === "telegram" ? telegram : whatsapp);

  const calls = new CallManager({
    chats,
    transcribe: (wav) => voice.transcribe(wav, "audio/wav"),
    speak: (text) => voice.wav(text),
  });
  const devices = new Devices(db, publishState);
  const worker = new WorkerLink({
    db,
    secrets,
    runs,
    consultations,
    changed: publishState,
    info: (): MachineInfo => {
      const offer = localOffer();
      return {
        version,
        engines: offer.engines,
        ...(offer.models ? { models: offer.models } : {}),
        homeDir,
        projects: db.listProjects().map(({ name, path }) => ({ name, path })),
        recentFolders: db.recentFolders(RECENT_FOLDERS),
      };
    },
    pinControls: async (runId, params, controls) => {
      await runControls.pin(params, controls, runId);
    },
  });

  ledger.onChange = () => {
    publishState();
    inbox.budgetsChanged(ledger.budgets());
  };
  ledger.start();
  const piSessionLog = piSessions === undefined ? undefined : new PiSessionLog(db, piSessions);
  piSessionLog?.start();
  const planUsage = new PlanUsagePoller(llm, publishState);
  planUsage.start();

  const interrupted = db.interruptLiveRuns(startedAt.toISOString());
  if (interrupted.length > 0)
    console.log(`Marked ${interrupted.length} run(s) from the last session as interrupted.`);
  tasks.interrupted(interrupted);

  const engineCheck = Promise.all(
    engines.map(async (engine): Promise<EngineInfo> => {
      try {
        return { id: engine.id, label: engine.label, ...(await engine.available()) };
      } catch (error) {
        return { id: engine.id, label: engine.label, ok: false, reason: String(error) };
      }
    }),
  ).then((info) => {
    engineInfo = info;
    refreshOfferedModels();
    publishState();
    return info;
  });

  /** Deletes runs that failed without using a token over `UNUSED_FAILURE_DAYS` ago: at start, then daily. */
  const pruneUnusedRuns = () =>
    void runs.pruneUnusedFailures().then(
      (ids) => {
        for (const runId of ids) runControls.unpin(runId);
        if (ids.length > 0)
          console.log(
            `Removed ${ids.length} run(s) that failed without using a token over ${UNUSED_FAILURE_DAYS} days ago.`,
          );
      },
      (error: unknown) => console.warn("Removing old unused runs failed:", error),
    );
  pruneUnusedRuns();
  const runPrune = setInterval(pruneUnusedRuns, 86_400_000);

  /**
   * What the tester's soul.md is drafted from (ADR 0042 §2): the user's prompts in imported Claude Code
   * sessions, their own messages in Vidar's chats (bots' chats left out), their memory's preferences and
   * lessons, and what they taught the bots. Newest first.
   */
  const soulSources = (userId: string): SoulSources => {
    const botChats = new Set(db.listBots().flatMap((row) => (row.chatId ? [row.chatId] : [])));
    const prompts = (chatId: string) =>
      db
        .listChatMessages(chatId)
        .filter((message) => message.role === "user" && message.text.trim() !== "")
        .map((message) => message.text)
        .reverse();
    // Claude Code's sessions are kept out of the chat list (ADR 0047), so they are read on their own.
    const claudeCode = chatImports.sessions(userId).flatMap((session) => prompts(session.chatId));
    const own: string[] = [];
    for (const chat of db.listChats(500, userId)) {
      if (botChats.has(chat.id) || chatImports.imported(chat.id) !== undefined) continue;
      own.push(...prompts(chat.id));
    }
    const memoriesOf = (kind: "preference" | "lesson") =>
      memories.recall(userId, "", 200, { kind }).map((item) => `${item.title ?? ""}: ${item.text}`);
    const lessons = db
      .listBots()
      .flatMap((row) => db.listBotLessons(row.bot.id).map((lesson) => lesson.text))
      .reverse();
    return {
      claudeCode,
      chats: own,
      memories: [...memoriesOf("preference"), ...memoriesOf("lesson")],
      lessons,
    };
  };

  /** The tester's tools (ADR 0042): its test Vidar, the look-only page and its findings. */
  const testerAccess = (): TesterAccess => ({
    async env(op) {
      if (op === "look") {
        const lookUrl = tester.view().lookUrl;
        return lookUrl
          ? `The owner's real Vidar, look-only: ${lookUrl} (open it with ui_open; nothing there can change).`
          : "The look-only page needs the built web app: bun run --cwd apps/desktop build in Vidar's folder.";
      }
      if (op === "update") {
        const update = await tester.env.update();
        const head = tester.env.view();
        return update.moved
          ? [
              `Moved to ${update.to?.slice(0, 7)}; ${head.state === "on" ? `running at ${head.webUrl}` : "not running"}. Changed files:`,
              ...update.changed.slice(0, 60).map((f) => `- ${f}`),
            ].join("\n")
          : "Already at the newest main.";
      }
      if (op === "start") await tester.env.start();
      else if (op === "stop") await tester.env.stop();
      else if (op === "reset") await tester.env.reset();
      const view = tester.env.view();
      if (view.state === "failed")
        return `The test Vidar failed: ${view.error ?? "see its output"}\n${view.log.slice(-10).join("\n")}`;
      return view.state === "on"
        ? `The test Vidar runs at ${view.webUrl} (main at ${view.head ?? "?"}, sample data, fake model). Open it with ui_open.`
        : `The test Vidar is ${view.state}.`;
    },
    file: async (input, pictures) => findings.file(input, pictures),
    list: async (state) => findings.list(state),
    verify: async (id, fixed, note, pictures) => findings.verify(id, fixed, note, pictures),
  });

  /** Runs one request for `actor`; returns the id of what it created, or what a voice or doc request answers. */
  const handle = async (
    ws: ServerWebSocket<Connection>,
    actor: Actor,
    request: ClientRequest,
  ): Promise<string | Omit<Ack, "type" | "id" | "ok" | "error"> | undefined> => {
    team.authorize(actor, request);
    if (ws.data.lookOnly) {
      const refused = lookOnlyRefusal(request.type);
      if (refused !== undefined) throw new RequestError(refused);
    }
    switch (request.type) {
      case "test_hosts":
        return { testHosts: await detectTestHosts() };
      case "pool_list":
        return {
          pool: db.pool.list(
            { userId: actor.userId, owner: actor.role === "owner" },
            request.query,
            request.projectId,
          ),
        };
      case "pool_propose": {
        const name = db.listUsers().find((user) => user.id === actor.userId)?.name ?? actor.userId;
        db.pool.propose(
          { userId: actor.userId, name },
          request.memoryId,
          request.revision,
          request.projectId,
        );
        poolChanged();
        return undefined;
      }
      case "pool_review":
        db.pool.review(actor.userId, request.itemId, request.approve, request.note);
        poolChanged();
        return undefined;
      case "pool_delete":
        db.pool.remove({ userId: actor.userId, owner: actor.role === "owner" }, request.itemId);
        poolChanged();
        return undefined;
      case "room_read":
        return { room: db.rooms.read(request.projectId, actor.userId, request.before) };
      case "room_membership": {
        if (!team.has(request.userId) || !db.listProjects().some((p) => p.id === request.projectId))
          throw new RequestError("Project or person no longer exists.");
        db.rooms.membership(request.projectId, request.userId, request.join);
        invalidateRooms([...db.rooms.members(request.projectId), request.userId]);
        return undefined;
      }
      case "room_send": {
        const { post } = request;
        if (post.kind === "task") {
          const task = post.taskId ? db.getTask(post.taskId)?.task : undefined;
          if (
            !task ||
            task.machineId ||
            projectFor(task.cwd ?? homeDir, db.listProjects())?.id !== post.projectId
          )
            throw new RequestError("Select a board task from this project.");
        } else if (post.taskId) throw new RequestError("Only task messages can link a task.");
        db.rooms.send(actor.userId, post);
        invalidateRooms([actor.userId, ...post.recipients]);
        return undefined;
      }
      case "room_retract":
        invalidateRooms(db.rooms.retract(request.projectId, actor.userId, request.seq));
        return undefined;
      case "memory_list": {
        const found = memories.search(
          actor.userId,
          request.query,
          request.projectId,
          undefined,
          request.origin,
          request.kind,
        );
        return {
          memories: found,
          memoryRecalls: memories.recalls(
            actor.userId,
            found.map((entry) => entry.id),
          ),
          memoryRoute: db.memoryRoute(actor.userId),
        };
      }
      case "memory_route_set":
        memorySelector.configure(actor.userId, request.route);
        return { memoryRoute: request.route };
      case "memory_digest":
        return {
          memoryDigest: await memorySelector.digest(
            actor.userId,
            request.route,
            request.query,
            request.projectId,
          ),
        };
      case "memory_save":
        if (request.draft.projectId && !db.listProjects().some((p) => p.id === request.draft.projectId))
          throw new RequestError("The selected project no longer exists.");
        if (request.draft.expiresAt && Date.parse(request.draft.expiresAt) <= Date.now())
          throw new RequestError("Choose a future expiration.");
        // Through the store: logged so it can be undone, and every open memory list hears of it.
        memories.save(actor.userId, request.draft);
        return undefined;
      case "memory_forget":
        memories.forget(actor.userId, request.memoryId, request.revision);
        return undefined;
      case "note_list":
        return { notes: db.listNotes(actor.userId) };
      case "note_read": {
        const note = db.getNote(actor.userId, request.noteId);
        if (!note) throw new RequestError("This note no longer exists.");
        return { note };
      }
      case "note_save": {
        const title = request.title.trim() || "Untitled";
        if (request.noteId === undefined) return { note: db.createNote(actor.userId, title, request.text) };
        if (db.updateNote(actor.userId, request.noteId, request.revision, title, request.text)) {
          return { note: db.getNote(actor.userId, request.noteId) };
        }
        const saved = db.getNote(actor.userId, request.noteId);
        if (!saved) throw new RequestError("This note was deleted elsewhere. Copy your text before leaving.");
        return { note: saved, noteConflict: true };
      }
      case "note_search":
        return { noteHits: db.searchNotes(actor.userId, request.query) };
      case "note_delete":
        db.deleteNote(actor.userId, request.noteId);
        return undefined;
      case "note_pin":
        if (!db.pinNote(actor.userId, request.noteId, request.pinned))
          throw new RequestError("This note no longer exists.");
        return undefined;
      case "artifact_preview":
        return { createdId: artifactPreviews.add(request.html) };
      case "preview_open":
        // The proxy listens on loopback and reads anything this computer reaches: this computer's app only.
        if (!actor.local)
          throw new RequestError("The preview pane works in the app on this computer only, for now.");
        try {
          return { createdId: uiPreviews.open(request.url) };
        } catch (error) {
          throw new RequestError(error instanceof Error ? error.message : String(error));
        }
      case "design_create":
        return designs.create(actor, request);
      case "design_read":
        return { design: designs.read(actor, request.designId, request.revision) };
      case "board_view":
        return { boardView: await boards.view(actor, request.designId, request.revision) };
      case "board_edit": {
        const edited = await boards.edit(actor, request, "user");
        return edited.conflict
          ? { design: edited.design, boardView: edited.view, designConflict: true }
          : { design: edited.design, boardView: edited.view };
      }
      case "board_model":
        return { boardModel: await boards.model(actor, request.designId, request.revision) };
      case "part_list":
        return { parts: parts.list() };
      case "part_search":
        return { partHits: await parts.search(request.query, request.source) };
      case "part_import":
        return parts.import(request.source, request.sourceId);
      case "part_save":
        return parts.save(request);
      case "part_delete":
        parts.delete(request.partId);
        return undefined;
      case "part_image":
        return { partImage: parts.image(request.partId) };
      case "part_sources":
        return { partSources: await parts.sources() };
      case "part_keys":
        await parts.setKeys(request.source, request.key, request.secret);
        return undefined;
      case "part_model":
        // The design is drawn in the CAD workspace; SolidCraft's command-line program turns it into GLB.
        await linkPartModel(actor, request.partId, request.designId);
        return undefined;
      case "board_export":
        return exportBoard(actor, request.designId, request.format, request.folder);
      case "board_kicad_check":
        return { kicadIssues: await kicadCheck(actor, request.designId) };
      case "board_import":
        return importBoard(actor, request.path, request.name);
      case "board_simulate": {
        const { simulation } = await boards.simulate(actor, request.designId, request.setup, {
          ...(request.revision ? { revision: request.revision } : {}),
        });
        return { boardSimulation: simulation };
      }
      case "design_save": {
        if (designs.record(actor, request.designId).kind === "board")
          throw new RequestError("A board changes through board_edit.");
        const saved = designs.save(actor, request);
        return saved.conflict ? { design: saved.design, designConflict: true } : { design: saved.design };
      }
      case "design_set":
        designs.set(actor, request);
        return undefined;
      case "design_delete":
        designs.delete(actor, request.designId);
        return undefined;
      case "design_restore":
        return { design: designs.restore(actor, request.designId, request.revision) };
      case "cad_attach":
        if (!Designs.canEdit(actor, designs.record(actor, request.designId)))
          throw new RequestError("You may look at this design but not change it.");
        cadRelay.attach(ws, request.designId);
        // The pane has loaded the latest revision: the design is driven from there now.
        void headless
          .close(request.designId)
          .catch((error: unknown) => console.error("Closing a headless CAD session failed:", error));
        return undefined;
      case "cad_detach":
        cadRelay.detach(ws, request.designId);
        return undefined;
      case "cad_result":
        cadRelay.result(ws, request);
        return undefined;
      case "design_comments_list":
        return { designComments: designs.comments(actor, request.designId) };
      case "design_comment_add":
        return designs.addComment(actor, request);
      case "design_comment_reply":
        designs.reply(actor, request.commentId, request.text);
        return undefined;
      case "design_comment_resolve":
        designs.resolve(actor, request.commentId, request.resolved, request.note);
        return undefined;
      case "design_comment_delete":
        designs.deleteComment(actor, request.commentId);
        return undefined;
      case "design_fix": {
        const design = designs.summary(actor, request.designId);
        const comments = designs.toFix(actor, request.designId, request.commentIds);
        if (comments.length === 0) throw new RequestError("There is no open comment to fix.");
        const text = fixMessage(design, comments);
        const bound = design.chatId ? db.getChat(design.chatId) : undefined;
        if (bound && team.canSeeChat(actor, bound.ownerUserId)) {
          await chats.send({
            chatId: bound.id,
            text,
            ...(request.controls ? { controls: request.controls } : {}),
          });
          return bound.id;
        }
        // No chat yet (a design made by hand): one is made for it, and fix requests go there from now on.
        const model = request.model ?? db.listChats(1, actor.userId)[0]?.model;
        if (!model) throw new RequestError("Choose a model in a chat first: no chat has used one yet.");
        const chatId = chats.create({
          model,
          text,
          title: `Design: ${design.name}`,
          ownerUserId: actor.userId,
          controls: await chats.controlsFor(request.controls, undefined),
        });
        designs.bindChat(design.id, chatId);
        return chatId;
      }
      case "design_export": {
        const design = designs.summary(actor, request.designId);
        if (design.kind === "board") throw new RequestError("Boards are exported from the board pane.");
        return headless.exportTo(
          actor,
          request.designId,
          request.format,
          exportPath(design.name, request.format, request.folder ?? design.folder),
        );
      }
      case "design_import":
        return headless.importFile(
          actor,
          resolveFile(request.path),
          request.name ? { name: request.name } : {},
        );
      case "cad_prepare":
        // The download takes a while; `state.cad` follows it and says how it ended.
        solidcraft.prepare().catch((error: unknown) => console.error("Preparing SolidCraft failed:", error));
        return undefined;
      case "ui_attach": {
        const conversation = previewConversation(actor, request.conversation);
        uiRelay.attach(ws, conversation);
        // The pane is the page's live session now.
        headlessUi.close(conversation);
        return undefined;
      }
      case "ui_detach":
        uiRelay.detach(ws, request.conversation);
        return undefined;
      case "ui_result":
        uiRelay.result(ws, request);
        return undefined;
      case "ui_pin_list":
        return { uiPins: uiPins.list(previewConversation(actor, request.conversation)) };
      case "ui_pin_add": {
        const conversation = previewConversation(actor, request.conversation);
        return uiPins.add(conversation, {
          note: request.note,
          page: request.page,
          element: request.element,
          ...(request.tweaks ? { tweaks: request.tweaks } : {}),
          ...(request.before ? { before: request.before } : {}),
        });
      }
      case "ui_pin_set":
        uiPins.setNote(request.pinId, request.note, (c) => canSeePreview(actor, c));
        return undefined;
      case "ui_pin_delete":
        uiPins.delete(request.pinId, (c) => canSeePreview(actor, c));
        return undefined;
      case "ui_pin_send": {
        const conversation = previewConversation(actor, request.conversation);
        const open = uiPins.open(conversation);
        if (open.length === 0) throw new RequestError("There is no open pin to send.");
        const text = uiFixMessage(open);
        const [kind, id = ""] = conversation.split(/:(.*)/s);
        if (kind === "chat")
          await chats.send({ chatId: id, text, ...(request.controls ? { controls: request.controls } : {}) });
        else runs.send(id, text);
        uiPins.markSent(open);
        return undefined;
      }
      case "ui_pin_clear":
        uiPins.clear(previewConversation(actor, request.conversation), request.sent === true);
        return undefined;
      case "preview_live": {
        const conversation = previewConversation(actor, request.conversation);
        return {
          livePage: await headlessUi.live(
            conversation,
            { width: request.width, height: request.height },
            request.url,
          ),
        };
      }
      case "preview_input": {
        const { conversation: asked, type: _type, ...input } = request;
        return { livePage: await headlessUi.input(previewConversation(actor, asked), input) };
      }
      case "preview_describe": {
        const element = await headlessUi.describeAt(
          previewConversation(actor, request.conversation),
          request.x,
          request.y,
        );
        return { liveElement: (element ?? null) as UiElement | null };
      }
      case "dev_server_scripts": {
        const folder = conversationFolder(previewConversation(actor, request.conversation));
        return { devScripts: { folder, ...devScripts(folder) } };
      }
      case "dev_server_start": {
        const folder = conversationFolder(previewConversation(actor, request.conversation));
        return devServers.start(folder, request.script).id;
      }
      case "dev_server_stop":
        devServers.stop(request.serverId);
        return undefined;
      case "dev_server_logs":
        return { devLogs: devServers.logs(request.serverId) };
      case "ui_flow_list":
        return { uiFlows: uiFlows.list(previewConversation(actor, request.conversation)) };
      case "ui_flow_save": {
        const conversation = previewConversation(actor, request.conversation);
        return uiFlows.save(conversation, {
          name: request.name,
          start: request.start,
          steps: request.steps,
          by: "owner",
        });
      }
      case "ui_flow_delete":
        uiFlows.delete(request.flowId, (c) => canSeePreview(actor, c));
        return undefined;
      case "ui_flow_run": {
        const conversation = previewConversation(actor, request.conversation);
        const flow = uiFlows.get(request.flowId, (c) => c === conversation);
        const access = uiAccessFor(conversation);
        const outcome = await runFlow(flow, (call) => access.call(call));
        if (outcome.failed) throw new RequestError(outcomeText(flow, outcome));
        return undefined;
      }
      case "artifact_list":
        return {
          artifacts: summarizeArtifacts(
            db.listArtifactEvents().flatMap((row) => {
              const visible =
                row.source === "chat"
                  ? team.canSeeChat(actor, row.owner)
                  : team.canSeeRun(actor, { id: row.id, ownerUserId: row.owner });
              return visible
                ? [
                    {
                      source: row.source,
                      conversationId: row.id,
                      conversationTitle: row.title,
                      ownerUserId: row.owner,
                      at: row.at,
                      event: row.event,
                    },
                  ]
                : [];
            }),
          ),
        };
      case "project_add": {
        const project = newProject(request.path, db.listProjects());
        db.addProject(project);
        machines.projectsChanged();
        publishState();
        return project.id;
      }
      case "project_inspect": {
        const project = db.listProjects().find((entry) => entry.id === request.projectId);
        if (!project) throw new RequestError("This project no longer exists.");
        return {
          repository: await inspectRepository(project.path, request),
        };
      }
      case "project_remove":
        // A project is a saved folder: removing it ungroups its runs and leaves them, and their folder, alone.
        db.pool.projectRemoved(actor.userId, request.projectId);
        db.removeProject(request.projectId);
        machines.projectsChanged();
        poolChanged();
        return undefined;
      case "project_git": {
        const project = db.listProjects().find((entry) => entry.id === request.projectId);
        if (!project) throw new RequestError("This project no longer exists.");
        try {
          await changeRepository(project.path, request.change);
        } catch (error) {
          throw new RequestError(error instanceof Error ? error.message : "Git refused the change.");
        }
        return undefined;
      }
      case "git_read":
      case "git_run": {
        const project = db.listProjects().find((entry) => entry.id === request.projectId);
        if (!project) throw new RequestError("This project no longer exists.");
        try {
          return {
            git:
              request.type === "git_read"
                ? await readGit(project.path, request.query)
                : {
                    kind: "run",
                    output: await gitOperations.run(project.path, request.opId, request.action),
                  },
          };
        } catch (error) {
          throw new RequestError(error instanceof Error ? error.message : "Git failed.");
        }
      }
      case "git_cancel":
        gitOperations.cancel(request.opId);
        return undefined;
      case "run_start": {
        // The request's own `id` stays out: `RunParams.id` is the run's id, which only a worker's main
        // service chooses. A client's request ids restart at 1 with every connection.
        const { controls, id: _requestId, type: _type, ...params } = request;
        if (controls === undefined) return runs.start({ ...params, ownerUserId: actor.userId });
        if (params.machineId !== undefined) {
          // A second PC's run takes its approval mode (and thinking on Vidar's engine) with it; the worker
          // stores them under the run's id, chosen here.
          if (controls.profile !== undefined)
            throw new RequestError("Agent profiles work only for runs on this computer.");
          if (params.engine === "omp" || (params.engine === "claude" && controls.thinking !== undefined))
            throw new RequestError(
              params.engine === "omp"
                ? "omp takes no approval mode or thinking from here."
                : "Claude Code takes the approval mode; thinking works only with Vidar's engine.",
            );
          const id = crypto.randomUUID();
          // `auto` stays here: a worker may run an older Vidar without it; it picks a level there as for no choice.
          machines.setStartControls(id, {
            approvals: controls.approvals,
            ...(controls.thinking === undefined || controls.thinking === "auto"
              ? {}
              : { thinking: controls.thinking }),
          });
          return runs.start({ ...params, id, ownerUserId: actor.userId });
        }
        const pinned = await runControls.pin(params, controls);
        try {
          return runs.start({ ...params, ...pinned, ownerUserId: actor.userId });
        } catch (error) {
          runControls.unpin(pinned.id);
          throw error;
        }
      }
      case "run_send": {
        checkMessage(request);
        if (request.controls !== undefined) {
          const run = db.getRun(request.runId);
          if (!run) throw new RequestError("This conversation no longer exists.");
          await runControls.update(run, request.controls);
        }
        if (request.model !== undefined || request.accountId !== undefined)
          runs.setModel(request.runId, request.model, request.accountId);
        runs.send(request.runId, request.text, request.mode, undefined, request.attachments);
        return undefined;
      }
      case "run_plan_approve": {
        const run = db.getRun(request.runId);
        if (!run) throw new RequestError("This conversation no longer exists.");
        await runControls.update(run, { approvals: request.approvals });
        runs.send(request.runId, request.text ?? PLAN_APPROVED);
        return undefined;
      }
      case "run_unqueue":
        runs.unqueue(request.runId, request.queuedId);
        return undefined;
      case "run_answer":
        runs.answer(request.runId, request.approvalId, { allow: request.allow, message: request.message });
        return undefined;
      case "run_reply_question":
        runs.reply(request.runId, request.questionId, request.answer);
        return undefined;
      case "run_undo":
        await runs.undo(request.runId, request.checkpointId);
        return undefined;
      case "run_compact":
        await runs.compact(request.runId);
        return undefined;
      case "run_clear":
        runs.clear(request.runId);
        return undefined;
      case "run_forward":
        runs.setForward(request.runId, request.forward);
        return undefined;
      case "run_stop":
        await runs.stop(request.runId);
        return undefined;
      case "run_tool_cancel":
        await runs.cancelTool(request.runId, request.callId);
        return undefined;
      case "run_remove":
        await runs.remove(request.runIds);
        for (const runId of request.runIds) runControls.unpin(runId);
        return undefined;
      case "run_open":
        send(ws, { type: "run_history", runId: request.runId, events: db.listEvents(request.runId) });
        return undefined;
      case "raw_watch":
        if (request.on) ws.data.rawRuns.add(request.runId);
        else ws.data.rawRuns.delete(request.runId);
        return undefined;
      case "account_add_key":
        await llm.addApiKey(request);
        accountsChanged();
        refreshModels();
        return undefined;
      case "account_add_local":
        await llm.addLocal(request);
        accountsChanged();
        return undefined;
      case "account_login": {
        const loginId = logins.start(
          request,
          (id, event) => send(ws, { type: "login_event", loginId: id, event }),
          (id, result) => {
            ws.data.logins.delete(id);
            send(ws, { type: "login_done", loginId: id, ...result });
            if (!result.ok) return;
            accountsChanged();
            refreshModels();
          },
        );
        ws.data.logins.add(loginId);
        return loginId;
      }
      case "login_answer":
        logins.answer(request.loginId, request.promptId, request.value);
        return undefined;
      case "login_cancel":
        logins.cancel(request.loginId);
        return undefined;
      case "account_remove":
        await llm.remove(request.accountId);
        accountsChanged();
        return undefined;
      case "account_rename":
        llm.rename(request.accountId, request.label);
        accountsChanged();
        return undefined;
      case "account_move":
        llm.reorder(request.accountId, request.position);
        publishState();
        return undefined;
      case "rotation_set":
        llm.setRotation(request.provider, request.mode);
        publishState();
        return undefined;
      case "provider_fallback_set":
        try {
          llm.setFallbackModel(request.provider, request.model ?? undefined);
        } catch (error) {
          throw new RequestError(error instanceof Error ? error.message : String(error));
        }
        publishState();
        return undefined;
      case "quota_refresh": {
        // Members see, and so refresh, only the accounts the owner shares.
        const visible = actor.role === "owner" ? undefined : db.sharedAccounts();
        if (request.accountId !== undefined) {
          if (visible && !visible.has(request.accountId))
            throw new RequestError("This account no longer exists.");
          await planUsage.refresh(request.accountId);
        } else if (visible) await Promise.all([...visible].map((id) => planUsage.refresh(id)));
        else await planUsage.refresh();
        return undefined;
      }
      case "account_share":
        if (!llm.accounts().some((a) => a.id === request.accountId))
          throw new RequestError("This account no longer exists.");
        if (!db.setAccountShared(request.accountId, request.shared))
          throw new RequestError("Only local capacity or an API key authorized for team use can be shared.");
        publishState();
        return undefined;
      case "open_external":
        openExternal(request.url);
        return undefined;
      case "chat_create": {
        checkMessage(request);
        const text = recallMessage(
          request.text,
          forwardByDefault,
          true,
          (query) =>
            recallSearch(
              actor.userId,
              query,
              projectFor(resolveFolder(request.cwd ?? homeDir), db.listProjects())?.id,
            ),
          (ids) => memories.recalled(actor.userId, ids, DIRECT_RECALL),
        );
        return chats.create({
          ...request,
          text,
          ownerUserId: actor.userId,
          controls: await chats.controlsFor(request.controls, request.cwd),
        });
      }
      case "chat_send": {
        checkMessage(request);
        const row = db.getChat(request.chatId);
        if (!row) throw new RequestError("This chat no longer exists.");
        const text = recallMessage(
          request.text,
          row.forward,
          row.ownerUserId === actor.userId,
          (query) =>
            recallSearch(
              actor.userId,
              query,
              projectFor(resolveFolder(request.cwd ?? row.cwd ?? homeDir), db.listProjects())?.id,
            ),
          (ids) => memories.recalled(actor.userId, ids, bots.botOfChat(request.chatId)?.id ?? DIRECT_RECALL),
        );
        // A model picked in a bot's chat becomes the bot's: its wakes must not switch the chat back.
        bots.followChatModel(request.chatId, request.model, request.accountId);
        await chats.send({ ...request, text });
        return undefined;
      }
      case "files_suggest":
        return { files: await suggestFiles(resolveFolder(request.cwd), request.query) };
      case "chat_plan_approve": {
        if (!db.getChat(request.chatId)) throw new RequestError("This chat no longer exists.");
        await chats.send({
          chatId: request.chatId,
          text: request.text ?? PLAN_APPROVED,
          controls: { approvals: request.approvals },
        });
        return undefined;
      }
      case "chat_unqueue":
        chats.unqueue(request.chatId, request.queuedId);
        return undefined;
      case "chat_stop":
        await chats.stop(request.chatId);
        return undefined;
      case "chat_tool_cancel":
        chats.cancelTool(request.chatId, request.callId);
        return undefined;
      case "chat_open": {
        const chat = chats.summary(request.chatId);
        send(ws, {
          type: "chat_history",
          chatId: request.chatId,
          ...chats.open(request.chatId),
          ...(chat ? { chat } : {}),
        });
        return undefined;
      }
      case "import_upload":
        chatImports.upload(actor.userId, request.uploadId, request.offset, request.data);
        return undefined;
      case "claude_import":
        return {
          claudeImport: chatImports.claude(actor.userId, {
            uploadId: request.uploadId,
            dryRun: request.dryRun,
            model: request.model,
            ...(request.projects === undefined ? {} : { projects: request.projects }),
          }),
        };
      case "claude_code_import":
        return {
          claudeCodeImport: chatImports.claudeCode(
            actor.userId,
            {
              dryRun: request.dryRun,
              model: request.model,
              ...(request.memories === undefined ? {} : { memories: request.memories }),
            },
            claudeCodeDir,
            memories,
          ),
        };
      case "claude_code_sync":
        claudeCodeSync.set({ on: request.on, model: request.model.trim(), memories: request.memories });
        return undefined;
      case "chat_search":
        return { chatHits: chatImports.search(actor.userId, request.query, 30) };
      case "fresh_start_counts":
        return {
          freshStartCounts: freshStart.counts(),
          ...(freshStart.progress ? { freshStart: freshStart.progress } : {}),
        };
      case "fresh_start_distill":
        void freshStart.start(request.capUsd);
        return undefined;
      case "fresh_start_stop":
        freshStart.stop();
        return undefined;
      case "fresh_start_clear":
        return { freshStartClear: await freshStart.clear(request.keepBotIds, request.dryRun) };
      case "claude_code_session": {
        const chatId = chatImports.sessionChat(actor.userId, request.sessionId);
        if (chatId === undefined || db.getChat(chatId) === undefined)
          throw new RequestError("This Claude Code session is no longer kept.");
        return { sessionChatId: chatId };
      }
      case "chat_rename":
        chats.rename(request.chatId, request.title);
        return undefined;
      case "chat_topic":
        chats.setTopic(request.chatId, request.topic);
        return undefined;
      case "chat_pin":
        chats.setPinned(request.chatId, request.pinned);
        return undefined;
      case "chat_forward":
        chats.setForward(request.chatId, request.forward);
        return undefined;
      case "chat_keep_warm":
        chats.setKeepWarm(request.chatId, request.minutes);
        return undefined;
      case "chat_delete":
        await chats.delete(request.chatId);
        return undefined;
      case "chat_answer":
        chats.answer(request.chatId, request.approvalId, { allow: request.allow, message: request.message });
        return undefined;
      case "chat_reply_question":
        chats.reply(request.chatId, request.questionId, request.answer);
        return undefined;
      case "chat_undo":
        await chats.undo(request.chatId, request.checkpointId);
        return undefined;
      case "chat_fork":
        // The fork is the caller's own chat; team.ts lets members fork only chats of theirs.
        return chats.fork(request.chatId, request.seq, actor.userId);
      case "chat_compact":
        await chats.compact(request.chatId);
        return undefined;
      case "chat_clear":
        chats.clear(request.chatId);
        return undefined;
      case "chat_plan_set":
        chats.setPlan(request.chatId, request.items);
        return undefined;
      case "layout_set":
        if (layouts.set(actor.userId, request.layout)) publishState();
        return undefined;
      case "layout_template_save": {
        const templateId = layouts.saveTemplate(actor.userId, request.name, request.layout);
        publishState();
        return templateId;
      }
      case "layout_template_apply":
        layouts.applyTemplate(actor.userId, request.templateId);
        publishState();
        return undefined;
      case "layout_template_delete":
        layouts.deleteTemplate(actor.userId, request.templateId);
        publishState();
        return undefined;
      case "layout_template_export":
        send(ws, { type: "layout_template", ...layouts.template(actor.userId, request.templateId) });
        return undefined;
      case "agent_profiles_list":
        send(ws, await listProfiles(request.cwd, homeDir));
        return undefined;
      // The editor sees its change at once: the folder's fresh list goes to this client.
      case "agent_profile_save":
        send(ws, await listProfiles(await saveProfile(request, homeDir), homeDir));
        return undefined;
      case "agent_profile_delete":
        send(ws, await listProfiles(await deleteProfile(request, homeDir), homeDir));
        return undefined;
      case "layout_snapshot_restore":
        layouts.restoreSnapshot(actor.userId, request.snapshotId);
        publishState();
        return undefined;
      case "quick_action_save":
        return quickActions.save(actor.userId, request);
      case "quick_action_delete":
        quickActions.delete(actor.userId, request.quickActionId);
        return undefined;
      case "memory_delete":
        memories.delete(actor.userId, request.memoryId);
        return undefined;
      case "memory_clear":
        memories.clear(actor.userId);
        return undefined;
      case "memory_undo":
        memories.undo(actor.userId, request.changeId);
        return undefined;
      case "status_widget_set":
        statusWidget.set(request);
        return undefined;
      case "plan_reminders_set":
        planReminders.set(request);
        publishState();
        return undefined;
      case "gates_set":
        gates.set(request);
        publishState();
        return undefined;
      case "command_rules_set":
        commandRules.set(request.rules);
        publishState();
        return undefined;
      case "mcp_server_set": {
        const { type: _type, id: _id, ...server } = request;
        await mcpServers.set(server);
        return undefined;
      }
      case "mcp_server_approve":
        await mcpServers.approve(request.serverId, request.approve, request.trust);
        return undefined;
      case "mcp_server_delete":
        await mcpServers.remove(request.serverId);
        return undefined;
      case "mcp_server_check":
        await mcpServers.check(request.serverId);
        return undefined;
      case "tester_settings_set": {
        const { type: _type, id: _id, ...settings } = request;
        tester.setSettings(settings);
        // The check period is the tester bot's own.
        const testerBot = bots.tester();
        if (testerBot && testerBot.intervalMinutes !== settings.everyMinutes)
          bots.set({ botId: testerBot.id, intervalMinutes: settings.everyMinutes });
        return undefined;
      }
      case "finding_decide":
        await findings.decide(request.findingId, request.decision, request.note);
        // Approved: the fix's run, to open beside the card.
        return request.decision === "approve" ? findings.runOf(request.findingId) : undefined;
      case "retro_finding_decide":
        // Approved code: the fix's run, to open beside the card.
        return await retro.decide(request.findingId, request.decision, request.note);
      case "retro_run":
        // Answered once it started; the retro panel shows how it ends.
        void retro.run();
        return undefined;
      case "bot_tester_create":
        return bots.createTester(request.model, request.accountId, tester.settings().everyMinutes);
      case "soul_draft": {
        const bot = bots.get(request.botId);
        if (!bot) throw new RequestError("This bot no longer exists.");
        const text = await draftSoul(llm, bot.model, bot.accountId, soulSources(actor.userId));
        writeSoul(bot.workspace, text, false);
        publishState();
        return undefined;
      }
      case "soul_save": {
        const bot = bots.get(request.botId);
        if (!bot) throw new RequestError("This bot no longer exists.");
        writeSoul(bot.workspace, request.text, request.approve);
        publishState();
        return undefined;
      }
      case "tester_round":
        bots.testerRound();
        return undefined;
      case "service_update":
        if (!selfUpdate) throw new RequestError("This service cannot update itself.");
        try {
          await selfUpdate(request.version);
        } catch (error) {
          throw new RequestError(error instanceof Error ? error.message : String(error));
        }
        return undefined;
      case "tester_env": {
        if (request.op === "start") await tester.env.start();
        else if (request.op === "stop") await tester.env.stop();
        else if (request.op === "reset") await tester.env.reset();
        else await tester.env.update();
        const env = tester.env.view();
        if (env.state === "failed") throw new RequestError(env.error ?? "The test Vidar could not start.");
        return undefined;
      }
      case "preferences_set":
        db.setPreferences(actor.userId, request.preferences);
        preferences.set(actor.userId, request.preferences);
        publishState();
        return undefined;
      case "ledger_query":
        send(ws, {
          type: "ledger_report",
          report: ledger.report(request.from, actor.role === "owner" ? undefined : actor.userId),
        });
        return undefined;
      case "budget_set":
        ledger.setBudget(request.budget);
        return undefined;
      case "budget_remove":
        ledger.removeBudget(request.budgetId);
        return undefined;
      case "telegram_set_token":
        await telegram.setToken(request.token);
        return undefined;
      case "telegram_remove":
        await telegram.remove();
        return undefined;
      case "gateway_pair":
        channel(request.gateway).pair();
        return undefined;
      case "gateway_unpair":
        channel(request.gateway).unpair();
        return undefined;
      case "gateway_test":
        await channel(request.gateway).gateway.test();
        return undefined;
      case "gateway_notify":
        channel(request.gateway).setNotify(request.notify);
        return undefined;
      case "gateway_voice_replies":
        channel(request.gateway).setVoiceReplies(request.on);
        return undefined;
      case "gateway_forward_default":
        forwardByDefault = request.forward;
        saveForwardByDefault(db, forwardByDefault);
        publishState();
        return undefined;
      case "whatsapp_connect":
        await whatsapp.connect(request.connect);
        return undefined;
      case "whatsapp_remove":
        await whatsapp.remove();
        return undefined;
      case "voice_set":
        voice.set(request);
        return undefined;
      case "voice_prepare":
        await voice.prepare();
        return undefined;
      case "voice_transcribe":
        return { text: await voice.transcribe(Buffer.from(request.audio, "base64"), request.mime) };
      case "voice_speak": {
        const spoken = await voice.speak(request.text);
        return { audio: { mime: spoken.mime, data: Buffer.from(spoken.bytes).toString("base64") } };
      }
      case "voice_test":
        return { text: await voice.test() };
      case "schedule_set":
        await scheduler.set(request.schedule);
        return undefined;
      case "schedule_check":
        return { scheduleProblems: await scheduler.check(request.schedule) };
      case "health_dismiss":
        health.dismiss(request.itemId);
        return undefined;
      case "schedule_remove":
        scheduler.remove(request.scheduleId);
        return undefined;
      case "schedule_run_now":
        return scheduler.runNow(request.scheduleId);
      case "task_set": {
        // Only the tester's findings link a card to a finding; an edit keeps the link the card has.
        const { findingId: _given, retroFindingId: _retro, ...task } = request.task;
        const linked = tasks.views().find((view) => view.task.id === task.id)?.task;
        tasks.set(
          {
            ...task,
            ...(linked?.findingId ? { findingId: linked.findingId } : {}),
            ...(linked?.retroFindingId ? { retroFindingId: linked.retroFindingId } : {}),
          },
          undefined,
          actor.userId,
        );
        return undefined;
      }
      case "task_move":
        tasks.move(request.taskId, request.status);
        return undefined;
      case "task_remove":
        tasks.remove(request.taskId);
        return undefined;
      case "task_remove_many":
        tasks.removeMany(request.taskIds);
        return undefined;
      case "task_start": {
        const task = db.getTask(request.taskId)?.task;
        // A finding's card is started by approving its fix: on a branch of its own, with the tester checking it.
        if (task?.findingId || task?.retroFindingId)
          throw new RequestError(
            "Approve the finding's fix on its card instead: it runs on a branch of its own.",
          );
        // A card handed to a bot is the bot's to work on: Start wakes it instead of starting a run (with the
        // issue's brief for a Jira card).
        if (task?.botId) {
          if (db.getJiraLink(request.taskId)) await jira.hand(request.taskId, { botId: task.botId });
          else await bots.takeCard(request.taskId);
          return undefined;
        }
        // A Jira task's run starts from the issue's brief.
        if (db.getJiraLink(request.taskId))
          return jira.startSession(request.taskId, actor.role === "owner" ? undefined : actor.userId);
        return tasks.start(request.taskId, actor.role === "owner" ? undefined : actor.userId);
      }
      case "inbox_read":
        inbox.read(request.itemIds, request.read);
        return undefined;
      case "inbox_archive":
        inbox.archive(request.itemIds, request.archived);
        return undefined;
      case "remote_set":
        await remote.set(request);
        return undefined;
      case "remote_pair":
        if (request.userId !== undefined && !team.has(request.userId))
          throw new RequestError("This person is no longer on the team.");
        await remote.pair(request.baseUrl, request.userId);
        return undefined;
      case "remote_revoke":
        if (!devices.revoke(request.deviceId)) throw new RequestError("This device is no longer paired.");
        for (const socket of connected)
          if (socket.data.deviceId === request.deviceId) socket.close(CLOSE_REVOKED, "device revoked");
        return undefined;
      case "remote_tunnel":
        remote.tunnel(request.on);
        return undefined;
      case "push_subscribe":
        if (ws.data.deviceId === undefined)
          throw new RequestError("Notifications on the phone need the app opened through remote access.");
        push.subscribe(ws.data.deviceId, actor.userId, request);
        return undefined;
      case "push_unsubscribe":
        push.unsubscribe(request.endpoint, actor.userId);
        return undefined;
      case "push_topics":
        push.topics(request.endpoint, actor.userId, request.topics);
        return undefined;
      case "push_test":
        await push.test(request.endpoint, actor.userId);
        return undefined;
      case "team_invite": {
        // Checked first, so no user is created that cannot pair a device.
        const base = remote.baseUrl(request.baseUrl);
        const user = team.invite(request.name, request.role);
        await remote.pair(base, user.id);
        return user.id;
      }
      case "team_set_role":
        team.setRole(request.userId, request.role);
        return undefined;
      case "team_remove":
        team.remove(request.userId);
        roomRevisions.delete(request.userId);
        invalidateRooms(db.listUsers().map((u) => u.id));
        devices.forgetUser(request.userId);
        runs.handOver(request.userId, OWNER_USER_ID);
        chats.handOver(request.userId, OWNER_USER_ID);
        layouts.forgetUser(request.userId);
        preferences.delete(request.userId);
        quickActions.forgetUser(request.userId);
        memories.forgetUser(request.userId);
        for (const socket of connected)
          if (socket.data.userId === request.userId) socket.close(CLOSE_REVOKED, "user removed");
        return undefined;
      case "team_share_engines":
        team.setSharedEngines(request.engines);
        return undefined;
      case "worker_pair":
        machines.openPairing(remote.baseUrl(request.baseUrl));
        return undefined;
      case "worker_remove":
        machines.remove(request.workerId);
        return undefined;
      case "machine_consult_set":
        machines.setConsult(request.machineId, request.projectIds);
        return undefined;
      case "machine_task_set":
        machines.setTasks(request.machineId, request.projectIds);
        return undefined;
      case "worker_join":
        await worker.join(request.url, request.code, request.name ?? hostname());
        return undefined;
      case "worker_leave":
        await worker.leave();
        return undefined;
      case "call_start":
        if (!voice.canTranscribe())
          throw new RequestError("Speech to text is not downloaded yet: Gateways › Voice › Download.");
        return calls.start(request.chatId, ws, (callId, event) =>
          send(ws, { type: "call_event", callId, event }),
        );
      case "call_audio":
        calls.audio(request.callId, ws, Buffer.from(request.audio, "base64"), request.final);
        return undefined;
      case "call_barge":
        calls.barge(request.callId, ws);
        return undefined;
      case "call_end":
        calls.end(request.callId, ws);
        return undefined;
      case "doc_read":
        return { doc: readDoc(request.path) };
      case "doc_asset":
        return { dataUrl: readDocAsset(request.path) };
      case "device_add":
        await espDevices.add(request);
        return undefined;
      case "device_import":
        return { deviceIds: await espDevices.import(request.path, homeDir) };
      case "device_generate": {
        const { id, key } = await espDevices.generate(request);
        return { createdId: id, deviceKey: key };
      }
      case "device_remove":
        await espDevices.remove(request.deviceId);
        deviceAgents.forget(request.deviceId);
        field.forgetBox(request.deviceId);
        return undefined;
      case "site_save":
        return field.saveSite(request.site);
      case "site_remove":
        field.removeSite(request.siteId);
        return undefined;
      case "box_profile_set": {
        const { type: _type, id: _id, ...params } = request;
        field.setBox(params);
        return undefined;
      }
      case "maintenance_start":
        return field.startMaintenance(request.target, request.hours, request.reason, BY_USER);
      case "maintenance_end":
        field.endMaintenance(request.maintenanceId);
        return undefined;
      case "incident_open": {
        const { incident } = field.open({
          title: request.title,
          severity: request.severity,
          ...(request.siteId ? { siteId: request.siteId } : {}),
          ...(request.deviceId ? { deviceId: request.deviceId } : {}),
          ...(request.detail ? { evidence: request.detail } : {}),
          ...(request.botId ? { botId: request.botId } : {}),
          by: BY_USER,
        });
        return incident.id;
      }
      case "incident_update":
        field.update(request.incidentId, {
          ...(request.status ? { status: request.status } : {}),
          ...(request.note ? { note: request.note } : {}),
          ...(request.botId === undefined ? {} : { botId: request.botId }),
          ...(request.issueUrl === undefined ? {} : { issueUrl: request.issueUrl }),
          by: BY_USER,
        });
        // Changing an incident in the app takes it up: its escalation stops.
        reports.ack(request.incidentId);
        return undefined;
      case "device_events_list":
        return { deviceEvents: field.history(request.deviceId, request.limit ?? 500) };
      case "device_history":
        return { deviceHistory: field.histories(request.from, request.cellMinutes) };
      case "field_settings_set":
        scanner.setSettings(request.settings);
        return undefined;
      case "field_scan":
        scanner.scan();
        return undefined;
      case "box_snapshot_take":
        return (await scanner.snapshot(request.deviceId, "asked for", BY_USER)).id;
      case "box_snapshots_list":
        return { boxSnapshots: scanner.snapshots(request.deviceId) };
      case "rollout_start":
        return rollouts.begin({
          kind: request.kind,
          version: request.version,
          ...(request.deviceIds ? { deviceIds: request.deviceIds } : {}),
          ...(request.batchSize ? { batchSize: request.batchSize } : {}),
          ...(request.watchMinutes ? { watchMinutes: request.watchMinutes } : {}),
          by: BY_USER,
        });
      case "rollout_control":
        rollouts.control(request.rolloutId, request.action);
        return undefined;
      case "reach_settings_set":
        reports.setSettings(request.settings);
        return undefined;
      case "report_make":
        return reports.make(request.kind);
      case "today_get":
        send(ws, { type: "today", view: await today.view(request.day) });
        return undefined;
      case "today_make":
        await today.make(request.day);
        return undefined;
      case "today_settings_set":
        today.setSettings(request.settings);
        return undefined;
      case "incident_ack":
        if (!field.openIncidents().some((i) => i.id === request.incidentId))
          throw new RequestError("That incident is resolved or gone.");
        reports.ack(request.incidentId);
        return undefined;
      case "work_order_save":
        return fieldOps.saveOrder(request.order, BY_USER);
      case "work_order_report": {
        const order = db.getWorkOrder(request.workOrderId);
        if (actor.role !== "owner" && order?.technicianId !== actor.userId)
          throw new RequestError("Only the owner and this work order's technician report on it.");
        const reporter =
          actor.role === "owner"
            ? BY_USER
            : (db.listUsers().find((u) => u.id === actor.userId)?.name ?? "the technician");
        fieldOps.report(
          request.workOrderId,
          {
            status: request.status,
            ...(request.result ? { result: request.result } : {}),
            ...(request.visitAt ? { visitAt: request.visitAt } : {}),
          },
          reporter,
        );
        return undefined;
      }
      case "notice_decide":
        fieldOps.decide(request.noticeId, {
          status: request.status,
          ...(request.body ? { body: request.body } : {}),
          ...(request.note ? { note: request.note } : {}),
        });
        return undefined;
      case "stock_save":
        return fieldOps.saveStock(request.item);
      case "stock_remove":
        fieldOps.removeStock(request.itemId);
        return undefined;
      case "engineering_settings_set":
        engineering.setSettings(request.settings);
        return undefined;
      case "engineering_link":
        await engineering.link(request.botId, request.source);
        return undefined;
      case "engineering_poll":
        await engineering.poll();
        return undefined;
      case "infra_settings_set":
        infra.setSettings(request.settings);
        return undefined;
      case "infra_scan":
        await infra.scan(true);
        return undefined;
      case "incident_photo":
        return { photo: field.readPhoto(request.incidentId, request.index) };
      case "device_agent_set":
        await deviceAgents.set(request);
        return undefined;
      case "bot_create":
        return bots.create(request.bot);
      case "bot_team_create":
        return request.team === "github"
          ? bots.createGithubTeam(request.model, request.accountId)
          : bots.createTeam(request.model, request.accountId);
      case "bot_set": {
        const { type: _type, id: _id, ...params } = request;
        bots.set(params);
        // Its tools are fixed while its agent lives: changed mail accounts, GitHub work or asking start a new one at rest.
        if (
          params.mailAccounts !== undefined ||
          params.github !== undefined ||
          params.askFirst !== undefined
        ) {
          const chatId = bots.view(params.botId).chatId;
          if (chatId) await chats.refreshTools(chatId);
        }
        return undefined;
      }
      case "goal_review":
        bots.reviewGoal(request.botId, request.decision, request.note);
        return undefined;
      case "goal_template_save":
        return { createdId: bots.saveTemplate(request.template) };
      case "goal_template_remove":
        bots.removeTemplate(request.templateId);
        return undefined;
      case "bot_remove":
        bots.remove(request.botId);
        return undefined;
      case "bot_lesson_remove":
        bots.forgetLesson(request.botId, request.lessonId);
        return undefined;
      case "bot_retry":
        await bots.retry(request.botId);
        return undefined;
      case "talk_send":
        return { createdId: String(await agents.ownerSend(request.to, request.text, request.thread)) };
      case "talk_resume":
        await agents.resume(request.thread);
        return undefined;
      case "talk_drop":
        agents.drop(request.thread);
        return undefined;
      case "device_notes_read":
        return { deviceNotes: deviceAgents.readNotes(request.deviceId, request.revision) };
      case "protocol_card_list":
        return { protocolCards: deviceAgents.cards(request.deviceId) };
      case "protocol_view_list":
        return {
          protocolViews: deviceHomes.protocolViews(request.deviceId, deviceAgents.cards(request.deviceId)),
        };
      case "device_rename":
        espDevices.rename(request);
        return undefined;
      case "device_chat":
        return startDeviceChat(request.deviceId);
      case "device_port_link":
        deviceAgents.home(request.deviceId);
        serialHub.link(request.deviceId, request.port ?? undefined);
        return undefined;
      case "device_usb_identify":
        // Boards reboot one by one; the links show up in the state as they are found.
        void serialHub
          .identify()
          .catch((error: unknown) => console.error("Identifying USB boards failed:", error));
        return undefined;
      case "device_serial_send":
        serialHub.send(request.deviceId, request.text);
        return undefined;
      case "device_serial_reset":
        serialHub.reset(request.deviceId);
        return undefined;
      case "device_serial_read":
        return { serialLines: serialHub.read(request.deviceId, request.lines ?? 500) };
      case "device_home_list":
        deviceAgents.home(request.deviceId);
        return { homeFiles: deviceHomes.list(request.deviceId, request.folder) };
      case "device_home_read":
        return { homeFile: deviceHomes.read(request.deviceId, request.path) };
      case "device_worklog":
        deviceAgents.home(request.deviceId);
        return { worklog: deviceHomes.worklog(request.deviceId, request) };
      case "device_cameras_set":
        deviceAgents.home(request.deviceId);
        cameraFeeds.set(request.deviceId, request.cameras);
        publishState();
        return undefined;
      case "device_camera_snapshot":
        return { homeFile: await cameraFeeds.snapshot(request.deviceId, request.camera) };
      case "device_home_open": {
        const home = deviceAgents.home(request.deviceId);
        if (!home) throw new RequestError("This device has no home folder.");
        openFolder(home);
        return undefined;
      }
      case "device_command":
        return { reply: await espDevices.command(request.deviceId, request.cmd) };
      case "device_refresh":
        return { reply: await espDevices.refresh(request.deviceId) };
      case "device_request":
        return { reply: await espDevices.request(request.deviceId, request.message) };
      case "device_camera": {
        const { deviceId, id: _id, type: _type, ...options } = request;
        return { photo: await espDevices.camera(deviceId, options) };
      }
      case "device_releases":
        return { releases: espDevices.releases(request.deviceId) };
      case "device_firmware":
        await espDevices.firmware(request);
        return undefined;
      case "device_firmware_cancel":
        espDevices.cancelFirmware(request.deviceId);
        return undefined;
      case "device_firmware_settings":
        await espDevices.firmwareSettings(request);
        return undefined;
      case "jira_connect":
        await jira.connect(request);
        return undefined;
      case "jira_import_token_file":
        await jira.importTokenFile(request.site);
        return undefined;
      case "jira_test":
        return { text: await jira.test() };
      case "jira_remove":
        await jira.remove();
        return undefined;
      case "jira_sync":
        await jira.sync();
        return undefined;
      case "jira_set_interval":
        jira.setInterval(request.intervalMinutes);
        return undefined;
      case "jira_set_ask":
        jira.setAsk(request.ask);
        return undefined;
      case "jira_undo":
        await jira.undo(request);
        return undefined;
      case "jira_project_folder":
        jira.setProjectFolder(request.project, request.folder);
        return undefined;
      case "jira_board":
        return { jiraBoard: await jira.board(request) };
      case "jira_backlog":
        return { jiraBacklog: await jira.backlog(request.boardId, request.mine) };
      case "jira_board_set":
        jira.setBoard(request.project, request.boardId);
        return undefined;
      case "jira_issue":
        return { jiraIssue: await jira.issue(request) };
      case "jira_comment":
        await jira.comment(request, request.text);
        return undefined;
      case "jira_transitions":
        return { transitions: await jira.transitions(request) };
      case "jira_move": {
        const transitions = await jira.move(request.taskId, request.status);
        return transitions ? { transitions } : undefined;
      }
      case "jira_transition":
        await jira.transition(request, request.transitionId);
        return undefined;
      case "jira_assign": {
        const warning = jira.assign(request.taskId, request);
        return warning ? { text: warning } : undefined;
      }
      case "jira_hand":
        return jira.hand(request.taskId, request);
      case "jira_unhand":
        jira.unhand(request.taskId);
        return undefined;
      case "github_app_create": {
        // Made through GitHub's manifest flow in the browser, with events to this window only (ADR 0034).
        const loginId = logins.start(
          { provider: "github-app", label: request.name },
          (id, event) => send(ws, { type: "login_event", loginId: id, event }),
          (id, result) => {
            ws.data.logins.delete(id);
            send(ws, { type: "login_done", loginId: id, ...result });
          },
          (interaction) =>
            github.create(
              { name: request.name, ...(request.organization ? { organization: request.organization } : {}) },
              interaction,
            ),
        );
        ws.data.logins.add(loginId);
        return loginId;
      }
      case "github_app_set":
        await github.set(request.appId, request.privateKey);
        return undefined;
      case "github_app_remove":
        await github.remove();
        return undefined;
      case "github_refresh":
        await github.refresh();
        await github.poll();
        return undefined;
      case "github_prs":
        return { githubPrs: await prTimeline.view(request.repo, request.refresh === true) };
      case "github_pr_merge": {
        // The bots' own merge path (ADR 0034), in the owner's hands: as Vidar's app, squashed, only while the
        // head is the commit the page showed.
        if (!github.connected)
          throw new RequestError("Vidar's GitHub App is not set up. Set it up on the GitHub page.");
        await github
          .access(
            () => "all",
            () => "own",
            "owner",
          )
          .merge(request.repo, request.number, { method: "squash", sha: request.head });
        prTimeline.forget(request.repo);
        return undefined;
      }
      case "github_settings_set": {
        const { type: _type, id: _id, ...change } = request;
        github.setSettings(change);
        return undefined;
      }
      case "jira_draft_comment":
        return jira.draftComment(request.taskId);
      case "mail_client_set":
        await mail.setGoogleClient(request.clientId, request.clientSecret);
        return undefined;
      case "mail_login": {
        // A Gmail sign-in goes on like a model account's: events to this window only (ADR 0033).
        const loginId = logins.start(
          {
            provider: "gmail",
            label: request.label,
            ...(request.accountId ? { accountId: request.accountId } : {}),
          },
          (id, event) => send(ws, { type: "login_event", loginId: id, event }),
          (id, result) => {
            ws.data.logins.delete(id);
            send(ws, { type: "login_done", loginId: id, ...result });
          },
          (interaction) => mail.login(request.label, request.accountId, interaction),
        );
        ws.data.logins.add(loginId);
        return loginId;
      }
      case "mail_imap_add": {
        const { type: _type, id: _id, ...input } = request;
        return mail.addImap(input);
      }
      case "mail_account_rename":
        mail.rename(request.accountId, request.label);
        return undefined;
      case "mail_account_remove":
        await mail.remove(request.accountId);
        return undefined;
      case "mail_account_test":
        return { text: await mail.test(request.accountId) };
    }
  };

  /**
   * A request from an agent's vidar_do (ADR 0031): no window sent it, so a stand-in socket collects what the
   * service would send that window (a chat's history, a run's events) for the agent to read.
   */
  const handleForAgent = async (actor: Actor, request: ClientRequest) => {
    const frames: unknown[] = [];
    const socket = {
      data: { greeted: true, rawRuns: new Set<string>(), logins: new Set<string>() },
      send: (frame: string) => {
        frames.push(JSON.parse(frame));
        return frame.length;
      },
    } as unknown as ServerWebSocket<Connection>;
    const answer = await handle(socket, actor, request);
    return { answer: typeof answer === "string" ? { createdId: answer } : answer, frames };
  };

  /** The person an agent acts for: the computer's owner as on this computer, anyone else by their role. */
  const agentActor = (userId: string | undefined): Actor | undefined =>
    userId === undefined || userId === OWNER_USER_ID ? LOCAL_OWNER : team.actor(userId);

  /** The app itself for one conversation's agent, in its owner's name (ADR 0031). */
  function vidarFor(self: { kind: "chat" | "run"; id: string }, ownerOf: () => string | undefined) {
    return vidarControl({
      self,
      state: () => {
        const actor = agentActor(ownerOf());
        return actor ? state(actor) : undefined;
      },
      handle: (request) => {
        const actor = agentActor(ownerOf());
        if (!actor) throw new RequestError("The conversation's owner is no longer on the team.");
        return handleForAgent(actor, request);
      },
    });
  }

  /** One set of handlers for both listeners; a remote socket carries its device's id and user. */
  const websocket: WebSocketHandler<Connection> = {
    // A recording from the mic button arrives as one base64 frame.
    maxPayloadLength: 24 * 1024 * 1024,
    open(ws) {
      connected.add(ws);
    },
    async message(ws, raw) {
      if (ws.data.deviceId !== undefined) devices.seen(ws.data.deviceId);
      const message = typeof raw === "string" ? parseFrame(ClientMessage, raw) : undefined;
      if (!message) {
        const { id, problem } =
          typeof raw === "string" ? clientFrameProblem(raw) : { id: undefined, problem: "Frame is binary." };
        console.warn(`Refused a client frame: ${problem}`);
        // A request with an id gets its failed ack at once, so the client's wait ends instead of timing out.
        if (id !== undefined) send(ws, { type: "ack", id, ok: false, error: problem });
        else
          send(ws, {
            type: "error",
            code: "bad_frame",
            message: `Frame is not a valid client message. ${problem}`,
          });
        return;
      }
      if (message.type === "hello") {
        // An older client within the window is served: every bump since its version only added (`MIN_CLIENT_PROTOCOL`).
        if (message.protocolVersion < MIN_CLIENT_PROTOCOL || message.protocolVersion > PROTOCOL_VERSION) {
          send(ws, {
            type: "error",
            code: "protocol_mismatch",
            message: `Service speaks protocol v${PROTOCOL_VERSION}, client sent v${message.protocolVersion}.`,
          });
          ws.close(CLOSE_PROTOCOL_MISMATCH, "protocol mismatch");
          return;
        }
        if (ws.data.greeted) return;
        const actor = actorOf(ws);
        if (!actor) {
          ws.close(CLOSE_REVOKED, "user removed");
          return;
        }
        ws.data.greeted = true;
        greetedClients++;
        sockets.add(ws);
        send(ws, { type: "welcome", protocolVersion: PROTOCOL_VERSION, status: status() });
        send(ws, { type: "state", state: state(actor) });
        void modelsMessage().then((models) => send(ws, models));
        // Remote clients get only what their user may see, frame by frame (`publish`).
        if (ws.data.userId === undefined) ws.subscribe(CLIENTS_TOPIC);
        publish({ type: "status", status: status() });
        return;
      }
      if (!ws.data.greeted) {
        send(ws, { type: "error", code: "not_greeted", message: "Send hello first." });
        return;
      }
      if (message.type === "ping") {
        send(ws, { type: "pong", id: message.id });
        return;
      }
      try {
        const actor = actorOf(ws);
        if (!actor) throw new RequestError("This person is no longer on the team.");
        const result = await handle(ws, actor, message);
        send(ws, {
          type: "ack",
          id: message.id,
          ok: true,
          ...(typeof result === "string" ? { createdId: result } : result),
        });
      } catch (error) {
        if (!(error instanceof RequestError)) console.error(`Request ${message.type} failed:`, error);
        const text = error instanceof RequestError ? error.message : "The service hit an unexpected error.";
        send(ws, { type: "ack", id: message.id, ok: false, error: text });
      }
    },
    close(ws) {
      connected.delete(ws);
      calls.closed(ws);
      cadRelay.closed(ws);
      uiRelay.closed(ws);
      if (!ws.data.greeted) return;
      for (const loginId of ws.data.logins) logins.cancel(loginId);
      greetedClients--;
      sockets.delete(ws);
      if (ws.data.userId === undefined) ws.unsubscribe(CLIENTS_TOPIC);
      publish({ type: "status", status: status() });
    },
  };

  const remote = new RemoteAccess({
    db,
    devices,
    machines,
    websocket,
    socketData: (device) => ({
      greeted: false,
      rawRuns: new Set(),
      logins: new Set(),
      deviceId: device.id,
      userId: device.userId,
    }),
    workerSocketData: (workerId) => ({ greeted: false, rawRuns: new Set(), logins: new Set(), workerId }),
    artifacts: (pathname) => artifactPreviews.serve(pathname, "'self'"),
    // Device cameras are the owner's, like the devices.
    cameras: (pathname, userId, signal) =>
      userId === OWNER_USER_ID
        ? (cameraFeeds.serve(pathname, signal) ??
          (pathname.startsWith(FINDING_PATH)
            ? Promise.resolve(findings.serve(pathname) as Response)
            : undefined))
        : undefined,
    webhook: { path: () => whatsapp.webhookPath(), handle: (request) => whatsapp.handleWebhook(request) },
    changed: publishState,
    options: remoteOptions ?? {},
  });

  /**
   * Vidar's own tools for agents in other engines (ADR 0067). The owner's: an agent outside Vidar gets the
   * boards, the memory and Jira and reads the other agents; a bot (by its handle) and a run (`run:<id>`) get
   * what their conversation in Vidar gets, and write to other agents in their own name.
   */
  const mcpEndpoint = new McpEndpoint({
    version,
    session: (as): McpSession | undefined => {
      const memoryFor = (source: string, folder: string | undefined, recaller: string = DIRECT_RECALL) =>
        withDesigns(
          memories.accessFor(
            () => OWNER_USER_ID,
            source,
            () => projectOfFolder(folder),
            () => recaller,
          ),
          () => OWNER_USER_ID,
        );
      if (as === undefined)
        return {
          root: homeDir,
          served: servedTools({
            devices: deviceAccess(),
            agents: {
              list: () => agents.list(),
              read: (to, last) => agents.read(to, last),
              send: () => Promise.reject(new RequestError("An agent outside Vidar cannot write to agents.")),
            },
            agentsReadOnly: true,
            memory: memoryFor("mcp", undefined),
            ...(jira.connected ? { jira: jira.access(() => undefined) } : {}),
          }),
        };
      if (as.startsWith("run:")) {
        const runId = as.slice("run:".length);
        const run = runs.ownerOf(runId) === OWNER_USER_ID ? db.getRun(runId) : undefined;
        if (!run) return undefined;
        return {
          root: run.cwd,
          served: servedTools({
            devices: deviceAccess(),
            agents: agents.accessFor({ kind: "run", id: runId }),
            memory: memoryFor(`run:${runId}`, run.cwd),
            ...(jira.connected ? { jira: jira.access(() => jira.keyOfRun(runId), { runId }) } : {}),
          }),
        };
      }
      const bot = bots.byHandle(as.replace(/^@/, "").toLowerCase());
      if (!bot) return undefined;
      const chatId = bots.view(bot.id).chatId;
      return {
        root: bot.workspace,
        context: bot.deviceId
          ? [
              bots.context(bot.id),
              espDevices.chatContext(bot.deviceId),
              deviceAgents.context(bot.deviceId),
            ].join("\n")
          : bots.context(bot.id),
        served: servedTools({
          // Asking first (the bot's setting) is read at each call, as in its chat.
          devices: { ...deviceAccess(bot.deviceId), ask: () => bots.byHandle(bot.handle)?.askFirst === true },
          agents: agents.accessFor(
            bot.deviceId ? { kind: "device", id: bot.deviceId } : { kind: "bot", id: bot.id },
          ),
          memory: memoryFor(`bot:${bot.handle}`, bot.workspace, bot.id),
          bot: bots.access(bot.id),
          ...(jira.connected ? { jira: jira.access(() => undefined, chatId ? { chatId } : undefined) } : {}),
        }),
      };
    },
  });

  const server: Server<Connection> = Bun.serve<Connection>({
    // Loopback, unauthenticated: the computer's own app. Devices reach the service through `remote`.
    hostname: "127.0.0.1",
    port,
    async fetch(request, server) {
      const { pathname } = new URL(request.url);
      // Vidar's own tools over MCP (ADR 0067), for programs on this computer: a web page (anything that
      // sends an Origin the app does not have) is refused, as it is for the socket below.
      if (mcpEndpoint.handles(pathname)) {
        const from = request.headers.get("origin");
        if (from !== null && !LOCAL_ORIGINS.has(from))
          return new Response("This page may not connect to Vidar.", { status: 403 });
        // A tool call may wait minutes for a board or for another agent's answer.
        server.timeout(request, 0);
        return mcpEndpoint.handle(request, pathname);
      }
      // Meta's webhook for the WhatsApp Cloud API; it reaches this loopback address through a tunnel.
      if (pathname === whatsapp.webhookPath()) return whatsapp.handleWebhook(request);
      // An artifact preview in the app's iframe: a page load carries no Origin, and the token is the key.
      const preview = artifactPreviews.serve(
        pathname,
        [...LOCAL_ORIGINS].join(" "),
        new URL(request.url).searchParams.has("bridge") ? uiPreviews.bridge : undefined,
      );
      if (preview) return preview;
      // The CAD pane's host page and SolidCraft's files: static, read-only, framed by the app (ADR 0023).
      if (pathname.startsWith(CAD_PATH)) return solidcraft.serve(pathname, [...LOCAL_ORIGINS]);
      // A device camera in the app's <img>: a picture load carries no Origin, and the token is the key.
      const camera = cameraFeeds.serve(pathname, request.signal);
      if (camera) return camera;
      // A finding's picture in the app's <img>: a picture load carries no Origin, and the token is the key.
      const findingPicture = findings.serve(pathname);
      if (findingPicture) return findingPicture;
      // The look-only page (ADR 0042 §3B): its token is the key, and its socket may only read.
      if (lookPages.isSocket(pathname)) {
        const look = {
          greeted: false,
          rawRuns: new Set<string>(),
          logins: new Set<string>(),
          lookOnly: true,
        };
        if (server.upgrade(request, { data: look })) return undefined;
        return new Response("Connect over WebSocket.", { status: 426 });
      }
      const looked = await lookPages.serve(request, pathname);
      if (looked) return looked;
      const origin = request.headers.get("origin");
      // Vidar's own dev UI shown in a preview pane (phase 4) is the app too: its proxy may connect. A test
      // Vidar (ADR 0042 §3A) lets in any page on this computer: its data is sample data.
      if (
        origin !== null &&
        !LOCAL_ORIGINS.has(origin) &&
        !uiPreviews.originsOf(LOCAL_ORIGINS).has(origin) &&
        !(loopbackOrigins && LOOPBACK_ORIGIN.test(origin))
      )
        return new Response("This page may not connect to Vidar.", { status: 403 });
      if (server.upgrade(request, { data: { greeted: false, rawRuns: new Set(), logins: new Set() } }))
        return undefined;
      return new Response("Vidar service: connect over WebSocket", { status: 426 });
    },
    websocket,
  });

  // Started once the server exists: both may publish frames at once.
  scheduler.start();
  repositoryScanner.start();
  voice.start();
  remote.start();
  machines.start();
  void telegram.start();
  void whatsapp.start();
  void worker.start();
  void espDevices.start();
  void serialHub
    .start()
    .catch((error: unknown) => console.error("The serial ports could not be read:", error));
  bots.start();
  void deviceAgents.start();
  scanner.start();
  rollouts.start();
  infra.start();
  engineering.start();
  reports.start();
  today.start();
  void jira.start();
  void mail.start();
  void github.start();
  statusWidget.start();
  mcpServers.start();

  return {
    port: server.port ?? port,
    runExtras: (run) => {
      const owner = runs.ownerOf(run.runId);
      const controls = runControls.controls(run.runId);
      return {
        ...(owner === undefined
          ? {}
          : {
              memory: withDesigns(
                memories.accessFor(
                  () => runs.ownerOf(run.runId),
                  `run:${run.runId}`,
                  () => projectOfFolder(db.getRun(run.runId)?.cwd),
                ),
                () => runs.ownerOf(run.runId),
              ),
              cad: cadAccessFor(() => runs.ownerOf(run.runId), { kind: "run", id: run.runId }),
            }),
        ...(jira.connected && owner === OWNER_USER_ID
          ? { jira: jira.access(() => jira.keyOfRun(run.runId), { runId: run.runId }) }
          : {}),
        ...(owner === OWNER_USER_ID && mail.any("all") ? { mail: mail.access(() => "all") } : {}),
        ...(owner === OWNER_USER_ID && github.connected
          ? {
              github: github.access(
                () => "all",
                () => "mode",
                "owner",
              ),
            }
          : {}),
        // The owner's devices, as in the owner's chats: a run can add and work on boards too.
        ...(owner === OWNER_USER_ID
          ? {
              devices: deviceAccess(),
              mcp: mcpServers,
              agents: agents.accessFor({ kind: "run", id: run.runId }),
              ui: uiAccessFor(`run:${run.runId}`),
              field: field.access("your agent"),
            }
          : {}),
        ...(controls === undefined ? {} : { controls }),
        vidar: vidarFor({ kind: "run", id: run.runId }, () => runs.ownerOf(run.runId)),
        // A run starts with its core tools; device, field, Jira, agent and app tools load on demand (ADR 0028).
        toolGroups: [],
        archive: databaseArchive(db),
        planReminders: () => planReminders.get(),
        gates: () => gates.get(),
      };
    },
    stop: async () => {
      // The snapshot folder is this service's: agents started after it stops keep checkpoints in memory.
      setSnapshotRoot(undefined);
      commandRules.close();
      repositoryScanner.stop();
      memorySelector.stop();
      // Frames held back for their turn are not sent: the database closes after this.
      stateClosed = true;
      clearTimeout(stateTimer);
      freshStart.close();
      distiller?.stop();
      consultations.stop();
      cadRelay.stop();
      boards.stop();
      uiPreviews.stop();
      await mcpServers.stop();
      uiRelay.stop();
      await headlessUi.stop();
      await devServers.stopAll();
      await tester.env.close();
      clearInterval(testerWatch);
      clearInterval(retroTimer);
      clearInterval(modelRefresh);
      clearInterval(runPrune);
      stopHearingFailures();
      await headless.stop();
      logins.cancelAll();
      gitOperations.cancelAll();
      calls.stopAll();
      claudeCodeSync.stop();
      planUsage.stop();
      scheduler.stop();
      voice.stop();
      machines.stop();
      espDevices.stop();
      serialHub.stop();
      bots.stop();
      scanner.stop();
      rollouts.stop();
      infra.stop();
      engineering.stop();
      reports.stop();
      today.stop();
      jira.stop();
      github.stop();
      statusWidget.stop();
      await Promise.all([telegram.stop(), whatsapp.stop(), worker.stop()]);
      await Promise.all([runs.stopAll(), chats.stopAll(), ledger.stop(), piSessionLog?.stop()]);
      await Promise.all([remote.stop(), server.stop(true)]);
    },
  };
}
