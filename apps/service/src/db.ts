import { Database } from "bun:sqlite";
import { type LogCursor, localDay, type SpendByScope, type UsageRecord } from "@cockpit/ledger";
import type { Account, AccountMetaStore, RotationMode } from "@cockpit/llm";
import {
  Budget,
  ChatMessage,
  type EngineId,
  FINAL_STATUSES,
  InboxItem,
  Layout,
  type LedgerDay,
  type LedgerRow,
  type LedgerSource,
  type Project,
  RunEvent,
  type RunStatus,
  Schedule,
  ScheduleFire,
  type StoredRunEvent,
  Task,
  type TaskRun,
} from "@cockpit/protocol";

/**
 * Ordered schema migrations. Index + 1 is the schema version the migration produces.
 * Append only: never edit a migration that has shipped.
 */
export const MIGRATIONS: readonly string[] = [
  // 1: workspaces. v1 has one user, but every later table hangs off a workspace so team use needs no rewrite.
  `CREATE TABLE workspaces (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   INSERT INTO workspaces (id, name, created_at) VALUES ('personal', 'Personal', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`,
  // 2: projects, runs and their events.
  `CREATE TABLE projects (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     name TEXT NOT NULL,
     path TEXT NOT NULL UNIQUE,
     added_at TEXT NOT NULL
   );
   CREATE TABLE runs (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     engine TEXT NOT NULL,
     title TEXT NOT NULL,
     status TEXT NOT NULL,
     model TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     input_tokens INTEGER NOT NULL DEFAULT 0,
     output_tokens INTEGER NOT NULL DEFAULT 0,
     cost_usd REAL NOT NULL DEFAULT 0,
     cost_is_estimate INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX runs_by_update ON runs(updated_at DESC);
   CREATE TABLE run_events (
     run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
     seq INTEGER NOT NULL,
     at TEXT NOT NULL,
     event TEXT NOT NULL,
     PRIMARY KEY (run_id, seq)
   ) WITHOUT ROWID;`,
  // 3: model-provider accounts (metadata only; secrets live in the OS credential store) and per-provider settings.
  `CREATE TABLE accounts (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     provider TEXT NOT NULL,
     label TEXT NOT NULL,
     kind TEXT NOT NULL,
     position INTEGER NOT NULL,
     base_url TEXT,
     created_at TEXT NOT NULL,
     limited_until TEXT,
     needs_login INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE provider_settings (
     provider TEXT PRIMARY KEY,
     rotation TEXT NOT NULL
   );`,
  // 4: chats: conversations without a project. `payload` keeps the provider's full assistant message for replay.
  `CREATE TABLE chats (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     title TEXT NOT NULL,
     model TEXT NOT NULL,
     account_id TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     input_tokens INTEGER NOT NULL DEFAULT 0,
     output_tokens INTEGER NOT NULL DEFAULT 0,
     cost_usd REAL NOT NULL DEFAULT 0,
     cost_is_estimate INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX chats_by_update ON chats(updated_at DESC);
   CREATE TABLE chat_messages (
     chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
     seq INTEGER NOT NULL,
     at TEXT NOT NULL,
     role TEXT NOT NULL,
     text TEXT NOT NULL,
     model TEXT,
     payload TEXT,
     PRIMARY KEY (chat_id, seq)
   ) WITHOUT ROWID;`,
  // 5: runs belong to a folder, not to a project. A project is a saved folder; a run's project is derived
  // from its folder, so removing a project no longer deletes its runs. Rebuilt because SQLite cannot drop
  // a NOT NULL foreign key column; foreign keys are off while migrations run (see openDatabase).
  `CREATE TABLE runs_v5 (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     cwd TEXT NOT NULL,
     engine TEXT NOT NULL,
     title TEXT NOT NULL,
     status TEXT NOT NULL,
     model TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     input_tokens INTEGER NOT NULL DEFAULT 0,
     output_tokens INTEGER NOT NULL DEFAULT 0,
     cost_usd REAL NOT NULL DEFAULT 0,
     cost_is_estimate INTEGER NOT NULL DEFAULT 0
   );
   INSERT INTO runs_v5 (id, workspace_id, cwd, engine, title, status, model, created_at, updated_at,
       input_tokens, output_tokens, cost_usd, cost_is_estimate)
     SELECT r.id, p.workspace_id, p.path, r.engine, r.title, r.status, r.model, r.created_at, r.updated_at,
       r.input_tokens, r.output_tokens, r.cost_usd, r.cost_is_estimate
     FROM runs r JOIN projects p ON p.id = r.project_id;
   DROP TABLE runs;
   ALTER TABLE runs_v5 RENAME TO runs;
   CREATE INDEX runs_by_update ON runs(updated_at DESC);
   CREATE INDEX runs_by_cwd ON runs(cwd, created_at DESC);`,
  // 6: per-workspace UI state the service keeps for every window, e.g. the tab and pane layout (JSON).
  `CREATE TABLE ui_state (
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     key TEXT NOT NULL,
     value TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (workspace_id, key)
   ) WITHOUT ROWID;`,
  // 7: the ledger. One row per model call, from cockpit's own calls or read from other engines' logs; `id`
  // makes re-reading a log harmless. `day` is the local day at write time. No foreign keys: usage outlives
  // the accounts, runs and chats it came from. `ledger_sources` remembers how far each log was read.
  `CREATE TABLE usage (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     at TEXT NOT NULL,
     day TEXT NOT NULL,
     source TEXT NOT NULL,
     provider TEXT,
     model TEXT NOT NULL,
     account_id TEXT,
     cwd TEXT,
     input_tokens INTEGER NOT NULL,
     output_tokens INTEGER NOT NULL,
     cache_read_tokens INTEGER NOT NULL,
     cache_write_tokens INTEGER NOT NULL,
     cost_usd REAL,
     cost_is_estimate INTEGER NOT NULL
   ) WITHOUT ROWID;
   CREATE INDEX usage_by_day ON usage(day);
   CREATE TABLE ledger_sources (
     path TEXT PRIMARY KEY,
     cursor TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE budgets (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     budget TEXT NOT NULL,
     created_at TEXT NOT NULL
   ) WITHOUT ROWID;`,
  // 8: chats work in a folder like runs (NULL for chats from before: the home folder) and store the agent's
  // events (tool calls, approvals, plan, checkpoints) as `event` rows, with the run event JSON in `event`.
  `ALTER TABLE chats ADD COLUMN cwd TEXT;
   ALTER TABLE chat_messages ADD COLUMN event TEXT;`,
  // 9: messaging gateways (settings as JSON: the paired chat, how far updates were read, what to notify; the
  // bot token stays in the OS credential store) and schedules with the history of their fires.
  `CREATE TABLE gateways (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     config TEXT NOT NULL,
     updated_at TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE schedules (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     schedule TEXT NOT NULL,
     created_at TEXT NOT NULL,
     last_fire_at TEXT,
     next_fire_at TEXT
   ) WITHOUT ROWID;
   CREATE TABLE schedule_fires (
     id TEXT PRIMARY KEY,
     schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
     at TEXT NOT NULL,
     fire TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE INDEX schedule_fires_by_schedule ON schedule_fires(schedule_id, at DESC);`,
  // 10: tasks (the task as JSON, the schedule that created it) linked to the runs started for them, and the
  // inbox. `waiting_on` marks an approval or question item (`run:<id>:<approvalId>`) until it is answered.
  `CREATE TABLE tasks (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     task TEXT NOT NULL,
     schedule_id TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE task_runs (
     task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
     run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
     started_at TEXT NOT NULL,
     PRIMARY KEY (task_id, run_id)
   ) WITHOUT ROWID;
   CREATE INDEX task_runs_by_run ON task_runs(run_id);
   CREATE TABLE inbox_items (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     at TEXT NOT NULL,
     item TEXT NOT NULL,
     waiting_on TEXT,
     read_at TEXT,
     archived_at TEXT
   ) WITHOUT ROWID;
   CREATE INDEX inbox_items_by_at ON inbox_items(archived_at, at DESC);
   CREATE INDEX inbox_items_waiting ON inbox_items(waiting_on) WHERE waiting_on IS NOT NULL;`,
  // 11: devices paired for remote access. Only a SHA-256 of each device's token is kept; revoking deletes
  // the row. `last_seen_at` is written at most once a minute per device.
  `CREATE TABLE devices (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE,
     paired_at TEXT NOT NULL,
     last_seen_at TEXT
   ) WITHOUT ROWID;`,
];

/** The workspace every v1 record belongs to. */
export const PERSONAL_WORKSPACE = "personal";

/** How many fires of each schedule are kept. */
export const SCHEDULE_FIRES_KEPT = 20;

/** How many archived inbox items are kept; older ones are deleted. */
export const ARCHIVED_INBOX_KEPT = 500;

/** A device paired for remote access; `tokenHash` is the hex SHA-256 of its token. */
export interface DeviceRow {
  id: string;
  name: string;
  tokenHash: string;
  pairedAt: string;
  lastSeenAt?: string;
}

export interface TaskRow {
  task: Task;
  /** The schedule (autopilot) that created it. */
  scheduleId?: string;
  createdAt: string;
  updatedAt: string;
}

/** A run linked to a task, with the run's current status and cost. */
export interface TaskRunRow extends TaskRun {
  taskId: string;
}

export interface ScheduleRow {
  schedule: Schedule;
  createdAt: string;
  lastFireAt?: string;
  /** Undefined while the schedule is off. */
  nextFireAt?: string;
}

export interface RunRow {
  id: string;
  /** Canonical path of the folder the engine works in. */
  cwd: string;
  engine: EngineId;
  title: string;
  status: RunStatus;
  model?: string;
  createdAt: string;
  updatedAt: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costIsEstimate: boolean;
}

export interface ChatRow {
  id: string;
  title: string;
  model: string;
  accountId?: string;
  /** Canonical folder the chat's agent works in; undefined for chats from before folders (home). */
  cwd?: string;
  createdAt: string;
  updatedAt: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costIsEstimate: boolean;
}

/**
 * A stored chat row: what clients see plus what only the service needs to replay the conversation to the
 * model. `payload` holds the model's own message; `context` rows (tool results, compactions) hold only a
 * payload. Clients never get either.
 */
export interface ChatMessageRow extends Omit<ChatMessage, "role"> {
  role: ChatMessage["role"] | "context";
  payload?: unknown;
}

interface RunRecord {
  id: string;
  cwd: string;
  engine: EngineId;
  title: string;
  status: RunStatus;
  model: string | null;
  created_at: string;
  updated_at: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  cost_is_estimate: number;
}

const toRunRow = (r: RunRecord): RunRow => ({
  id: r.id,
  cwd: r.cwd,
  engine: r.engine,
  title: r.title,
  status: r.status,
  model: r.model ?? undefined,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  inputTokens: r.input_tokens,
  outputTokens: r.output_tokens,
  costUsd: r.cost_usd,
  costIsEstimate: r.cost_is_estimate === 1,
});

export interface ServiceDatabase {
  readonly schemaVersion: number;
  countWorkspaces(): number;
  listProjects(): Project[];
  addProject(project: Project): void;
  removeProject(id: string): void;
  insertRun(run: RunRow): void;
  updateRun(run: RunRow): void;
  /** Newest first. */
  listRuns(limit: number): RunRow[];
  getRun(id: string): RunRow | undefined;
  /** Distinct run folders, newest run first. */
  recentFolders(limit: number): string[];
  appendEvent(runId: string, stored: StoredRunEvent): void;
  listEvents(runId: string): StoredRunEvent[];
  /**
   * Marks runs that were live when the service last stopped as `interrupted`: their engine
   * processes died with it. Returns the ids it changed.
   */
  interruptLiveRuns(at: string): string[];
  insertChat(chat: ChatRow): void;
  /** Writes title, model, account, folder, update time and totals. */
  updateChat(chat: ChatRow): void;
  getChat(id: string): ChatRow | undefined;
  /** Newest message first. */
  listChats(limit: number): ChatRow[];
  /** Deletes the chat and its messages. */
  deleteChat(id: string): void;
  appendChatMessage(chatId: string, message: ChatMessageRow): void;
  /** Replaces a stored message's payload, e.g. the user's message as the model got it. */
  setChatMessagePayload(chatId: string, seq: number, payload: unknown): void;
  listChatMessages(chatId: string): ChatMessageRow[];
  /** The saved tab and pane layout; undefined until one is saved or when the stored one no longer parses. */
  getLayout(): Layout | undefined;
  setLayout(layout: Layout): void;
  /** Writes usage records; a record with a known id replaces the old one. */
  recordUsage(records: readonly UsageRecord[]): void;
  /** Usage grouped by source, provider, model, account and folder between two local days (inclusive). */
  ledgerRows(from: string, to: string): LedgerRow[];
  /** Totals per local day that has usage, between two days (inclusive). */
  ledgerDays(from: string, to: string): LedgerDay[];
  /** One day's billed spend by scope, for budgets, and its estimated spend. */
  daySpend(day: string): SpendByScope & { estimated: number };
  logCursor(path: string): LogCursor | undefined;
  setLogCursor(path: string, cursor: LogCursor): void;
  /** Oldest first. */
  listBudgets(): Budget[];
  setBudget(budget: Budget): void;
  removeBudget(id: string): void;
  /** A gateway's stored settings (JSON), undefined until it was first configured. */
  getGatewayConfig(id: string): unknown;
  setGatewayConfig(id: string, config: unknown): void;
  /** Ordered by name. */
  listSchedules(): ScheduleRow[];
  getSchedule(id: string): ScheduleRow | undefined;
  /** Inserts or replaces a schedule and its fire times. */
  saveSchedule(row: ScheduleRow): void;
  /** Deletes the schedule and its fires. */
  removeSchedule(id: string): void;
  /** Adds or updates one fire; keeps the newest `SCHEDULE_FIRES_KEPT` per schedule. */
  saveScheduleFire(scheduleId: string, fire: ScheduleFire): void;
  /** Newest first. */
  listScheduleFires(scheduleId: string, limit: number): ScheduleFire[];
  /** Newest change first. */
  listTasks(): TaskRow[];
  getTask(id: string): TaskRow | undefined;
  /** Inserts or replaces a task. */
  saveTask(row: TaskRow): void;
  /** Deletes the task and its links to runs; the runs stay. */
  removeTask(id: string): void;
  linkTaskRun(taskId: string, runId: string, startedAt: string): void;
  /** Every task's runs with their current status and cost, newest first. */
  listTaskRuns(): TaskRunRow[];
  /** The task a run was started for, if any. */
  taskForRun(runId: string): string | undefined;
  /**
   * Stores a new inbox item and keeps the newest `ARCHIVED_INBOX_KEPT` archived ones. `waitingOn` marks an
   * approval or question (`run:<id>:<approvalId>`) until `resolveInbox` archives it.
   */
  addInboxItem(item: InboxItem, waitingOn?: string): void;
  /** Up to `open` items still in the inbox, newest first, then up to `archived` most recently archived ones. */
  listInbox(open: number, archived: number): InboxItem[];
  /** Unread items still in the inbox. */
  countUnreadInbox(): number;
  /** Marks items read at `at`, or unread without it. */
  setInboxRead(ids: readonly string[], at: string | undefined): void;
  /** Archives items at `at` (marking them read), or brings them back without it. */
  setInboxArchived(ids: readonly string[], at: string | undefined): void;
  /**
   * Archives waiting items that were answered: the one marked `exact`, the ones whose mark starts with
   * `prefix` (`run:<id>:`), or every one when no match is given.
   */
  resolveInbox(at: string, match?: { exact: string } | { prefix: string }): void;
  /** Oldest first. */
  listDevices(): DeviceRow[];
  addDevice(device: DeviceRow): void;
  /** Deletes the device; false when there was none with that id. */
  removeDevice(id: string): boolean;
  setDeviceSeen(id: string, at: string): void;
  /** Account metadata for packages/llm; never holds secrets. */
  readonly accounts: AccountMetaStore;
  close(): void;
}

/** Opens (or creates) the database at `path` and brings its schema up to date. `":memory:"` is for tests. */
export function openDatabase(path: string): ServiceDatabase {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");

  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  if (current > MIGRATIONS.length) {
    db.close();
    throw new Error(
      `Database schema v${current} is newer than this service (v${MIGRATIONS.length}). Update cockpit.`,
    );
  }
  // Foreign keys stay off while migrations run (SQLite cannot switch them inside a transaction), so a
  // migration that rebuilds a table does not cascade-delete its children. Each migration must leave
  // the references intact; `foreign_key_check` proves it before the version is written.
  db.run("PRAGMA foreign_keys = OFF");
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.transaction(() => {
      db.run(MIGRATIONS[version] as string);
      const broken = db.query("PRAGMA foreign_key_check").all();
      if (broken.length > 0) throw new Error(`Migration ${version + 1} broke ${broken.length} reference(s).`);
      db.run(`PRAGMA user_version = ${version + 1}`);
    })();
  }
  db.run("PRAGMA foreign_keys = ON");

  const countWorkspaces = db.query<{ count: number }, []>("SELECT count(*) AS count FROM workspaces");
  const listProjects = db.query<{ id: string; name: string; path: string; added_at: string }, []>(
    "SELECT id, name, path, added_at FROM projects ORDER BY name COLLATE NOCASE",
  );
  const insertProject = db.query(
    "INSERT INTO projects (id, workspace_id, name, path, added_at) VALUES ($id, $workspace, $name, $path, $addedAt)",
  );
  const deleteProject = db.query("DELETE FROM projects WHERE id = $id");
  const insertRun = db.query(
    `INSERT INTO runs (id, workspace_id, cwd, engine, title, status, model, created_at, updated_at, input_tokens, output_tokens, cost_usd, cost_is_estimate)
     VALUES ($id, $workspace, $cwd, $engine, $title, $status, $model, $createdAt, $updatedAt, $inputTokens, $outputTokens, $costUsd, $costIsEstimate)`,
  );
  const updateRun = db.query(
    `UPDATE runs SET status = $status, model = $model, updated_at = $updatedAt, input_tokens = $inputTokens,
       output_tokens = $outputTokens, cost_usd = $costUsd, cost_is_estimate = $costIsEstimate WHERE id = $id`,
  );
  const listRuns = db.query<RunRecord, [number]>("SELECT * FROM runs ORDER BY created_at DESC LIMIT ?");
  const getRun = db.query<RunRecord, [string]>("SELECT * FROM runs WHERE id = ?");
  const recentFolders = db.query<{ cwd: string }, [number]>(
    "SELECT cwd FROM runs GROUP BY cwd ORDER BY max(created_at) DESC LIMIT ?",
  );
  const appendEvent = db.query(
    "INSERT INTO run_events (run_id, seq, at, event) VALUES ($runId, $seq, $at, $event)",
  );
  const listEvents = db.query<{ seq: number; at: string; event: string }, [string]>(
    "SELECT seq, at, event FROM run_events WHERE run_id = ? ORDER BY seq",
  );
  const maxSeq = db.query<{ seq: number | null }, [string]>(
    "SELECT max(seq) AS seq FROM run_events WHERE run_id = ?",
  );
  const liveRuns = db.query<{ id: string }, []>(
    `SELECT id FROM runs WHERE status NOT IN (${FINAL_STATUSES.map((s) => `'${s}'`).join(", ")})`,
  );
  const setStatus = db.query("UPDATE runs SET status = $status, updated_at = $at WHERE id = $id");

  interface ChatRecord {
    id: string;
    title: string;
    model: string;
    account_id: string | null;
    cwd: string | null;
    created_at: string;
    updated_at: string;
    input_tokens: number;
    output_tokens: number;
    cost_usd: number;
    cost_is_estimate: number;
  }
  const toChatRow = (c: ChatRecord): ChatRow => ({
    id: c.id,
    title: c.title,
    model: c.model,
    accountId: c.account_id ?? undefined,
    cwd: c.cwd ?? undefined,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    inputTokens: c.input_tokens,
    outputTokens: c.output_tokens,
    costUsd: c.cost_usd,
    costIsEstimate: c.cost_is_estimate === 1,
  });
  const chatParams = (chat: ChatRow) => ({
    ...chat,
    accountId: chat.accountId ?? null,
    cwd: chat.cwd ?? null,
    costIsEstimate: chat.costIsEstimate ? 1 : 0,
  });
  const insertChat = db.query(
    `INSERT INTO chats (id, workspace_id, title, model, account_id, cwd, created_at, updated_at, input_tokens, output_tokens, cost_usd, cost_is_estimate)
     VALUES ($id, $workspace, $title, $model, $accountId, $cwd, $createdAt, $updatedAt, $inputTokens, $outputTokens, $costUsd, $costIsEstimate)`,
  );
  const updateChat = db.query(
    `UPDATE chats SET title = $title, model = $model, account_id = $accountId, cwd = $cwd, updated_at = $updatedAt,
       input_tokens = $inputTokens, output_tokens = $outputTokens, cost_usd = $costUsd, cost_is_estimate = $costIsEstimate
     WHERE id = $id`,
  );
  const getChat = db.query<ChatRecord, [string]>("SELECT * FROM chats WHERE id = ?");
  const listChats = db.query<ChatRecord, [number]>("SELECT * FROM chats ORDER BY updated_at DESC LIMIT ?");
  const deleteChat = db.query("DELETE FROM chats WHERE id = $id");
  const appendChatMessage = db.query(
    `INSERT INTO chat_messages (chat_id, seq, at, role, text, model, payload, event)
     VALUES ($chatId, $seq, $at, $role, $text, $model, $payload, $event)`,
  );
  const setChatMessagePayload = db.query(
    "UPDATE chat_messages SET payload = $payload WHERE chat_id = $chatId AND seq = $seq",
  );
  const getUi = db.query<{ value: string }, [string, string]>(
    "SELECT value FROM ui_state WHERE workspace_id = ? AND key = ?",
  );
  const setUi = db.query(
    `INSERT INTO ui_state (workspace_id, key, value, updated_at) VALUES ($workspace, $key, $value, $at)
     ON CONFLICT(workspace_id, key) DO UPDATE SET value = $value, updated_at = $at`,
  );
  const listChatMessages = db.query<
    {
      seq: number;
      at: string;
      role: string;
      text: string;
      model: string | null;
      payload: string | null;
      event: string | null;
    },
    [string]
  >("SELECT seq, at, role, text, model, payload, event FROM chat_messages WHERE chat_id = ? ORDER BY seq");

  interface AccountRecord {
    id: string;
    provider: string;
    label: string;
    kind: Account["kind"];
    position: number;
    base_url: string | null;
    created_at: string;
    limited_until: string | null;
    needs_login: number;
  }
  const listAccounts = db.query<AccountRecord, []>("SELECT * FROM accounts ORDER BY provider, position");
  const upsertAccount = db.query(
    `INSERT INTO accounts (id, workspace_id, provider, label, kind, position, base_url, created_at, limited_until, needs_login)
     VALUES ($id, $workspace, $provider, $label, $kind, $position, $baseUrl, $createdAt, $limitedUntil, $needsLogin)
     ON CONFLICT(id) DO UPDATE SET label = $label, position = $position, base_url = $baseUrl,
       limited_until = $limitedUntil, needs_login = $needsLogin`,
  );
  const deleteAccount = db.query("DELETE FROM accounts WHERE id = $id");
  const getRotation = db.query<{ rotation: RotationMode }, [string]>(
    "SELECT rotation FROM provider_settings WHERE provider = ?",
  );
  const setRotation = db.query(
    `INSERT INTO provider_settings (provider, rotation) VALUES ($provider, $rotation)
     ON CONFLICT(provider) DO UPDATE SET rotation = $rotation`,
  );
  const accounts: AccountMetaStore = {
    list: () =>
      listAccounts.all().map((a) => ({
        id: a.id,
        provider: a.provider,
        label: a.label,
        kind: a.kind,
        order: a.position,
        baseUrl: a.base_url ?? undefined,
        createdAt: a.created_at,
        limitedUntil: a.limited_until ?? undefined,
        needsLogin: a.needs_login === 1 || undefined,
      })),
    upsert: (a) =>
      upsertAccount.run({
        id: a.id,
        workspace: PERSONAL_WORKSPACE,
        provider: a.provider,
        label: a.label,
        kind: a.kind,
        position: a.order,
        baseUrl: a.baseUrl ?? null,
        createdAt: a.createdAt,
        limitedUntil: a.limitedUntil ?? null,
        needsLogin: a.needsLogin ? 1 : 0,
      }),
    remove: (id) => deleteAccount.run({ id }),
    rotation: (provider) => getRotation.get(provider)?.rotation ?? "failover",
    setRotation: (provider, rotation) => setRotation.run({ provider, rotation }),
  };

  const recordUsage = db.query(
    `INSERT OR REPLACE INTO usage (id, workspace_id, at, day, source, provider, model, account_id, cwd, input_tokens,
       output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, cost_is_estimate)
     VALUES ($id, $workspace, $at, $day, $source, $provider, $model, $accountId, $cwd, $inputTokens, $outputTokens,
       $cacheReadTokens, $cacheWriteTokens, $costUsd, $costIsEstimate)`,
  );
  interface LedgerRowRecord {
    source: LedgerSource;
    provider: string | null;
    model: string;
    account_id: string | null;
    cwd: string | null;
    calls: number;
    input: number;
    output: number;
    cache_read: number;
    cache_write: number;
    billed: number;
    estimated: number;
    unpriced: number;
  }
  const sums = `sum(CASE WHEN cost_is_estimate = 0 THEN coalesce(cost_usd, 0) ELSE 0 END) AS billed,
     sum(CASE WHEN cost_is_estimate = 1 THEN coalesce(cost_usd, 0) ELSE 0 END) AS estimated`;
  const ledgerRows = db.query<LedgerRowRecord, [string, string]>(
    `SELECT source, provider, model, account_id, cwd, count(*) AS calls, sum(input_tokens) AS input,
       sum(output_tokens) AS output, sum(cache_read_tokens) AS cache_read, sum(cache_write_tokens) AS cache_write,
       ${sums}, sum(cost_usd IS NULL) AS unpriced
     FROM usage WHERE day BETWEEN ? AND ?
     GROUP BY source, provider, model, account_id, cwd
     ORDER BY billed + estimated DESC, calls DESC`,
  );
  const ledgerDays = db.query<
    { day: string; billed: number; estimated: number; tokens: number },
    [string, string]
  >(
    `SELECT day, ${sums},
       sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS tokens
     FROM usage WHERE day BETWEEN ? AND ? GROUP BY day ORDER BY day`,
  );
  const daySpend = db.query<
    { provider: string | null; account_id: string | null; billed: number; estimated: number },
    [string]
  >(`SELECT provider, account_id, ${sums} FROM usage WHERE day = ? GROUP BY provider, account_id`);
  const getCursor = db.query<{ cursor: string }, [string]>(
    "SELECT cursor FROM ledger_sources WHERE path = ?",
  );
  const setCursor = db.query(
    "INSERT INTO ledger_sources (path, cursor) VALUES ($path, $cursor) ON CONFLICT(path) DO UPDATE SET cursor = $cursor",
  );
  const listBudgets = db.query<{ budget: string }, []>("SELECT budget FROM budgets ORDER BY created_at, id");
  const setBudget = db.query(
    `INSERT INTO budgets (id, workspace_id, budget, created_at) VALUES ($id, $workspace, $budget, $at)
     ON CONFLICT(id) DO UPDATE SET budget = $budget`,
  );
  const deleteBudget = db.query("DELETE FROM budgets WHERE id = $id");
  const getGateway = db.query<{ config: string }, [string]>("SELECT config FROM gateways WHERE id = ?");
  const setGateway = db.query(
    `INSERT INTO gateways (id, workspace_id, config, updated_at) VALUES ($id, $workspace, $config, $at)
     ON CONFLICT(id) DO UPDATE SET config = $config, updated_at = $at`,
  );
  const listDevices = db.query<
    { id: string; name: string; token_hash: string; paired_at: string; last_seen_at: string | null },
    []
  >("SELECT id, name, token_hash, paired_at, last_seen_at FROM devices ORDER BY paired_at");
  const addDevice = db.query(
    `INSERT INTO devices (id, workspace_id, name, token_hash, paired_at)
     VALUES ($id, $workspace, $name, $tokenHash, $pairedAt)`,
  );
  const removeDevice = db.query("DELETE FROM devices WHERE id = ?");
  const setDeviceSeen = db.query("UPDATE devices SET last_seen_at = $at WHERE id = $id");
  interface ScheduleRecord {
    schedule: string;
    created_at: string;
    last_fire_at: string | null;
    next_fire_at: string | null;
  }
  const toScheduleRow = (r: ScheduleRecord): ScheduleRow | undefined => {
    const parsed = Schedule.safeParse(JSON.parse(r.schedule));
    if (!parsed.success) return undefined;
    return {
      schedule: parsed.data,
      createdAt: r.created_at,
      ...(r.last_fire_at === null ? {} : { lastFireAt: r.last_fire_at }),
      ...(r.next_fire_at === null ? {} : { nextFireAt: r.next_fire_at }),
    };
  };
  const listSchedules = db.query<ScheduleRecord, []>("SELECT * FROM schedules");
  const getSchedule = db.query<ScheduleRecord, [string]>("SELECT * FROM schedules WHERE id = ?");
  const saveSchedule = db.query(
    `INSERT INTO schedules (id, workspace_id, schedule, created_at, last_fire_at, next_fire_at)
     VALUES ($id, $workspace, $schedule, $createdAt, $lastFireAt, $nextFireAt)
     ON CONFLICT(id) DO UPDATE SET schedule = $schedule, last_fire_at = $lastFireAt, next_fire_at = $nextFireAt`,
  );
  const deleteSchedule = db.query("DELETE FROM schedules WHERE id = $id");
  const saveFire = db.query(
    `INSERT INTO schedule_fires (id, schedule_id, at, fire) VALUES ($id, $scheduleId, $at, $fire)
     ON CONFLICT(id) DO UPDATE SET fire = $fire`,
  );
  const pruneFires = db.query(
    `DELETE FROM schedule_fires WHERE schedule_id = $scheduleId AND id NOT IN
       (SELECT id FROM schedule_fires WHERE schedule_id = $scheduleId ORDER BY at DESC LIMIT $keep)`,
  );
  const listFires = db.query<{ fire: string }, [string, number]>(
    "SELECT fire FROM schedule_fires WHERE schedule_id = ? ORDER BY at DESC LIMIT ?",
  );
  const runParams = (run: RunRow) => ({
    ...run,
    model: run.model ?? null,
    costIsEstimate: run.costIsEstimate ? 1 : 0,
  });

  interface TaskRecord {
    task: string;
    schedule_id: string | null;
    created_at: string;
    updated_at: string;
  }
  const toTaskRow = (r: TaskRecord): TaskRow | undefined => {
    const parsed = Task.safeParse(JSON.parse(r.task));
    if (!parsed.success) return undefined;
    return {
      task: parsed.data,
      ...(r.schedule_id === null ? {} : { scheduleId: r.schedule_id }),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  };
  const listTasks = db.query<TaskRecord, []>("SELECT * FROM tasks ORDER BY updated_at DESC");
  const getTask = db.query<TaskRecord, [string]>("SELECT * FROM tasks WHERE id = ?");
  const saveTask = db.query(
    `INSERT INTO tasks (id, workspace_id, task, schedule_id, created_at, updated_at)
     VALUES ($id, $workspace, $task, $scheduleId, $createdAt, $updatedAt)
     ON CONFLICT(id) DO UPDATE SET task = $task, schedule_id = $scheduleId, updated_at = $updatedAt`,
  );
  const deleteTask = db.query("DELETE FROM tasks WHERE id = $id");
  const linkTaskRun = db.query(
    "INSERT OR IGNORE INTO task_runs (task_id, run_id, started_at) VALUES ($taskId, $runId, $startedAt)",
  );
  const listTaskRuns = db.query<
    {
      task_id: string;
      run_id: string;
      started_at: string;
      status: RunStatus;
      cost_usd: number;
      cost_is_estimate: number;
    },
    []
  >(
    `SELECT t.task_id, t.run_id, t.started_at, r.status, r.cost_usd, r.cost_is_estimate
     FROM task_runs t JOIN runs r ON r.id = t.run_id ORDER BY t.started_at DESC`,
  );
  const taskForRun = db.query<{ task_id: string }, [string]>(
    "SELECT task_id FROM task_runs WHERE run_id = ? LIMIT 1",
  );

  interface InboxRecord {
    item: string;
    read_at: string | null;
    archived_at: string | null;
  }
  const toInboxItem = (r: InboxRecord): InboxItem[] => {
    const parsed = InboxItem.safeParse({
      ...JSON.parse(r.item),
      ...(r.read_at === null ? {} : { readAt: r.read_at }),
      ...(r.archived_at === null ? {} : { archivedAt: r.archived_at }),
    });
    return parsed.success ? [parsed.data] : [];
  };
  const addInboxItem = db.query(
    `INSERT INTO inbox_items (id, workspace_id, at, item, waiting_on, read_at, archived_at)
     VALUES ($id, $workspace, $at, $item, $waitingOn, NULL, NULL)`,
  );
  const pruneInbox = db.query(
    `DELETE FROM inbox_items WHERE archived_at IS NOT NULL AND id NOT IN
       (SELECT id FROM inbox_items WHERE archived_at IS NOT NULL ORDER BY archived_at DESC LIMIT $keep)`,
  );
  const openInbox = db.query<InboxRecord, [number]>(
    "SELECT item, read_at, archived_at FROM inbox_items WHERE archived_at IS NULL ORDER BY at DESC LIMIT ?",
  );
  const archivedInbox = db.query<InboxRecord, [number]>(
    "SELECT item, read_at, archived_at FROM inbox_items WHERE archived_at IS NOT NULL ORDER BY archived_at DESC LIMIT ?",
  );
  const unreadInbox = db.query<{ count: number }, []>(
    "SELECT count(*) AS count FROM inbox_items WHERE archived_at IS NULL AND read_at IS NULL",
  );
  const setInboxRead = db.query("UPDATE inbox_items SET read_at = $at WHERE id = $id");
  const setInboxArchived = db.query(
    `UPDATE inbox_items SET archived_at = $at, read_at = CASE WHEN $at IS NULL THEN read_at ELSE coalesce(read_at, $at) END
     WHERE id = $id`,
  );
  const resolved = `SET waiting_on = NULL, archived_at = coalesce(archived_at, $at), read_at = coalesce(read_at, $at)`;
  const resolveExact = db.query(`UPDATE inbox_items ${resolved} WHERE waiting_on = $match`);
  const resolvePrefix = db.query(
    `UPDATE inbox_items ${resolved} WHERE substr(waiting_on, 1, length($match)) = $match`,
  );
  const resolveAll = db.query(`UPDATE inbox_items ${resolved} WHERE waiting_on IS NOT NULL`);

  return {
    schemaVersion: MIGRATIONS.length,
    countWorkspaces: () => countWorkspaces.get()?.count ?? 0,
    listProjects: () =>
      listProjects.all().map((p) => ({ id: p.id, name: p.name, path: p.path, addedAt: p.added_at })),
    addProject: (p) => insertProject.run({ ...p, workspace: PERSONAL_WORKSPACE }),
    removeProject: (id) => deleteProject.run({ id }),
    insertRun: (run) => insertRun.run({ ...runParams(run), workspace: PERSONAL_WORKSPACE }),
    updateRun: (run) => {
      const { cwd: _w, engine: _e, title: _t, createdAt: _c, ...rest } = runParams(run);
      updateRun.run(rest);
    },
    listRuns: (limit) => listRuns.all(limit).map(toRunRow),
    getRun: (id) => {
      const record = getRun.get(id);
      return record ? toRunRow(record) : undefined;
    },
    recentFolders: (limit) => recentFolders.all(limit).map((r) => r.cwd),
    appendEvent: (runId, stored) =>
      appendEvent.run({ runId, seq: stored.seq, at: stored.at, event: JSON.stringify(stored.event) }),
    listEvents: (runId) =>
      listEvents.all(runId).flatMap((row) => {
        const parsed = RunEvent.safeParse(JSON.parse(row.event));
        return parsed.success ? [{ seq: row.seq, at: row.at, event: parsed.data }] : [];
      }),
    interruptLiveRuns: (at) =>
      db.transaction(() => {
        const ids = liveRuns.all().map((r) => r.id);
        for (const id of ids) {
          setStatus.run({ id, status: "interrupted", at });
          const seq = (maxSeq.get(id)?.seq ?? 0) + 1;
          appendEvent.run({
            runId: id,
            seq,
            at,
            event: JSON.stringify({
              kind: "status",
              status: "interrupted",
              detail: "The service stopped while this run was live.",
            }),
          });
        }
        return ids;
      })(),
    insertChat: (chat) => insertChat.run({ ...chatParams(chat), workspace: PERSONAL_WORKSPACE }),
    updateChat: (chat) => {
      const { createdAt: _c, ...rest } = chatParams(chat);
      updateChat.run(rest);
    },
    getChat: (id) => {
      const record = getChat.get(id);
      return record ? toChatRow(record) : undefined;
    },
    listChats: (limit) => listChats.all(limit).map(toChatRow),
    deleteChat: (id) => deleteChat.run({ id }),
    appendChatMessage: (chatId, { payload, ...message }) =>
      appendChatMessage.run({
        chatId,
        seq: message.seq,
        at: message.at,
        role: message.role,
        text: message.text,
        model: message.model ?? null,
        payload: payload === undefined ? null : JSON.stringify(payload),
        event: message.event === undefined ? null : JSON.stringify(message.event),
      }),
    setChatMessagePayload: (chatId, seq, payload) =>
      setChatMessagePayload.run({ chatId, seq, payload: JSON.stringify(payload) }),
    listChatMessages: (chatId) =>
      listChatMessages.all(chatId).flatMap((row): ChatMessageRow[] => {
        const payload: unknown = row.payload === null ? undefined : JSON.parse(row.payload);
        if (row.role === "context") {
          return [{ seq: row.seq, at: row.at, role: "context", text: row.text, payload }];
        }
        const parsed = ChatMessage.safeParse({
          seq: row.seq,
          at: row.at,
          role: row.role,
          text: row.text,
          ...(row.model === null ? {} : { model: row.model }),
          ...(row.event === null ? {} : { event: JSON.parse(row.event) }),
        });
        if (!parsed.success) return [];
        return [payload === undefined ? parsed.data : { ...parsed.data, payload }];
      }),
    getLayout: () => {
      const row = getUi.get(PERSONAL_WORKSPACE, "layout");
      if (!row) return undefined;
      const parsed = Layout.safeParse(JSON.parse(row.value));
      return parsed.success ? parsed.data : undefined;
    },
    setLayout: (layout) =>
      setUi.run({
        workspace: PERSONAL_WORKSPACE,
        key: "layout",
        value: JSON.stringify(layout),
        at: new Date().toISOString(),
      }),
    recordUsage: (records) =>
      db.transaction(() => {
        for (const r of records) {
          recordUsage.run({
            id: r.id,
            workspace: PERSONAL_WORKSPACE,
            at: r.at,
            day: localDay(new Date(r.at)),
            source: r.source,
            provider: r.provider ?? null,
            model: r.model,
            accountId: r.accountId ?? null,
            cwd: r.cwd ?? null,
            inputTokens: r.inputTokens,
            outputTokens: r.outputTokens,
            cacheReadTokens: r.cacheReadTokens,
            cacheWriteTokens: r.cacheWriteTokens,
            costUsd: r.costUsd ?? null,
            costIsEstimate: r.costIsEstimate ? 1 : 0,
          });
        }
      })(),
    ledgerRows: (from, to) =>
      ledgerRows.all(from, to).map((r) => ({
        source: r.source,
        ...(r.provider === null ? {} : { provider: r.provider }),
        model: r.model,
        ...(r.account_id === null ? {} : { accountId: r.account_id }),
        ...(r.cwd === null ? {} : { cwd: r.cwd }),
        calls: r.calls,
        inputTokens: r.input,
        outputTokens: r.output,
        cacheReadTokens: r.cache_read,
        cacheWriteTokens: r.cache_write,
        billedUsd: r.billed,
        estimatedUsd: r.estimated,
        unpricedCalls: r.unpriced,
      })),
    ledgerDays: (from, to) =>
      ledgerDays
        .all(from, to)
        .map((d) => ({ day: d.day, billedUsd: d.billed, estimatedUsd: d.estimated, tokens: d.tokens })),
    daySpend: (day) => {
      const byProvider = new Map<string, number>();
      const byAccount = new Map<string, number>();
      let total = 0;
      let estimated = 0;
      for (const row of daySpend.all(day)) {
        total += row.billed;
        estimated += row.estimated;
        if (row.provider !== null)
          byProvider.set(row.provider, (byProvider.get(row.provider) ?? 0) + row.billed);
        if (row.account_id !== null)
          byAccount.set(row.account_id, (byAccount.get(row.account_id) ?? 0) + row.billed);
      }
      return { total, byProvider, byAccount, estimated };
    },
    logCursor: (path) => {
      const row = getCursor.get(path);
      return row ? (JSON.parse(row.cursor) as LogCursor) : undefined;
    },
    setLogCursor: (path, cursor) => setCursor.run({ path, cursor: JSON.stringify(cursor) }),
    listBudgets: () =>
      listBudgets.all().flatMap((row) => {
        const parsed = Budget.safeParse(JSON.parse(row.budget));
        return parsed.success ? [parsed.data] : [];
      }),
    setBudget: (budget) =>
      setBudget.run({
        id: budget.id,
        workspace: PERSONAL_WORKSPACE,
        budget: JSON.stringify(budget),
        at: new Date().toISOString(),
      }),
    removeBudget: (id) => deleteBudget.run({ id }),
    getGatewayConfig: (id) => {
      const row = getGateway.get(id);
      return row ? JSON.parse(row.config) : undefined;
    },
    setGatewayConfig: (id, config) =>
      setGateway.run({
        id,
        workspace: PERSONAL_WORKSPACE,
        config: JSON.stringify(config),
        at: new Date().toISOString(),
      }),
    listSchedules: () =>
      listSchedules
        .all()
        .flatMap((r) => toScheduleRow(r) ?? [])
        .sort((a, b) => a.schedule.name.localeCompare(b.schedule.name)),
    getSchedule: (id) => {
      const record = getSchedule.get(id);
      return record ? toScheduleRow(record) : undefined;
    },
    saveSchedule: (row) =>
      saveSchedule.run({
        id: row.schedule.id,
        workspace: PERSONAL_WORKSPACE,
        schedule: JSON.stringify(row.schedule),
        createdAt: row.createdAt,
        lastFireAt: row.lastFireAt ?? null,
        nextFireAt: row.nextFireAt ?? null,
      }),
    removeSchedule: (id) => deleteSchedule.run({ id }),
    saveScheduleFire: (scheduleId, fire) =>
      db.transaction(() => {
        saveFire.run({ id: fire.id, scheduleId, at: fire.at, fire: JSON.stringify(fire) });
        pruneFires.run({ scheduleId, keep: SCHEDULE_FIRES_KEPT });
      })(),
    listScheduleFires: (scheduleId, limit) =>
      listFires.all(scheduleId, limit).flatMap((row) => {
        const parsed = ScheduleFire.safeParse(JSON.parse(row.fire));
        return parsed.success ? [parsed.data] : [];
      }),
    listTasks: () => listTasks.all().flatMap((r) => toTaskRow(r) ?? []),
    getTask: (id) => {
      const record = getTask.get(id);
      return record ? toTaskRow(record) : undefined;
    },
    saveTask: (row) =>
      saveTask.run({
        id: row.task.id,
        workspace: PERSONAL_WORKSPACE,
        task: JSON.stringify(row.task),
        scheduleId: row.scheduleId ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }),
    removeTask: (id) => deleteTask.run({ id }),
    linkTaskRun: (taskId, runId, startedAt) => linkTaskRun.run({ taskId, runId, startedAt }),
    listTaskRuns: () =>
      listTaskRuns.all().map((r) => ({
        taskId: r.task_id,
        runId: r.run_id,
        startedAt: r.started_at,
        status: r.status,
        costUsd: r.cost_usd,
        costIsEstimate: r.cost_is_estimate === 1,
      })),
    taskForRun: (runId) => taskForRun.get(runId)?.task_id,
    addInboxItem: (item, waitingOn) =>
      db.transaction(() => {
        const { readAt: _r, archivedAt: _a, ...stored } = item;
        addInboxItem.run({
          id: item.id,
          workspace: PERSONAL_WORKSPACE,
          at: item.at,
          item: JSON.stringify(stored),
          waitingOn: waitingOn ?? null,
        });
        pruneInbox.run({ keep: ARCHIVED_INBOX_KEPT });
      })(),
    listInbox: (open, archived) => [
      ...openInbox.all(open).flatMap(toInboxItem),
      ...archivedInbox.all(archived).flatMap(toInboxItem),
    ],
    countUnreadInbox: () => unreadInbox.get()?.count ?? 0,
    setInboxRead: (ids, at) =>
      db.transaction(() => {
        for (const id of ids) setInboxRead.run({ id, at: at ?? null });
      })(),
    setInboxArchived: (ids, at) =>
      db.transaction(() => {
        for (const id of ids) setInboxArchived.run({ id, at: at ?? null });
      })(),
    resolveInbox: (at, match) => {
      if (match === undefined) resolveAll.run({ at });
      else if ("exact" in match) resolveExact.run({ at, match: match.exact });
      else resolvePrefix.run({ at, match: match.prefix });
    },
    listDevices: () =>
      listDevices.all().map((r) => ({
        id: r.id,
        name: r.name,
        tokenHash: r.token_hash,
        pairedAt: r.paired_at,
        ...(r.last_seen_at ? { lastSeenAt: r.last_seen_at } : {}),
      })),
    addDevice: (device) =>
      addDevice.run({
        id: device.id,
        workspace: PERSONAL_WORKSPACE,
        name: device.name,
        tokenHash: device.tokenHash,
        pairedAt: device.pairedAt,
      }),
    removeDevice: (id) => removeDevice.run(id).changes > 0,
    setDeviceSeen: (id, at) => setDeviceSeen.run({ id, at }),
    accounts,
    close: () => db.close(),
  };
}
