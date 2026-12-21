import { Database } from "bun:sqlite";
import { type LogCursor, localDay, type SpendByScope, type Tokens, type UsageRecord } from "@vidar/ledger";
import type { Account, AccountMetaStore, RotationMode } from "@vidar/llm";
import {
  Bot,
  type BotLesson,
  BoxProfile,
  BoxSnapshot,
  BUSY_STATUSES,
  Budget,
  ChatMessage,
  CustomerNotice,
  DEVICE_EVENTS_KEPT,
  DeviceEventRecord,
  DeviceInfo,
  EngineeringSettings,
  type EngineId,
  Escalation,
  FieldSettings,
  InboxItem,
  Incident,
  InfraSettings,
  Layout,
  type LedgerRow,
  type LedgerSource,
  MachineInfo,
  MailAccountView,
  Maintenance,
  type MemoryDraft,
  MemoryEntry,
  type MemoryRecall,
  MemoryRoute,
  type Note,
  type NoteHit,
  type NoteSummary,
  OWNER_USER_ID,
  PlanQuota,
  Preferences,
  type Project,
  ProtocolCard,
  RECALLERS_PER_CARD,
  ReachSettings,
  Report,
  type ReportKind,
  type Role,
  Rollout,
  RunEvent,
  type RunStatus,
  readNote,
  Schedule,
  ScheduleFire,
  Site,
  StockItem,
  type StoredRunEvent,
  Task,
  TaskJira,
  type TaskRun,
  WorkOrder,
} from "@vidar/protocol";
import { AGENT_MESSAGES_MIGRATION, type AgentMessageStore, agentMessageStore } from "./agent-talk.ts";
import {
  CLAUDE_CODE_IMPORTS_MIGRATION,
  SESSION as CLAUDE_CODE_SESSION,
  IMPORTS_MIGRATION,
  type ImportStore,
  importStore,
} from "./chat-imports.ts";
import {
  DESIGN_COMMENTS_MIGRATION,
  DESIGN_KIND_MIGRATION,
  DESIGN_SEARCH_MIGRATION,
  DESIGNS_MIGRATION,
  type DesignStore,
  designStore,
} from "./designs.ts";
import { FINDINGS_MIGRATION, type FindingStore, findingStore } from "./findings.ts";
import { NOTE_SEARCH_MIGRATION, noteSearch } from "./note-search.ts";
import { PARTS_MIGRATION, type PartStore, partStore } from "./parts.ts";
import { type MemoryPool, memoryPool, POOL_MIGRATION } from "./pool.ts";
import { PUSH_MIGRATION, type PushStore, pushStore } from "./push.ts";
import { RETRO_MIGRATION, type RetroStore, retroStore } from "./retro.ts";
import { type ProjectRooms, projectRooms, ROOM_MIGRATION } from "./rooms.ts";
import { UI_FLOWS_MIGRATION, type UiFlowStore, uiFlowStore } from "./ui-flows.ts";
import { UI_PINS_MIGRATION, type UiPinStore, uiPinStore } from "./ui-pins.ts";

/** JSON documents that may name an engine (`"engine":"…"`) or a start mode (`"mode":"…"`). */
const ENGINE_DOCUMENTS: readonly (readonly [table: string, column: string])[] = [
  ["tasks", "task"],
  ["schedules", "schedule"],
  ["schedule_fires", "fire"],
  ["ui_state", "value"],
  ["inbox_items", "item"],
  ["gateways", "config"],
  ["bots", "bot"],
];

/**
 * Schema 60: a run's or chat's cache reads, from the ledger. Before schema 47 neither stored them, so the
 * token totals of the first days counted every cache read as new input. The ledger's records of a run
 * (`vidar:<run>:…`, `cockpit:<run>:…` from before the rename) and of a chat (`chat:<chat>:…`) kept them all
 * along. A total only ever grows to the ledger's sum, and never past the input it is part of.
 */
export const CACHE_READ_REPAIR_MIGRATION = (["runs", "chats"] as const)
  .map(
    (table) => `UPDATE ${table} SET cache_read_tokens = min(${table}.input_tokens, ledger.cache_read)
  FROM (SELECT substr(rest, 1, instr(rest, ':') - 1) AS owner_id, sum(cache_read_tokens) AS cache_read
        FROM (SELECT substr(id, instr(id, ':') + 1) AS rest, cache_read_tokens FROM usage
              WHERE source = '${table === "runs" ? "vidar" : "chat"}')
        GROUP BY owner_id) AS ledger
  WHERE ledger.owner_id = ${table}.id AND ${table}.cache_read_tokens < min(${table}.input_tokens, ledger.cache_read);`,
  )
  .join("\n");

/** Schema 45: the engine id and ledger source `cockpit` become `vidar` (ADR 0030). */
export const LEGACY_ENGINE_MIGRATION = [
  `UPDATE runs SET engine = 'vidar' WHERE engine = 'cockpit';`,
  `UPDATE usage SET source = 'vidar' WHERE source = 'cockpit';`,
  ...ENGINE_DOCUMENTS.map(
    ([table, column]) =>
      `UPDATE ${table} SET ${column} = replace(replace(${column}, '"engine":"cockpit"', '"engine":"vidar"'), '"mode":"cockpit"', '"mode":"vidar"') WHERE ${column} LIKE '%"cockpit"%';`,
  ),
].join("\n");

/**
 * Vidar wears its brand (ADR 0030): every saved appearance moves once to the Bone palette with its own
 * accent. Anyone may pick another palette afterwards; only preferences saved before this change move.
 */
export const BRAND_PALETTE_MIGRATION = `UPDATE ui_state
  SET value = json_set(value, '$.palette', 'bone', '$.accent', 'auto')
  WHERE key LIKE 'preferences:%' AND json_valid(value);`;

/** A migration that needs to look before it changes something; it runs inside the migration's transaction. */
type MigrationStep = (db: Database) => void;

/** Adds the columns a table does not have yet, so the migration may run again (tests rewind the version). */
const addColumns =
  (table: string, columns: Readonly<Record<string, string>>): MigrationStep =>
  (db) => {
    const have = new Set(
      db
        .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
        .all()
        .map((column) => column.name),
    );
    for (const [name, type] of Object.entries(columns))
      if (!have.has(name)) db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  };

/**
 * Schema 61: each call's chat or run and, for a bot's chat, its bot, for the Usage page's "where it went".
 * Vidar's own records carry the session in their id (`<source>:<session>:<uuid>`); a distillation
 * (`distill:chat:<id>`) counts for what it distilled. Calls read from other engines' logs name none.
 */
export const USAGE_SESSION_MIGRATION: MigrationStep = (db) => {
  addColumns("usage", { session_id: "TEXT", bot_id: "TEXT" })(db);
  db.run(`UPDATE usage SET session_id = substr(id, instr(id, ':') + 1, length(id) - instr(id, ':') - 37)
    WHERE source IN ('vidar', 'chat', 'consult', 'memory') AND length(id) - instr(id, ':') > 37`);
  db.run("UPDATE usage SET session_id = substr(session_id, 14) WHERE session_id LIKE 'distill:chat:%'");
  db.run("UPDATE usage SET session_id = substr(session_id, 13) WHERE session_id LIKE 'distill:run:%'");
  db.run("UPDATE usage SET bot_id = bots.id FROM bots WHERE bots.chat_id = usage.session_id");
  db.run("CREATE INDEX IF NOT EXISTS usage_by_at ON usage(at)");
};

/**
 * Schema 65: a run's schedule (a run schedule keeps one conversation) and whether it runs unattended (a
 * schedule's or a task's run: nobody watches its turns start). Runs the kept fires name get their schedule,
 * so an existing schedule goes on in its newest run instead of opening another; task runs are unattended.
 */
export const RUN_SCHEDULE_MIGRATION: MigrationStep = (db) => {
  addColumns("runs", { schedule_id: "TEXT", unattended: "INTEGER NOT NULL DEFAULT 0" })(db);
  db.run(`UPDATE runs SET schedule_id = f.schedule_id, unattended = 1
    FROM schedule_fires f WHERE json_extract(f.fire, '$.runId') = runs.id`);
  db.run("UPDATE runs SET unattended = 1 WHERE id IN (SELECT run_id FROM task_runs)");
  db.run("CREATE INDEX IF NOT EXISTS runs_by_schedule ON runs(schedule_id, created_at)");
};

/** Runs one migration, SQL or a step. */
export function applyMigration(db: Database, step: string | MigrationStep): void {
  if (typeof step === "function") step(db);
  else db.run(step);
}

/** The Today page's tables (migration 54); box events get an index by time for a day's range across boxes. */
export const TODAY_MIGRATION = `CREATE TABLE IF NOT EXISTS day_summaries (
     day TEXT PRIMARY KEY,
     text TEXT NOT NULL,
     made_at TEXT NOT NULL,
     by TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE IF NOT EXISTS today_settings (id INTEGER PRIMARY KEY CHECK (id = 1), settings TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS device_events_by_at ON device_events(at);`;

/** Comments posted and transitions made through Vidar (migration 55): Jira keeps no "what I did today". */
export const JIRA_ACTIVITY_MIGRATION = `CREATE TABLE IF NOT EXISTS jira_activity (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     at TEXT NOT NULL,
     key TEXT NOT NULL,
     kind TEXT NOT NULL,
     text TEXT NOT NULL,
     by TEXT NOT NULL
   );
   CREATE INDEX IF NOT EXISTS jira_activity_by_at ON jira_activity(at);`;

/**
 * Ordered schema migrations. Index + 1 is the schema version the migration produces.
 * Append only: never edit a migration that has shipped.
 */
export const MIGRATIONS: readonly (string | MigrationStep)[] = [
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
  // 7: the ledger. One row per model call, from Vidar's own calls or read from other engines' logs; `id`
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
  // 12: team mode and workers. The computer's owner is the user `owner`; every record so far is theirs, so
  // each owned table gets an owner column defaulting to it. Devices belong to a user; inbox items are routed
  // to one; usage records whose run or chat they came from (NULL: read from another engine's logs, the
  // owner's). Accounts can be shared with members. Workers are second PCs, kept like devices: a name and
  // the SHA-256 of their token, plus what they offered when last online (`info`, JSON).
  `CREATE TABLE users (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     name TEXT NOT NULL,
     role TEXT NOT NULL,
     created_at TEXT NOT NULL
   ) WITHOUT ROWID;
   INSERT INTO users (id, workspace_id, name, role, created_at)
     VALUES ('owner', 'personal', 'Owner', 'owner', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
   ALTER TABLE devices ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
   ALTER TABLE runs ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT 'owner';
   ALTER TABLE runs ADD COLUMN machine_id TEXT;
   ALTER TABLE chats ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT 'owner';
   ALTER TABLE tasks ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT 'owner';
   ALTER TABLE inbox_items ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
   ALTER TABLE usage ADD COLUMN user_id TEXT;
   ALTER TABLE accounts ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
   CREATE INDEX runs_by_owner ON runs(owner_user_id, created_at DESC);
   CREATE INDEX chats_by_owner ON chats(owner_user_id, updated_at DESC);
   CREATE INDEX inbox_items_by_user ON inbox_items(user_id, archived_at, at DESC);
   CREATE TABLE workers (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE,
     paired_at TEXT NOT NULL,
     last_seen_at TEXT,
     info TEXT
   ) WITHOUT ROWID;`,
  // 13: whether a run's or chat's answers and finish are sent to the paired gateways. Everything from before
  // was sent, so existing rows keep doing so.
  `ALTER TABLE runs ADD COLUMN forward INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE chats ADD COLUMN forward INTEGER NOT NULL DEFAULT 1;`,
  // 14: ESP devices (ADR 0017), not the devices paired for remote access in `devices`. Keys live in the OS
  // credential store (`device:<id>`), never here; every device uses the same broker list. `info` is what the
  // board said in its last online or heartbeat event (JSON); `chat_id` the Vidar chat about it (no foreign
  // key: deleting that chat only means the next topic message starts a new one); `topics` its topic per
  // gateway (JSON, e.g. Telegram's chat and thread ids).
  `CREATE TABLE esp_devices (
     id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id),
     label TEXT NOT NULL,
     aliases TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL,
     last_seen_at TEXT,
     online INTEGER NOT NULL DEFAULT 0,
     info TEXT,
     chat_id TEXT,
     topics TEXT NOT NULL DEFAULT '{}'
   ) WITHOUT ROWID;`,
  // 15: runs never end (ADR 0018). What a released run needs to resume its engine: the model and account it
  // asked for (`model` holds the one the engine reported last), the engine's session reference (Claude
  // Code's session id, omp's session file), and for Vidar's own engine the conversation it reported,
  // one change per row.
  `ALTER TABLE runs ADD COLUMN requested_model TEXT;
   ALTER TABLE runs ADD COLUMN account_id TEXT;
   ALTER TABLE runs ADD COLUMN session TEXT;
   CREATE TABLE run_context (
     run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
     seq INTEGER NOT NULL,
     payload TEXT NOT NULL,
     PRIMARY KEY (run_id, seq)
   ) WITHOUT ROWID;`,
  // 16: Jira tasks (ADR 0019): the task that mirrors each synced Jira issue, by Jira's issue id (the key can
  // change when an issue moves to another project). `link` is what the task carries from the issue (JSON,
  // `TaskJira`). The API token lives in the OS credential store (`jira:main`), the settings in `gateways`.
  // A `quiet` task run (drafting a Jira comment) is listed with the task but never moves it.
  `CREATE TABLE jira_issues (
     task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
     issue_id TEXT NOT NULL UNIQUE,
     link TEXT NOT NULL
   ) WITHOUT ROWID;
   ALTER TABLE task_runs ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0;`,
  // 17-23 came from the agent-workspace branch, which numbered them from 16; they follow Jira's 16 here
  // because databases in use already hold it. 17: each user's private notebook.
  `CREATE TABLE notebooks (
     user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     revision INTEGER NOT NULL,
     text TEXT NOT NULL
   ) WITHOUT ROWID;`,
  // 18: the plan windows an account reported.
  `ALTER TABLE accounts ADD COLUMN plan_quota TEXT;`,
  // 19: sourced memory entries (the app's memory page and recall), with full-text search.
  `CREATE TABLE memory_items (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
     expires_at TEXT,
     revision INTEGER NOT NULL,
     updated_at TEXT NOT NULL,
     record TEXT NOT NULL
   );
   CREATE INDEX memory_owner ON memory_items(user_id, project_id);
   CREATE INDEX memory_expiration ON memory_items(expires_at) WHERE expires_at IS NOT NULL;
   CREATE VIRTUAL TABLE memory_search USING fts5(title, text);
   CREATE TRIGGER memory_added AFTER INSERT ON memory_items BEGIN
     INSERT INTO memory_search(rowid,title,text) VALUES (new.rowid,json_extract(new.record,'$.title'),json_extract(new.record,'$.text'));
   END;
   CREATE TRIGGER memory_updated AFTER UPDATE ON memory_items BEGIN
     DELETE FROM memory_search WHERE rowid=old.rowid;
     INSERT INTO memory_search(rowid,title,text) VALUES (new.rowid,json_extract(new.record,'$.title'),json_extract(new.record,'$.text'));
   END;
   CREATE TRIGGER memory_removed AFTER DELETE ON memory_items BEGIN
     DELETE FROM memory_search WHERE rowid=old.rowid;
   END;`,
  // 20: the memory route a user chose; 21: project rooms; 22: folders a worker lets others consult;
  // 23: the reviewed team memory pool.
  "ALTER TABLE users ADD COLUMN memory_route TEXT;",
  ROOM_MIGRATION,
  "ALTER TABLE workers ADD COLUMN consult_projects TEXT NOT NULL DEFAULT '[]';",
  POOL_MIGRATION,
  // 24: the notebook becomes notes, many per user. A user's old notebook, if it held anything, is their
  // first note; the `notebooks` table stays (migrations only add) but nothing reads it any more.
  `CREATE TABLE notes (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     title TEXT NOT NULL,
     text TEXT NOT NULL,
     revision INTEGER NOT NULL,
     pinned INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX notes_by_user ON notes(user_id, pinned DESC, updated_at DESC);
   INSERT INTO notes (id, user_id, title, text, revision, pinned, created_at, updated_at)
     SELECT lower(hex(randomblob(16))), user_id, 'Notebook', text, 1, 0,
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     FROM notebooks WHERE trim(text) <> '';`,
  // 25: device agents (ADR 0021): each device's agent settings, its living notebook with recent versions,
  // and the protocol cards it keeps. Rows go with their device (no foreign key: devices are removed by id).
  `CREATE TABLE device_agents (
     device_id TEXT PRIMARY KEY,
     enabled INTEGER NOT NULL DEFAULT 0,
     paused INTEGER NOT NULL DEFAULT 0,
     goal TEXT,
     goal_state TEXT,
     goal_summary TEXT,
     interval_minutes INTEGER,
     updated_at TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE device_notes (
     device_id TEXT NOT NULL,
     revision INTEGER NOT NULL,
     text TEXT NOT NULL,
     at TEXT NOT NULL,
     PRIMARY KEY (device_id, revision)
   ) WITHOUT ROWID;
   CREATE TABLE protocol_cards (
     id TEXT PRIMARY KEY,
     device_id TEXT NOT NULL,
     card TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX protocol_cards_by_device ON protocol_cards(device_id, updated_at DESC);`,
  // 26: bots (ADR 0022): each bot's settings as JSON and its chat; what the user taught it; how often each
  // of its recipes (skills, kept as files in its folder) was used and worked.
  `CREATE TABLE bots (
     id TEXT PRIMARY KEY,
     bot TEXT NOT NULL,
     chat_id TEXT,
     updated_at TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE bot_lessons (
     id TEXT PRIMARY KEY,
     bot_id TEXT NOT NULL,
     text TEXT NOT NULL,
     at TEXT NOT NULL
   );
   CREATE INDEX bot_lessons_by_bot ON bot_lessons(bot_id, at);
   CREATE TABLE bot_skills (
     bot_id TEXT NOT NULL,
     name TEXT NOT NULL,
     uses INTEGER NOT NULL DEFAULT 0,
     successes INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (bot_id, name)
   ) WITHOUT ROWID;`,
  // 27: the field (ADR 0022, phase 2): each box's events and telemetry samples (the newest
  // DEVICE_EVENTS_KEPT per box), sites, box identity cards, maintenance windows and incidents, as JSON.
  `CREATE TABLE device_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     device_id TEXT NOT NULL,
     at TEXT NOT NULL,
     record TEXT NOT NULL
   );
   CREATE INDEX device_events_by_device ON device_events(device_id, id DESC);
   CREATE TABLE sites (id TEXT PRIMARY KEY, site TEXT NOT NULL) WITHOUT ROWID;
   CREATE TABLE box_profiles (device_id TEXT PRIMARY KEY, profile TEXT NOT NULL) WITHOUT ROWID;
   CREATE TABLE maintenance (id TEXT PRIMARY KEY, entry TEXT NOT NULL, until TEXT NOT NULL) WITHOUT ROWID;
   CREATE TABLE incidents (
     id TEXT PRIMARY KEY,
     incident TEXT NOT NULL,
     status TEXT NOT NULL,
     updated_at TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE INDEX incidents_by_update ON incidents(status, updated_at DESC);`,
  // 28: the field technician (ADR 0022, phase 3): the health rules' limits, each box's backups (the newest
  // BOX_SNAPSHOTS_KEPT), and staged firmware rollouts, as JSON.
  `CREATE TABLE field_settings (id INTEGER PRIMARY KEY CHECK (id = 1), settings TEXT NOT NULL);
   CREATE TABLE box_snapshots (
     id TEXT PRIMARY KEY,
     device_id TEXT NOT NULL,
     at TEXT NOT NULL,
     snapshot TEXT NOT NULL
   );
   CREATE INDEX box_snapshots_by_device ON box_snapshots(device_id, at DESC);
   CREATE TABLE rollouts (
     id TEXT PRIMARY KEY,
     rollout TEXT NOT NULL,
     status TEXT NOT NULL,
     updated_at TEXT NOT NULL
   ) WITHOUT ROWID;`,
  // 29: the infrastructure checks' limits (ADR 0022, phase 4), as JSON.
  "CREATE TABLE infra_settings (id INTEGER PRIMARY KEY CHECK (id = 1), settings TEXT NOT NULL);",
  // 30: the engineer's repository watcher (ADR 0022, phase 5): its settings, and what it saw on GitHub last
  // (pull request states, issues opened for incidents) so a restart does not report them again.
  `CREATE TABLE engineering_settings (id INTEGER PRIMARY KEY CHECK (id = 1), settings TEXT NOT NULL);
   CREATE TABLE github_state (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;`,
  // 31: field operations (ADR 0022, phase 6): work orders, customer notices and stock, as JSON.
  `CREATE TABLE work_orders (id TEXT PRIMARY KEY, work_order TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL) WITHOUT ROWID;
   CREATE TABLE customer_notices (id TEXT PRIMARY KEY, notice TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL) WITHOUT ROWID;
   CREATE TABLE stock_items (id TEXT PRIMARY KEY, item TEXT NOT NULL) WITHOUT ROWID;`,
  // 32: reports and reach (ADR 0022, phase 7): settings, reports and escalations, as JSON.
  `CREATE TABLE reach_settings (id INTEGER PRIMARY KEY CHECK (id = 1), settings TEXT NOT NULL);
   CREATE TABLE reports (id TEXT PRIMARY KEY, kind TEXT NOT NULL, report TEXT NOT NULL, created_at TEXT NOT NULL) WITHOUT ROWID;
   CREATE INDEX reports_by_kind ON reports (kind, created_at);
   CREATE TABLE escalations (incident_id TEXT PRIMARY KEY, escalation TEXT NOT NULL) WITHOUT ROWID;`,
  // 33: designs made in the CAD pane (ADR 0023) and every saved revision of their SolidCraft JSON.
  DESIGNS_MIGRATION,
  // 34: comments pinned to points of designs (ADR 0023, phase 3).
  DESIGN_COMMENTS_MIGRATION,
  // 35: the design cards recall searches (ADR 0023, phase 4).
  DESIGN_SEARCH_MIGRATION,
  // 36: conversations imported from Claude (ADR 0025): where each came from, and their searchable text.
  IMPORTS_MIGRATION,
  // 37: notes pinned to elements of pages in the preview pane, per conversation (ADR 0026, phase 2).
  UI_PINS_MIGRATION,
  // 38: circuit boards are designs too (ADR 0027); every design made before is a CAD part.
  DESIGN_KIND_MIGRATION,
  // 39: the parts library circuit boards use (ADR 0027, phase 5).
  PARTS_MIGRATION,
  // 40: the context archive (ADR 0028): parts of a chat's or run's conversation that were shortened, word for
  // word, as JSON messages; `ctx:<id>` in the conversation names them.
  `CREATE TABLE context_archive (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, created_at TEXT NOT NULL, messages TEXT NOT NULL) WITHOUT ROWID;
   CREATE INDEX context_archive_by_session ON context_archive (session_id);`,
  // 41: self handover (ADR 0028): the chat a full chat's agent handed its work over to.
  `CREATE TABLE chat_links (from_id TEXT PRIMARY KEY, to_id TEXT NOT NULL, created_at TEXT NOT NULL) WITHOUT ROWID;
   CREATE INDEX chat_links_to ON chat_links (to_id);`,
  // 42: the memory timeline (ADR 0028, M3): each change to a user's memory cards with the card before and
  // after it (JSON, NULL when it did not exist), so any change can be undone.
  `CREATE TABLE memory_changes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL, memory_id TEXT NOT NULL, before TEXT, after TEXT, undone INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX memory_changes_by_user ON memory_changes (user_id, at);`,
  // 43: recorded flows of the preview pane, per conversation (ADR 0026, beyond the phases).
  UI_FLOWS_MIGRATION,
  // 44: chats made from Claude Code's sessions (ADR 0029) are forgotten with their chat, as claude.ai ones.
  CLAUDE_CODE_IMPORTS_MIGRATION,
  // 45: the codename `cockpit` became Vidar (ADR 0030). The service's own engine and its ledger source are
  // `vidar` now; the old id is rewritten in the columns and in the JSON documents that name an engine.
  LEGACY_ENGINE_MIGRATION,
  // 46: saved appearances move to Vidar's Bone palette once (ADR 0030).
  BRAND_PALETTE_MIGRATION,
  // 47: the part of a conversation's input read back from the prompt cache, so totals can say it apart, and
  // how long a chat keeps its prompt cache warm after each turn (ADR 0028).
  (db) => {
    addColumns("runs", { cache_read_tokens: "INTEGER NOT NULL DEFAULT 0" })(db);
    addColumns("chats", {
      cache_read_tokens: "INTEGER NOT NULL DEFAULT 0",
      keep_warm_minutes: "INTEGER NOT NULL DEFAULT 0",
    })(db);
  },
  // 48: mail accounts (ADR 0033): each mailbox's name, provider, address and servers as JSON; its token or
  // password lives in the credential store under `mail:<id>`.
  `CREATE TABLE IF NOT EXISTS mail_accounts (
     id TEXT PRIMARY KEY,
     account TEXT NOT NULL,
     position INTEGER NOT NULL
   ) WITHOUT ROWID;`,
  // 49: Web Push subscriptions of paired phones (ADR 0039), removed with their device.
  PUSH_MIGRATION,
  // 50: the tester's findings (ADR 0042): what it saw wrong, one card each; pictures stay in its folder.
  FINDINGS_MIGRATION,
  // 51: a chat's topic, a sidebar heading inside its folder (ADR 0043).
  addColumns("chats", { topic: "TEXT" }),
  // 52: a Jira task's assignment, Vidar's own and never written to Jira: the GitHub repository its pull
  // request goes to, and the bot or chat it was handed to. A table of its own rather than columns on
  // `jira_issues`, whose link the sync rewrites from Jira and drops when an issue moves to another task;
  // the folder, engine and model stay the task's. No foreign key on the agent: a deleted bot or chat shows
  // as gone on the card.
  `CREATE TABLE IF NOT EXISTS jira_assignments (
     task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
     repo TEXT,
     agent_kind TEXT,
     agent_id TEXT,
     handed_at TEXT
   ) WITHOUT ROWID;`,
  // 53: messages between agents and the owner's lines in their threads, with delivery states (ADR 0021).
  AGENT_MESSAGES_MIGRATION,
  // 54: the Today page: each day's summary, its settings, and box events by time.
  TODAY_MIGRATION,
  // 55: Jira comments posted and transitions made through Vidar, for the Today page.
  JIRA_ACTIVITY_MIGRATION,
  // 56: search over each note's title and whole text, folded like memory's words (`note-search.ts`).
  NOTE_SEARCH_MIGRATION,
  // 57: what a user's chat message carried (images, text files), by kind and name (JSON).
  addColumns("chat_messages", { attachments: "TEXT" }),
  // 58: a chat kept on top of the sidebar's list, under Pinned.
  addColumns("chats", { pinned: "INTEGER NOT NULL DEFAULT 0" }),
  // 59: each Jira write's conversation and tool call, how to take it back (JSON), and when it was.
  (db: Database) => {
    addColumns("jira_activity", {
      chat_id: "TEXT",
      run_id: "TEXT",
      call_id: "TEXT",
      undo: "TEXT",
      undone_at: "TEXT",
    })(db);
    db.run("CREATE INDEX IF NOT EXISTS jira_activity_by_key ON jira_activity(key)");
  },
  // 60: runs and chats from before migration 47 counted their cache reads as new input, so their token totals
  // were many times too large; the ledger kept each call's cache reads apart all along.
  CACHE_READ_REPAIR_MIGRATION,
  // 61: each call's chat or run and, for a bot's chat, its bot.
  USAGE_SESSION_MIGRATION,
  // 62: who recalled each memory card (a bot, or `direct` for the user's own chats and runs): one row per
  // card and recaller, counted up. Forgetting the card or removing the bot takes its rows along.
  `CREATE TABLE IF NOT EXISTS memory_recalls (
     memory_id TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,
     recaller TEXT NOT NULL,
     count INTEGER NOT NULL,
     last_at TEXT NOT NULL,
     PRIMARY KEY (memory_id, recaller)
   ) WITHOUT ROWID;
   CREATE INDEX IF NOT EXISTS memory_recalls_by_recaller ON memory_recalls(recaller);
   CREATE TRIGGER IF NOT EXISTS memory_recaller_removed AFTER DELETE ON bots BEGIN
     DELETE FROM memory_recalls WHERE recaller = old.id;
   END;`,
  // 63: the retro (ADR 0050): friction signals from the owner's conversations, and the findings they became.
  RETRO_MIGRATION,
  // 64: projects a worker's agents may start tasks in, apart from the ones they may consult.
  addColumns("workers", { task_projects: "TEXT NOT NULL DEFAULT '[]'" }),
  // 65: the schedule whose fires drive a run, and whether anyone watches its turns start.
  RUN_SCHEDULE_MIGRATION,
  // 66: a bot's or a box's chat drops the 🤖 or 📟 in front of its title; its face's antenna says it now.
  `UPDATE chats SET title = substr(title, 3)
     WHERE (title LIKE '🤖 %' OR title LIKE '📟 %')
       AND (id IN (SELECT chat_id FROM bots WHERE chat_id IS NOT NULL)
         OR id IN (SELECT chat_id FROM esp_devices WHERE chat_id IS NOT NULL))`,
  // 67: a chat forked from another at one of its messages (`chat_fork`); the link goes with either chat.
  `CREATE TABLE IF NOT EXISTS chat_forks (
     chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
     from_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
     from_seq INTEGER NOT NULL,
     created_at TEXT NOT NULL
   ) WITHOUT ROWID;
   CREATE INDEX IF NOT EXISTS chat_forks_from ON chat_forks (from_id);`,
];

/** Backups kept per box; older ones are dropped as new ones are taken. */
export const BOX_SNAPSHOTS_KEPT = 30;

/** Device notebook revisions kept per device; older ones are dropped as new ones are written. */
export const DEVICE_NOTE_VERSIONS = 50;

/** The workspace every v1 record belongs to. */
export const PERSONAL_WORKSPACE = "personal";

/** How many fires of each schedule are kept. */
export const SCHEDULE_FIRES_KEPT = 20;

/** How many archived inbox items are kept; older ones are deleted. */
export const ARCHIVED_INBOX_KEPT = 500;

/** A user of the workspace: the owner, or someone invited with a role. */
export interface UserRow {
  id: string;
  name: string;
  role: Role;
  createdAt: string;
}

/** A device paired for remote access; `tokenHash` is the hex SHA-256 of its token. */
export interface DeviceRow {
  id: string;
  /** The user it acts for. */
  userId: string;
  name: string;
  tokenHash: string;
  pairedAt: string;
  lastSeenAt?: string;
}

/** A second PC joined as a worker; `tokenHash` is the hex SHA-256 of its token. */
export interface WorkerRow {
  id: string;
  name: string;
  tokenHash: string;
  pairedAt: string;
  lastSeenAt?: string;
  /** What it offered when it was last online. */
  info?: MachineInfo;
  /** Ids of this computer's projects the worker's agents may consult, read only. */
  consultProjects: string[];
  /** Ids of this computer's projects the worker's agents may start tasks in (they change files). */
  taskProjects: string[];
}

/** A device's topic in Telegram: the paired chat it was opened in, and its thread. */
export interface TelegramTopic {
  chatId: number;
  threadId: number;
}

/** A device agent's settings (ADR 0021); its conversation is the device's chat. */
export interface DeviceAgentRow {
  deviceId: string;
  enabled: boolean;
  paused: boolean;
  goal?: string;
  goalState?: "active" | "done";
  goalSummary?: string;
  intervalMinutes?: number;
  updatedAt: string;
}

/** A bot (ADR 0022) as stored: its settings and its chat. */
export interface BotRow {
  bot: Bot;
  chatId?: string;
}

/** How often one of a bot's recipes was used, and how often that worked. */
export interface BotSkillStats {
  name: string;
  uses: number;
  successes: number;
}

/** An ESP device (ADR 0017); its key is in the credential store, not here. */
export interface EspDeviceRow {
  id: string;
  label: string;
  aliases: string[];
  createdAt: string;
  lastSeenAt?: string;
  online: boolean;
  info?: DeviceInfo;
  chatId?: string;
  topics: { telegram?: TelegramTopic };
}

/**
 * A usage record with the user whose run or chat made the call (none: read from another engine's logs), the
 * chat or run itself and the bot whose chat it is.
 */
export type UserUsageRecord = UsageRecord & { userId?: string; sessionId?: string; botId?: string };

/** One day's billed spend by scope, for budgets, and its estimated spend, also per user. */
export type DaySpend = SpendByScope & { estimated: number; estimatedByUser: ReadonlyMap<string, number> };

/** One model call Vidar made itself: its own agent, a chat, memory or a consultation. */
export interface OwnCall extends Tokens {
  id: string;
  /** The run or chat it was made for. */
  sessionId: string;
  /** ISO time of the call. */
  at: string;
  provider?: string;
  model: string;
  cwd?: string;
}

export interface TaskRow {
  task: Task;
  /** The user who created it. */
  ownerUserId: string;
  /** The schedule (autopilot) that created it. */
  scheduleId?: string;
  createdAt: string;
  updatedAt: string;
}

/** A run linked to a task, with the run's current status and cost. */
export interface TaskRunRow extends TaskRun {
  taskId: string;
  /** Started beside the task's work (drafting a Jira comment): its turns leave the task's column alone. */
  quiet: boolean;
}

/** A Jira task's link to its issue (ADR 0019). */
export interface JiraLinkRow {
  taskId: string;
  /** Jira's issue id: stays when the key changes. */
  issueId: string;
  jira: TaskJira;
}

/** A Jira task's assignment: where its pull request goes and who it was handed to. */
export interface JiraAssignmentRow {
  taskId: string;
  /** `owner/name`. */
  repo?: string;
  agent?: { kind: "bot" | "chat"; id: string; handedAt: string };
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
  /** The user who started it. */
  ownerUserId: string;
  /** The worker it runs on; this computer when undefined. */
  machineId?: string;
  title: string;
  status: RunStatus;
  /** The model the engine reported last. */
  model?: string;
  /** The model the run asked for (`RunStart.model`); undefined in runs from before ADR 0018. */
  requestedModel?: string;
  /** Vidar engine: the account the run asked for; the provider's rotation when undefined. */
  accountId?: string;
  /** What the engine reported to go on in a later process (`RunSink.session`). */
  session?: string;
  createdAt: string;
  updatedAt: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costIsEstimate: boolean;
  /** Part of `inputTokens` read back from the provider's prompt cache (ADR 0028). */
  cacheReadTokens?: number;
  /** Its answers and finish are sent to the paired gateways. */
  forward: boolean;
  /** The schedule whose fires drive it (`RunSummary.scheduleId`). */
  scheduleId?: string;
  /** Nobody watches its turns start (a schedule's or a task's run): `RunStart.unattended` on every load. */
  unattended?: true;
}

export interface ChatRow {
  id: string;
  title: string;
  /** The user whose chat it is. */
  ownerUserId: string;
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
  /** Part of `inputTokens` read back from the provider's prompt cache (ADR 0028). */
  cacheReadTokens?: number;
  /** Minutes its prompt cache is kept warm after each turn; 0 or missing: off (ADR 0028). */
  keepWarmMinutes?: number;
  /** Its answers are sent to the paired gateways. */
  forward: boolean;
  /** What it is about, a sidebar heading inside its folder. */
  topic?: string;
  /** Kept on top of the sidebar's list. */
  pinned?: true;
}

/** One change to a user's memory cards (ADR 0028, M3), with the card as JSON before and after it. */
export interface StoredMemoryChange {
  id: string;
  userId: string;
  at: string;
  action: "created" | "updated" | "replaced" | "deleted";
  memoryId: string;
  before?: string;
  after?: string;
  undone?: boolean;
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
  owner_user_id: string;
  machine_id: string | null;
  title: string;
  status: RunStatus;
  model: string | null;
  requested_model: string | null;
  account_id: string | null;
  session: string | null;
  created_at: string;
  updated_at: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  cost_is_estimate: number;
  forward: number;
  cache_read_tokens: number;
  schedule_id: string | null;
  unattended: number;
}

const toRunRow = (r: RunRecord): RunRow => ({
  id: r.id,
  cwd: r.cwd,
  engine: r.engine,
  ownerUserId: r.owner_user_id,
  ...(r.machine_id === null ? {} : { machineId: r.machine_id }),
  title: r.title,
  status: r.status,
  model: r.model ?? undefined,
  ...(r.requested_model === null ? {} : { requestedModel: r.requested_model }),
  ...(r.account_id === null ? {} : { accountId: r.account_id }),
  ...(r.session === null ? {} : { session: r.session }),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  inputTokens: r.input_tokens,
  outputTokens: r.output_tokens,
  costUsd: r.cost_usd,
  costIsEstimate: r.cost_is_estimate === 1,
  cacheReadTokens: r.cache_read_tokens,
  forward: r.forward === 1,
  ...(r.schedule_id === null ? {} : { scheduleId: r.schedule_id }),
  ...(r.unattended === 1 ? { unattended: true as const } : {}),
});

export interface ServiceDatabase {
  readonly schemaVersion: number;
  readonly rooms: ProjectRooms;
  /** Web Push subscriptions (ADR 0039). */
  readonly push: PushStore;
  readonly pool: MemoryPool;
  readonly designs: DesignStore;
  readonly imports: ImportStore;
  readonly uiPins: UiPinStore;
  readonly parts: PartStore;
  readonly uiFlows: UiFlowStore;
  readonly findings: FindingStore;
  /** The retro's signals and findings (ADR 0050). */
  readonly retro: RetroStore;
  /** Messages between agents, a thread per pair (ADR 0021). */
  readonly agentMessages: AgentMessageStore;
  /** The Today page's records by time range, its summaries and settings. */
  readonly day: DayStore;
  countWorkspaces(): number;
  /** The user's notes, pinned first, then the most recently changed. */
  listNotes(userId: string): NoteSummary[];
  getNote(userId: string, noteId: string): Note | undefined;
  /** The user's notes with every word of `query` in their title or text, each with a snippet around the match. */
  searchNotes(userId: string, query: string): NoteHit[];
  /** A new note at revision 1. */
  createNote(userId: string, title: string, text: string): Note;
  /** False when the note is gone or another save moved it past `revision`. */
  updateNote(userId: string, noteId: string, revision: number, title: string, text: string): boolean;
  deleteNote(userId: string, noteId: string): boolean;
  pinNote(userId: string, noteId: string, pinned: boolean): boolean;
  /** Every stored `artifact` event, oldest first, with its conversation (Artifacts page). */
  listArtifactEvents(): {
    source: "chat" | "run";
    id: string;
    title: string;
    owner: string;
    at: string;
    event: RunEvent;
  }[];
  listMemory(userId: string, query: string, projectId?: string): MemoryEntry[];
  /** Every unexpired entry of the user, newest change first: the agent's cards and the page's entries (ADR 0028). */
  allMemory(userId: string): MemoryEntry[];
  /** Every entry of the user, any project, for forgetting a user or clearing their memory. */
  clearMemory(userId: string): void;
  /** Saves at `draft.revision + 1` when the stored revision is `draft.revision`; `at` is its change time (now). */
  saveMemory(userId: string, draft: MemoryDraft, at?: string): boolean;
  forgetMemory(userId: string, id: string, revision: number): boolean;
  /** Counts one recall of each of the user's cards in `ids` by `recaller` (a bot's id or `direct`) at `at`. */
  recordMemoryRecalls(userId: string, ids: readonly string[], recaller: string, at: string): void;
  /** Who recalled the user's cards in `ids`: per card the latest `RECALLERS_PER_CARD` recallers, latest first. */
  memoryRecalls(userId: string, ids: readonly string[]): MemoryRecall[];
  memoryRoute(userId: string): MemoryRoute | null;
  setMemoryRoute(userId: string, route: MemoryRoute | null): void;
  listProjects(): Project[];
  addProject(project: Project): void;
  removeProject(id: string): void;
  insertRun(run: RunRow): void;
  /** Writes status, model, session, update time, totals and forwarding. */
  updateRun(run: RunRow): void;
  /**
   * Newest activity first (`updated_at`). With `visibleTo`, only that user's runs and the runs of tasks (the
   * board is shared); the owner passes nothing and sees every run. With `unused`, `limit` counts only the
   * runs that are not unused failures (failed without a token in or out), and the newest `unused` of those
   * are added.
   */
  listRuns(limit: number, visibleTo?: string, unused?: number): RunRow[];
  getRun(id: string): RunRow | undefined;
  /** The schedule's newest run of its own (not a task's): the conversation its fires go on in. */
  scheduleRun(scheduleId: string): RunRow | undefined;
  /** Deletes runs with their events, context and task links (`ON DELETE CASCADE`). */
  deleteRuns(ids: readonly string[]): void;
  /** Runs that failed without using a token (unused failures) and last changed before `before`. */
  unusedRunsBefore(before: string): string[];
  /** The engine sessions runs went on in (a Claude Code run's is its Claude Code session id). */
  runSessions(): Set<string>;
  /** Distinct folders of runs on this computer, newest run first; with `userId`, of that user's runs only. */
  recentFolders(limit: number, userId?: string): string[];
  appendEvent(runId: string, stored: StoredRunEvent): void;
  listEvents(runId: string): StoredRunEvent[];
  /** Stores one entry of the conversation an engine reported (`RunSink.context`), after the earlier ones. */
  appendRunContext(runId: string, entry: unknown): void;
  /** The conversation entries of a run, oldest first. */
  listRunContext(runId: string): unknown[];
  /**
   * Marks runs that were in a turn when the service last stopped without saying so (a crash) as
   * `interrupted`: their engine processes died with it. Returns the ids it changed.
   */
  interruptLiveRuns(at: string): string[];
  insertChat(chat: ChatRow): void;
  /** Writes title, model, account, folder, update time, totals and forwarding. */
  updateChat(chat: ChatRow): void;
  getChat(id: string): ChatRow | undefined;
  /**
   * Newest message first; with `userId`, only that user's chats. Claude Code sessions kept as chats are left
   * out (ADR 0047): their text is for search, recall and memory, not the conversation list.
   */
  listChats(limit: number, userId?: string): ChatRow[];
  /** Every chat of `userId`, Claude Code session copies included, newest message first. */
  listAllChats(userId: string): ChatRow[];
  /** Deletes the chat and its messages. */
  deleteChat(id: string): void;
  /** Keeps a shortened part of a conversation (ADR 0028); `messages` is JSON. */
  putArchive(id: string, sessionId: string, at: string, messages: string): void;
  /** The archived part's JSON messages. */
  getArchive(id: string): string | undefined;
  /** Records that chat `from` handed its work over to chat `to` (ADR 0028). */
  linkChats(from: string, to: string, at: string): void;
  /** Every handover link, oldest first. */
  chatLinks(): { from: string; to: string }[];
  /** Records that chat `chat` was forked from chat `from` at its message `seq`. */
  forkChat(chat: ChatRow, messages: readonly ChatMessageRow[], from: string, seq: number, at: string): void;
  /** Every fork link. */
  chatForks(): { chat: string; from: string; seq: number }[];
  /** Logs one memory change (ADR 0028, M3); `before`/`after` are the card as JSON. */
  addMemoryChange(change: StoredMemoryChange): void;
  /** The user's latest changes, newest first. */
  listMemoryChanges(userId: string, limit: number): StoredMemoryChange[];
  markMemoryChangeUndone(userId: string, id: string): void;
  clearMemoryChanges(userId: string): void;
  appendChatMessage(chatId: string, message: ChatMessageRow): void;
  /** Replaces a stored message's payload, e.g. the user's message as the model got it. */
  setChatMessagePayload(chatId: string, seq: number, payload: unknown): void;
  listChatMessages(chatId: string): ChatMessageRow[];
  /** The text of the chat's prompts and answers after `afterSeq`, oldest first: what the distiller reads. */
  chatTexts(chatId: string, afterSeq: number): { seq: number; role: "user" | "assistant"; text: string }[];
  /** The chat's last `limit` messages, oldest first. */
  listChatMessagesTail(chatId: string, limit: number): ChatMessageRow[];
  /**
   * A user's saved tab and pane layout; undefined until one is saved or when the stored one no longer
   * parses. Each user has their own; the owner's is the one from before team mode.
   */
  getLayout(userId: string): Layout | undefined;
  setLayout(userId: string, layout: Layout): void;
  /** The user's preferences, or undefined when they never saved any (or the stored ones no longer parse). */
  getPreferences(userId: string): Preferences | undefined;
  setPreferences(userId: string, preferences: Preferences): void;
  /** Another UI value the service keeps under `key` in `ui_state` (JSON); undefined when absent. */
  getUiValue(key: string): unknown;
  setUiValue(key: string, value: unknown): void;
  deleteUiValue(key: string): void;
  /** Writes usage records; a record with a known id replaces the old one. */
  recordUsage(records: readonly UserUsageRecord[]): void;
  /**
   * Usage grouped by hour, source, provider, model, account, folder, user, bot and session since the ISO time
   * `from`, oldest hour first; with `userId`, that user's calls only.
   */
  ledgerRows(from: string, userId?: string): LedgerRow[];
  /**
   * The owner's model calls Vidar made itself (not read from another engine's logs), of every session with
   * such a call at or after the ISO time `from`, by session and oldest first.
   */
  ownCallsSince(from: string): OwnCall[];
  /** One day's billed spend by scope, for budgets, and its estimated spend. Logs count as the owner's. */
  daySpend(day: string): DaySpend;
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
  /** Deletes the tasks and their links to runs in one transaction; the runs stay. */
  removeTasks(ids: readonly string[]): void;
  linkTaskRun(taskId: string, runId: string, startedAt: string, quiet?: boolean): void;
  /** Every task's runs with their current status and cost, newest first. */
  listTaskRuns(): TaskRunRow[];
  /** The task a run was started for, if any. */
  taskForRun(runId: string): string | undefined;
  /** Whether the run was started for a task without moving it (`linkTaskRun(…, quiet)`). */
  isQuietTaskRun(runId: string): boolean;
  /** Every Jira task's link to its issue. */
  listJiraLinks(): JiraLinkRow[];
  getJiraLink(taskId: string): JiraLinkRow | undefined;
  /** Inserts or replaces a task's link (by task, or by Jira's issue id). */
  saveJiraLink(row: JiraLinkRow): void;
  listJiraAssignments(): JiraAssignmentRow[];
  getJiraAssignment(taskId: string): JiraAssignmentRow | undefined;
  /** Inserts or replaces a task's assignment; one with neither a repository nor an agent is deleted. */
  saveJiraAssignment(row: JiraAssignmentRow): void;
  /**
   * Stores a new inbox item and keeps the newest `ARCHIVED_INBOX_KEPT` archived ones. `waitingOn` marks an
   * approval or question (`run:<id>:<approvalId>`) until `resolveInbox` archives it.
   */
  addInboxItem(item: InboxItem, userId: string, waitingOn?: string): void;
  /**
   * Up to `open` of the user's items still in the inbox, newest first, then up to `archived` of their most
   * recently archived ones.
   */
  listInbox(userId: string, open: number, archived: number): InboxItem[];
  /** The user's unread items still in the inbox. */
  countUnreadInbox(userId: string): number;
  /** Which of these items are routed to the user. */
  inboxItemsOf(userId: string, ids: readonly string[]): string[];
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
  /** The owner first, then by when they were invited. */
  listUsers(): UserRow[];
  addUser(user: UserRow): void;
  setUserRole(id: string, role: Role): void;
  /**
   * Removes a user: deletes their devices and inbox items, and passes their runs, chats and tasks to the
   * owner. Returns the ids of the devices it deleted.
   */
  removeUser(id: string): string[];
  /** Accounts the owner shares with members. */
  sharedAccounts(): Set<string>;
  setAccountShared(id: string, shared: boolean): boolean;
  /** Oldest first. */
  listWorkers(): WorkerRow[];
  addWorker(worker: WorkerRow): void;
  /** Deletes the worker; false when there was none with that id. */
  removeWorker(id: string): boolean;
  /** Notes when a worker was seen, and what it offers when that changed. */
  setWorkerSeen(id: string, at: string, info?: MachineInfo): void;
  setWorkerConsult(id: string, projectIds: readonly string[]): void;
  setWorkerTasks(id: string, projectIds: readonly string[]): void;
  /** By label. */
  listEspDevices(): EspDeviceRow[];
  /** Adds the device, or replaces every field of the one with its id. */
  saveEspDevice(device: EspDeviceRow): void;
  /** Deletes the device; false when there was none with that id. */
  removeEspDevice(id: string): boolean;
  /** Stores what a box said and keeps the newest `DEVICE_EVENTS_KEPT` of that box. */
  addDeviceEvent(record: DeviceEventRecord): void;
  /** A box's records, newest first; with `since`, only those at or after it. */
  listDeviceEvents(deviceId: string, limit: number, since?: string): DeviceEventRecord[];
  /** A box's records since `since`, oldest first, read as written (the board's history reads them all). */
  listDeviceActivity(deviceId: string, since: string): DeviceEventRecord[];
  listSites(): Site[];
  saveSite(site: Site): void;
  removeSite(id: string): boolean;
  listBoxProfiles(): BoxProfile[];
  saveBoxProfile(profile: BoxProfile): void;
  removeBoxProfile(deviceId: string): void;
  /** Maintenance windows that end after `now`. */
  listMaintenance(now: string): Maintenance[];
  saveMaintenance(entry: Maintenance): void;
  removeMaintenance(id: string): boolean;
  /** Open incidents and those changed since `since`, newest change first. */
  listIncidents(since: string): Incident[];
  getIncident(id: string): Incident | undefined;
  saveIncident(incident: Incident): void;
  /** The health rules' limits as saved; undefined until first changed. */
  getFieldSettings(): Partial<FieldSettings> | undefined;
  saveFieldSettings(settings: FieldSettings): void;
  /** Open and scheduled work orders, and those changed since `since`; newest change first. */
  listWorkOrders(since: string): WorkOrder[];
  getWorkOrder(id: string): WorkOrder | undefined;
  saveWorkOrder(order: WorkOrder): void;
  /** Drafts and approved notices, and those changed since `since`; newest change first. */
  listNotices(since: string): CustomerNotice[];
  getNotice(id: string): CustomerNotice | undefined;
  saveNotice(notice: CustomerNotice): void;
  listStock(): StockItem[];
  saveStock(item: StockItem): void;
  removeStock(id: string): boolean;
  /** The engineering watcher's settings as saved; undefined until first changed. */
  getEngineeringSettings(): Partial<EngineeringSettings> | undefined;
  saveEngineeringSettings(settings: EngineeringSettings): void;
  /** What the watcher remembers from GitHub, by key (`pr:<number>`, `issue:<incident id>`). */
  getGithubState(key: string): string | undefined;
  setGithubState(key: string, value: string): void;
  /** The infrastructure checks' limits as saved; undefined until first changed. */
  getReachSettings(): Partial<ReachSettings> | undefined;
  saveReachSettings(settings: ReachSettings): void;
  /** The newest reports, newest first. */
  listReports(limit: number): Report[];
  getReport(id: string): Report | undefined;
  latestReport(kind: ReportKind): Report | undefined;
  saveReport(report: Report): void;
  listEscalations(): Escalation[];
  saveEscalation(escalation: Escalation): void;
  removeEscalation(incidentId: string): void;
  getInfraSettings(): Partial<InfraSettings> | undefined;
  saveInfraSettings(settings: InfraSettings): void;
  /** Keeps the backup and drops the box's oldest beyond `BOX_SNAPSHOTS_KEPT`. */
  addBoxSnapshot(snapshot: BoxSnapshot): void;
  /** A box's backups, newest first. */
  listBoxSnapshots(deviceId: string, limit: number): BoxSnapshot[];
  /** Rollouts running or paused, and those changed since `since`; newest change first. */
  listRollouts(since: string): Rollout[];
  saveRollout(rollout: Rollout): void;
  /** Every bot (ADR 0022), oldest first. */
  listBots(): BotRow[];
  /** Adds the bot, or replaces the one with its id. */
  saveBot(row: BotRow): void;
  /** Deletes the bot with its lessons and recipe counts; false when there was none. */
  removeBot(id: string): boolean;
  /** What the user taught the bot, oldest first. */
  listBotLessons(botId: string): BotLesson[];
  addBotLesson(botId: string, lesson: BotLesson): void;
  /** False when the bot had no such lesson. */
  removeBotLesson(botId: string, lessonId: string): boolean;
  listBotSkillStats(botId: string): BotSkillStats[];
  /** Mail accounts (ADR 0033) in the owner's order. */
  listMailAccounts(): MailAccountView[];
  /** Adds the account at the end, or replaces the one with its id where it is. */
  saveMailAccount(account: MailAccountView): void;
  removeMailAccount(id: string): boolean;
  /** Counts one use of a recipe, and one success when it worked. */
  countBotSkill(botId: string, name: string, worked: boolean): void;
  /** Every device agent's settings (ADR 0021). */
  listDeviceAgents(): DeviceAgentRow[];
  saveDeviceAgent(agent: DeviceAgentRow): void;
  /** The newest notebook revision of a device, or a given one. */
  getDeviceNotes(
    deviceId: string,
    revision?: number,
  ): { revision: number; text: string; at: string } | undefined;
  /** Revisions kept for a device, newest first. */
  listDeviceNoteVersions(deviceId: string): { revision: number; at: string }[];
  /** Stores the next revision and drops the oldest beyond `DEVICE_NOTE_VERSIONS`; returns its number. */
  addDeviceNotes(deviceId: string, text: string, at: string): number;
  listProtocolCards(deviceId: string): ProtocolCard[];
  saveProtocolCard(card: ProtocolCard): void;
  /** Forgets a removed device's agent, notebook and cards. */
  removeDeviceAgentData(deviceId: string): void;
  /** Account metadata for packages/llm; never holds secrets. */
  readonly accounts: AccountMetaStore;
  /** Writes a copy of the whole database to `path` (`VACUUM INTO`); throws when it cannot. */
  backup(path: string): void;
  close(): void;
}

/** The `ui_state` key of a user's layout: the owner keeps the one from before team mode. */
const layoutKey = (userId: string) => (userId === OWNER_USER_ID ? "layout" : `layout:${userId}`);
const preferencesKey = (userId: string) => `preferences:${userId}`;

/** Opens (or creates) the database at `path` and brings its schema up to date. `":memory:"` is for tests. */
export function openDatabase(path: string): ServiceDatabase {
  const db = new Database(path, { create: true, strict: true });
  // Another process on the file (a backup, a reader such as tokscale or a script) can hold the write lock for
  // a moment; without a wait, SQLite answers SQLITE_BUSY at once and the write throws, which stopped the service.
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA journal_mode = WAL");

  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  if (current > MIGRATIONS.length) {
    db.close();
    throw new Error(
      `Database schema v${current} is newer than this service (v${MIGRATIONS.length}). Update Vidar.`,
    );
  }
  // Foreign keys stay off while migrations run (SQLite cannot switch them inside a transaction), so a
  // migration that rebuilds a table does not cascade-delete its children. Each migration must leave
  // the references intact; `foreign_key_check` proves it before the version is written.
  db.run("PRAGMA foreign_keys = OFF");
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.transaction(() => {
      applyMigration(db, MIGRATIONS[version] as string | MigrationStep);
      const broken = db.query("PRAGMA foreign_key_check").all();
      if (broken.length > 0) throw new Error(`Migration ${version + 1} broke ${broken.length} reference(s).`);
      db.run(`PRAGMA user_version = ${version + 1}`);
    })();
  }
  db.run("PRAGMA foreign_keys = ON");

  const countWorkspaces = db.query<{ count: number }, []>("SELECT count(*) AS count FROM workspaces");
  interface NoteRecord {
    id: string;
    title: string;
    text: string;
    revision: number;
    pinned: number;
    created_at: string;
    updated_at: string;
  }
  const noteOf = (row: NoteRecord): Note => ({
    id: row.id,
    title: row.title,
    text: row.text,
    revision: row.revision,
    pinned: row.pinned === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
  const listNotes = db.query<NoteRecord, [string]>(
    "SELECT * FROM notes WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC",
  );
  const getNote = db.query<NoteRecord, [string, string]>("SELECT * FROM notes WHERE user_id = ? AND id = ?");
  const insertNote = db.query(
    `INSERT INTO notes (id, user_id, title, text, revision, pinned, created_at, updated_at)
     VALUES ($id, $userId, $title, $text, 1, 0, $at, $at)`,
  );
  const updateNote = db.query(
    `UPDATE notes SET title = $title, text = $text, revision = revision + 1, updated_at = $at
     WHERE user_id = $userId AND id = $id AND revision = $revision`,
  );
  const deleteNote = db.query("DELETE FROM notes WHERE user_id = ? AND id = ?");
  const pinNote = db.query("UPDATE notes SET pinned = ? WHERE user_id = ? AND id = ?");
  const notesIndex = noteSearch(db);
  const listArtifactEvents = db.query<
    { source: "chat" | "run"; id: string; title: string; owner: string; at: string; event: string },
    []
  >(
    `SELECT 'chat' AS source, m.chat_id AS id, c.title AS title, c.owner_user_id AS owner, m.at AS at, m.event AS event
       FROM chat_messages m JOIN chats c ON c.id = m.chat_id
      WHERE m.event LIKE '{"kind":"artifact"%'
     UNION ALL
     SELECT 'run', e.run_id, r.title, r.owner_user_id, e.at, e.event
       FROM run_events e JOIN runs r ON r.id = e.run_id
      WHERE e.event LIKE '{"kind":"artifact"%'
     ORDER BY at`,
  );
  const listProjects = db.query<{ id: string; name: string; path: string; added_at: string }, []>(
    "SELECT id, name, path, added_at FROM projects ORDER BY name COLLATE NOCASE",
  );
  const insertProject = db.query(
    "INSERT INTO projects (id, workspace_id, name, path, added_at) VALUES ($id, $workspace, $name, $path, $addedAt)",
  );
  const deleteProject = db.query("DELETE FROM projects WHERE id = $id");
  const insertRun = db.query(
    `INSERT INTO runs (id, workspace_id, cwd, engine, owner_user_id, machine_id, title, status, model, requested_model, account_id, session, created_at, updated_at, input_tokens, output_tokens, cost_usd, cost_is_estimate, forward, cache_read_tokens, schedule_id, unattended)
     VALUES ($id, $workspace, $cwd, $engine, $ownerUserId, $machineId, $title, $status, $model, $requestedModel, $accountId, $session, $createdAt, $updatedAt, $inputTokens, $outputTokens, $costUsd, $costIsEstimate, $forward, $cacheReadTokens, $scheduleId, $unattended)`,
  );
  const updateRun = db.query(
    `UPDATE runs SET cwd = $cwd, status = $status, model = $model, requested_model = $requestedModel,
       account_id = $accountId, session = $session, updated_at = $updatedAt,
       input_tokens = $inputTokens, output_tokens = $outputTokens, cost_usd = $costUsd,
       cost_is_estimate = $costIsEstimate, forward = $forward, cache_read_tokens = $cacheReadTokens
     WHERE id = $id`,
  );
  // By last activity, so a long-lived conversation (a schedule's, followed every 15 minutes) stays listed.
  const listRuns = db.query<RunRecord, [number]>("SELECT * FROM runs ORDER BY updated_at DESC LIMIT ?");
  const listVisibleRuns = db.query<RunRecord, [string, number]>(
    `SELECT * FROM runs WHERE owner_user_id = ?1 OR id IN (SELECT run_id FROM task_runs)
     ORDER BY updated_at DESC LIMIT ?2`,
  );
  // An unused failure: a run that failed before it reached a provider (no model, an engine that would not
  // start); a burst of them must not push real conversations out of the list.
  const unusedRun = "status = 'failed' AND input_tokens + output_tokens + cache_read_tokens = 0";
  const visibleRun = "($user IS NULL OR owner_user_id = $user OR id IN (SELECT run_id FROM task_runs))";
  const listRunsApart = db.query<RunRecord, { user: string | null; limit: number; unused: number }>(
    `SELECT * FROM (SELECT * FROM runs WHERE NOT (${unusedRun}) AND ${visibleRun}
                    ORDER BY updated_at DESC LIMIT $limit)
     UNION ALL
     SELECT * FROM (SELECT * FROM runs WHERE ${unusedRun} AND ${visibleRun}
                    ORDER BY updated_at DESC LIMIT $unused)
     ORDER BY updated_at DESC`,
  );
  const unusedRunsBefore = db.query<{ id: string }, [string]>(
    `SELECT id FROM runs WHERE ${unusedRun} AND updated_at < ?`,
  );
  const getRun = db.query<RunRecord, [string]>("SELECT * FROM runs WHERE id = ?");
  const scheduleRun = db.query<RunRecord, [string]>(
    `SELECT * FROM runs WHERE schedule_id = ? AND id NOT IN (SELECT run_id FROM task_runs)
     ORDER BY created_at DESC LIMIT 1`,
  );
  const deleteRun = db.query("DELETE FROM runs WHERE id = ?");
  const runSessions = db.query<{ session: string }, []>("SELECT session FROM runs WHERE session IS NOT NULL");
  const recentFolders = db.query<{ cwd: string }, [number]>(
    "SELECT cwd FROM runs WHERE machine_id IS NULL GROUP BY cwd ORDER BY max(created_at) DESC LIMIT ?",
  );
  const recentFoldersOf = db.query<{ cwd: string }, [string, number]>(
    `SELECT cwd FROM runs WHERE machine_id IS NULL AND owner_user_id = ?
     GROUP BY cwd ORDER BY max(created_at) DESC LIMIT ?`,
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
  const appendContext = db.query(
    `INSERT INTO run_context (run_id, seq, payload)
     VALUES ($runId, (SELECT coalesce(max(seq), 0) + 1 FROM run_context WHERE run_id = $runId), $payload)`,
  );
  const listContext = db.query<{ payload: string }, [string]>(
    "SELECT payload FROM run_context WHERE run_id = ? ORDER BY seq",
  );
  const busyRuns = db.query<{ id: string }, []>(
    `SELECT id FROM runs WHERE status IN (${BUSY_STATUSES.map((s) => `'${s}'`).join(", ")})`,
  );
  const setStatus = db.query("UPDATE runs SET status = $status, updated_at = $at WHERE id = $id");

  interface ChatRecord {
    id: string;
    title: string;
    owner_user_id: string;
    model: string;
    account_id: string | null;
    cwd: string | null;
    created_at: string;
    updated_at: string;
    input_tokens: number;
    output_tokens: number;
    cost_usd: number;
    cost_is_estimate: number;
    forward: number;
    cache_read_tokens: number;
    keep_warm_minutes: number;
    topic: string | null;
    pinned: number;
  }
  const toChatRow = (c: ChatRecord): ChatRow => ({
    id: c.id,
    title: c.title,
    ownerUserId: c.owner_user_id,
    model: c.model,
    accountId: c.account_id ?? undefined,
    cwd: c.cwd ?? undefined,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    inputTokens: c.input_tokens,
    outputTokens: c.output_tokens,
    costUsd: c.cost_usd,
    costIsEstimate: c.cost_is_estimate === 1,
    cacheReadTokens: c.cache_read_tokens,
    keepWarmMinutes: c.keep_warm_minutes,
    forward: c.forward === 1,
    ...(c.topic ? { topic: c.topic } : {}),
    ...(c.pinned === 1 ? { pinned: true as const } : {}),
  });
  const chatParams = (chat: ChatRow) => ({
    ...chat,
    accountId: chat.accountId ?? null,
    cwd: chat.cwd ?? null,
    costIsEstimate: chat.costIsEstimate ? 1 : 0,
    forward: chat.forward ? 1 : 0,
    cacheReadTokens: chat.cacheReadTokens ?? 0,
    keepWarmMinutes: chat.keepWarmMinutes ?? 0,
    topic: chat.topic ?? null,
    pinned: chat.pinned ? 1 : 0,
  });
  const insertChat = db.query(
    `INSERT INTO chats (id, workspace_id, title, owner_user_id, model, account_id, cwd, created_at, updated_at, input_tokens, output_tokens, cost_usd, cost_is_estimate, forward, cache_read_tokens, keep_warm_minutes, topic, pinned)
     VALUES ($id, $workspace, $title, $ownerUserId, $model, $accountId, $cwd, $createdAt, $updatedAt, $inputTokens, $outputTokens, $costUsd, $costIsEstimate, $forward, $cacheReadTokens, $keepWarmMinutes, $topic, $pinned)`,
  );
  const updateChat = db.query(
    `UPDATE chats SET title = $title, model = $model, account_id = $accountId, cwd = $cwd, updated_at = $updatedAt,
       input_tokens = $inputTokens, output_tokens = $outputTokens, cost_usd = $costUsd, cost_is_estimate = $costIsEstimate,
       forward = $forward, cache_read_tokens = $cacheReadTokens, keep_warm_minutes = $keepWarmMinutes, topic = $topic,
       pinned = $pinned
     WHERE id = $id`,
  );
  const getChat = db.query<ChatRecord, [string]>("SELECT * FROM chats WHERE id = ?");
  const listed = `id NOT IN (SELECT target_id FROM imports WHERE source = '${CLAUDE_CODE_SESSION}')`;
  const listChats = db.query<ChatRecord, [number]>(
    `SELECT * FROM chats WHERE ${listed} ORDER BY updated_at DESC LIMIT ?`,
  );
  const listChatsOf = db.query<ChatRecord, [string, number]>(
    `SELECT * FROM chats WHERE owner_user_id = ? AND ${listed} ORDER BY updated_at DESC LIMIT ?`,
  );
  const listAllChats = db.query<ChatRecord, [string]>(
    "SELECT * FROM chats WHERE owner_user_id = ? ORDER BY updated_at DESC",
  );
  const deleteChat = db.query("DELETE FROM chats WHERE id = $id");
  const deleteArchives = db.query("DELETE FROM context_archive WHERE session_id = $id");
  const putArchive = db.query(
    "INSERT INTO context_archive (id, session_id, created_at, messages) VALUES ($id, $sessionId, $at, $messages)",
  );
  const getArchive = db.query<{ messages: string }, [string]>(
    "SELECT messages FROM context_archive WHERE id = ?",
  );
  const linkChats = db.query(
    "INSERT OR REPLACE INTO chat_links (from_id, to_id, created_at) VALUES ($from, $to, $at)",
  );
  const chatLinks = db.query<{ from: string; to: string }, []>(
    'SELECT from_id AS "from", to_id AS "to" FROM chat_links ORDER BY created_at',
  );
  const forkChat = db.query(
    "INSERT OR REPLACE INTO chat_forks (chat_id, from_id, from_seq, created_at) VALUES ($chat, $from, $seq, $at)",
  );
  const chatForks = db.query<{ chat: string; from: string; seq: number }, []>(
    'SELECT chat_id AS "chat", from_id AS "from", from_seq AS "seq" FROM chat_forks',
  );
  const chatMessageParams = (chatId: string, { payload, ...message }: ChatMessageRow) => ({
    chatId,
    seq: message.seq,
    at: message.at,
    role: message.role,
    text: message.text,
    model: message.model ?? null,
    payload: payload === undefined ? null : JSON.stringify(payload),
    event: message.event === undefined ? null : JSON.stringify(message.event),
    attachments: message.attachments === undefined ? null : JSON.stringify(message.attachments),
  });
  const addMemoryChange = db.query(
    "INSERT INTO memory_changes (id, user_id, at, action, memory_id, before, after) VALUES ($id, $userId, $at, $action, $memoryId, $before, $after)",
  );
  const listMemoryChanges = db.query<
    {
      id: string;
      user_id: string;
      at: string;
      action: string;
      memory_id: string;
      before: string | null;
      after: string | null;
      undone: number;
    },
    [string, number]
  >("SELECT * FROM memory_changes WHERE user_id = ? ORDER BY at DESC, rowid DESC LIMIT ?");
  const undoMemoryChange = db.query("UPDATE memory_changes SET undone = 1 WHERE user_id = ? AND id = ?");
  const clearMemoryChanges = db.query("DELETE FROM memory_changes WHERE user_id = ?");
  const appendChatMessage = db.query(
    `INSERT INTO chat_messages (chat_id, seq, at, role, text, model, payload, event, attachments)
     VALUES ($chatId, $seq, $at, $role, $text, $model, $payload, $event, $attachments)`,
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
  const deleteUi = db.query<unknown, [string, string]>(
    "DELETE FROM ui_state WHERE workspace_id = ? AND key = ?",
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
      attachments: string | null;
    },
    [string]
  >(
    "SELECT seq, at, role, text, model, payload, event, attachments FROM chat_messages WHERE chat_id = ? ORDER BY seq",
  );
  const listChatMessagesTail = db.query<
    {
      seq: number;
      at: string;
      role: string;
      text: string;
      model: string | null;
      payload: string | null;
      event: string | null;
      attachments: string | null;
    },
    [string, number]
  >(
    "SELECT seq, at, role, text, model, payload, event, attachments FROM chat_messages WHERE chat_id = ? ORDER BY seq DESC LIMIT ?",
  );
  const chatTexts = db.query<{ seq: number; role: "user" | "assistant"; text: string }, [string, number]>(
    "SELECT seq, role, text FROM chat_messages WHERE chat_id = ? AND seq > ? AND role IN ('user', 'assistant') ORDER BY seq",
  );
  const chatMessageOf = (row: {
    seq: number;
    at: string;
    role: string;
    text: string;
    model: string | null;
    payload: string | null;
    event: string | null;
    attachments: string | null;
  }): ChatMessageRow[] => {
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
      ...(row.attachments === null ? {} : { attachments: JSON.parse(row.attachments) }),
    });
    if (!parsed.success) return [];
    return [payload === undefined ? parsed.data : { ...parsed.data, payload }];
  };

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
    plan_quota: string | null;
  }
  const listAccounts = db.query<AccountRecord, []>("SELECT * FROM accounts ORDER BY provider, position");
  const recordQuota = db.query("UPDATE accounts SET plan_quota = ? WHERE id = ? AND kind = 'oauth'");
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
        ...(a.plan_quota ? { quota: PlanQuota.parse(JSON.parse(a.plan_quota)) } : {}),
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
    recordQuota: (id, snapshot) => {
      recordQuota.run(snapshot === null ? null : JSON.stringify(snapshot), id);
    },
    rotation: (provider) => getRotation.get(provider)?.rotation ?? "failover",
    setRotation: (provider, rotation) => setRotation.run({ provider, rotation }),
    // Kept in `ui_state` rather than a new `provider_settings` column, so no migration is needed.
    fallbackModel: (provider) => {
      const row = getUi.get(PERSONAL_WORKSPACE, `fallback_model:${provider}`);
      const value: unknown = row ? JSON.parse(row.value) : undefined;
      return typeof value === "string" ? value : undefined;
    },
    setFallbackModel: (provider, model) => {
      const key = `fallback_model:${provider}`;
      if (model === undefined) deleteUi.run(PERSONAL_WORKSPACE, key);
      else
        setUi.run({
          workspace: PERSONAL_WORKSPACE,
          key,
          value: JSON.stringify(model),
          at: new Date().toISOString(),
        });
    },
  };

  const recordUsage = db.query(
    `INSERT OR REPLACE INTO usage (id, workspace_id, at, day, source, provider, model, account_id, cwd, user_id,
       session_id, bot_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd,
       cost_is_estimate)
     VALUES ($id, $workspace, $at, $day, $source, $provider, $model, $accountId, $cwd, $userId, $sessionId,
       $botId, $inputTokens, $outputTokens, $cacheReadTokens, $cacheWriteTokens, $costUsd, $costIsEstimate)`,
  );
  interface LedgerRowRecord {
    hour: string;
    source: LedgerSource;
    provider: string | null;
    model: string;
    account_id: string | null;
    cwd: string | null;
    user_id: string | null;
    bot_id: string | null;
    session_id: string | null;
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
  // `?2` is a user id, or NULL for everyone's usage. Calls read from logs (no user) are the owner's.
  const ledgerRows = db.query<LedgerRowRecord, [string, string | null]>(
    `SELECT strftime('%Y-%m-%dT%H:00:00.000Z', at) AS hour, source, provider, model, account_id, cwd, user_id,
       bot_id, session_id, count(*) AS calls, sum(input_tokens) AS input, sum(output_tokens) AS output,
       sum(cache_read_tokens) AS cache_read, sum(cache_write_tokens) AS cache_write, ${sums},
       sum(cost_usd IS NULL) AS unpriced
     FROM usage WHERE at >= ?1 AND (?2 IS NULL OR coalesce(user_id, '${OWNER_USER_ID}') = ?2)
     GROUP BY hour, source, provider, model, account_id, cwd, user_id, bot_id, session_id
     ORDER BY hour, billed + estimated DESC, calls DESC`,
  );
  interface OwnCallRecord {
    id: string;
    session_id: string;
    at: string;
    provider: string | null;
    model: string;
    cwd: string | null;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
  }
  const ownCall = `user_id = '${OWNER_USER_ID}' AND session_id IS NOT NULL AND source NOT IN ('claude-code', 'omp')`;
  const ownCallsSince = db.query<OwnCallRecord, [string]>(
    `SELECT id, session_id, at, provider, model, cwd, input_tokens, output_tokens, cache_read_tokens,
       cache_write_tokens
     FROM usage
     WHERE ${ownCall} AND session_id IN (SELECT session_id FROM usage WHERE at >= ?1 AND ${ownCall})
     ORDER BY session_id, at, id`,
  );
  const daySpend = db.query<
    { provider: string | null; account_id: string | null; user: string; billed: number; estimated: number },
    [string]
  >(
    `SELECT provider, account_id, coalesce(user_id, '${OWNER_USER_ID}') AS user, ${sums}
     FROM usage WHERE day = ? GROUP BY provider, account_id, user`,
  );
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
  interface DeviceRecord {
    id: string;
    user_id: string;
    name: string;
    token_hash: string;
    paired_at: string;
    last_seen_at: string | null;
  }
  const listDevices = db.query<DeviceRecord, []>(
    "SELECT id, user_id, name, token_hash, paired_at, last_seen_at FROM devices ORDER BY paired_at",
  );
  const addDevice = db.query(
    `INSERT INTO devices (id, workspace_id, user_id, name, token_hash, paired_at)
     VALUES ($id, $workspace, $userId, $name, $tokenHash, $pairedAt)`,
  );
  const removeDevice = db.query("DELETE FROM devices WHERE id = ?");
  const setDeviceSeen = db.query("UPDATE devices SET last_seen_at = $at WHERE id = $id");
  const listUsers = db.query<{ id: string; name: string; role: Role; created_at: string }, []>(
    `SELECT id, name, role, created_at FROM users ORDER BY id <> '${OWNER_USER_ID}', created_at, id`,
  );
  const addUser = db.query(
    `INSERT INTO users (id, workspace_id, name, role, created_at) VALUES ($id, $workspace, $name, $role, $createdAt)`,
  );
  const setUserRole = db.query("UPDATE users SET role = $role WHERE id = $id");
  const userDevices = db.query<{ id: string }, [string]>("SELECT id FROM devices WHERE user_id = ?");
  const removeUserRows = [
    "DELETE FROM devices WHERE user_id = $id",
    "DELETE FROM inbox_items WHERE user_id = $id",
    `UPDATE runs SET owner_user_id = '${OWNER_USER_ID}' WHERE owner_user_id = $id`,
    `UPDATE chats SET owner_user_id = '${OWNER_USER_ID}' WHERE owner_user_id = $id`,
    `UPDATE tasks SET owner_user_id = '${OWNER_USER_ID}' WHERE owner_user_id = $id`,
    "UPDATE tasks SET task = json_remove(task, '$.assigneeId') WHERE json_extract(task, '$.assigneeId') = $id",
    "DELETE FROM ui_state WHERE key = 'layout:' || $id",
    "DELETE FROM users WHERE id = $id",
  ].map((sql) => db.query(sql));
  // Old databases can still have the flag set on a personal subscription. Never offer it to rotation.
  const sharedAccounts = db.query<{ id: string }, []>(
    "SELECT id FROM accounts WHERE shared = 1 AND kind IN ('local', 'api_key')",
  );
  const setAccountShared = db.query(
    "UPDATE accounts SET shared = $shared WHERE id = $id AND ($shared = 0 OR kind IN ('local', 'api_key'))",
  );
  interface WorkerRecord {
    id: string;
    name: string;
    token_hash: string;
    paired_at: string;
    last_seen_at: string | null;
    info: string | null;
    consult_projects: string;
    task_projects: string;
  }
  const toWorkerRow = (r: WorkerRecord): WorkerRow => {
    const info = r.info === null ? undefined : MachineInfo.safeParse(JSON.parse(r.info));
    const ids = (raw: string): string[] => {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
    };
    return {
      id: r.id,
      name: r.name,
      tokenHash: r.token_hash,
      pairedAt: r.paired_at,
      ...(r.last_seen_at === null ? {} : { lastSeenAt: r.last_seen_at }),
      ...(info?.success ? { info: info.data } : {}),
      consultProjects: ids(r.consult_projects),
      taskProjects: ids(r.task_projects),
    };
  };
  const listWorkers = db.query<WorkerRecord, []>(
    "SELECT id, name, token_hash, paired_at, last_seen_at, info, consult_projects, task_projects FROM workers ORDER BY paired_at",
  );
  const addWorker = db.query(
    `INSERT INTO workers (id, workspace_id, name, token_hash, paired_at)
     VALUES ($id, $workspace, $name, $tokenHash, $pairedAt)`,
  );
  interface EspDeviceRecord {
    id: string;
    label: string;
    aliases: string;
    created_at: string;
    last_seen_at: string | null;
    online: number;
    info: string | null;
    chat_id: string | null;
    topics: string;
  }
  const toEspDeviceRow = (r: EspDeviceRecord): EspDeviceRow => {
    const info = r.info === null ? undefined : DeviceInfo.safeParse(JSON.parse(r.info));
    const aliases = JSON.parse(r.aliases) as unknown;
    const topics = JSON.parse(r.topics) as { telegram?: Partial<TelegramTopic> };
    const telegram = topics.telegram;
    return {
      id: r.id,
      label: r.label,
      aliases: Array.isArray(aliases) ? aliases.filter((a): a is string => typeof a === "string") : [],
      createdAt: r.created_at,
      ...(r.last_seen_at === null ? {} : { lastSeenAt: r.last_seen_at }),
      online: r.online === 1,
      ...(info?.success ? { info: info.data } : {}),
      ...(r.chat_id === null ? {} : { chatId: r.chat_id }),
      topics:
        typeof telegram?.chatId === "number" && typeof telegram.threadId === "number"
          ? { telegram: { chatId: telegram.chatId, threadId: telegram.threadId } }
          : {},
    };
  };
  const listEspDevices = db.query<EspDeviceRecord, []>(
    `SELECT id, label, aliases, created_at, last_seen_at, online, info, chat_id, topics FROM esp_devices
     ORDER BY label COLLATE NOCASE, id`,
  );
  const saveEspDevice = db.query(
    `INSERT INTO esp_devices (id, workspace_id, label, aliases, created_at, last_seen_at, online, info, chat_id, topics)
     VALUES ($id, $workspace, $label, $aliases, $createdAt, $lastSeenAt, $online, $info, $chatId, $topics)
     ON CONFLICT(id) DO UPDATE SET label = $label, aliases = $aliases, last_seen_at = $lastSeenAt,
       online = $online, info = $info, chat_id = $chatId, topics = $topics`,
  );
  const removeEspDevice = db.query("DELETE FROM esp_devices WHERE id = ?");
  interface DeviceAgentRecord {
    device_id: string;
    enabled: number;
    paused: number;
    goal: string | null;
    goal_state: string | null;
    goal_summary: string | null;
    interval_minutes: number | null;
    updated_at: string;
  }
  const addDeviceEvent = db.query(
    "INSERT INTO device_events (device_id, at, record) VALUES ($deviceId, $at, $record)",
  );
  const trimDeviceEvents = db.query(
    `DELETE FROM device_events WHERE device_id = $deviceId AND id <= (
       SELECT id FROM device_events WHERE device_id = $deviceId ORDER BY id DESC LIMIT 1 OFFSET $kept)`,
  );
  const listDeviceEvents = db.query<{ record: string }, [string, string, number]>(
    "SELECT record FROM device_events WHERE device_id = ? AND at >= ? ORDER BY id DESC LIMIT ?",
  );
  const listDeviceActivity = db.query<{ record: string }, [string, string]>(
    "SELECT record FROM device_events WHERE device_id = ? AND at >= ? ORDER BY id",
  );
  const listSites = db.query<{ site: string }, []>("SELECT site FROM sites");
  const saveSite = db.query(
    "INSERT INTO sites (id, site) VALUES ($id, $site) ON CONFLICT(id) DO UPDATE SET site = $site",
  );
  const removeSite = db.query("DELETE FROM sites WHERE id = ?");
  const listBoxProfiles = db.query<{ profile: string }, []>("SELECT profile FROM box_profiles");
  const saveBoxProfile = db.query(
    `INSERT INTO box_profiles (device_id, profile) VALUES ($deviceId, $profile)
     ON CONFLICT(device_id) DO UPDATE SET profile = $profile`,
  );
  const removeBoxProfile = db.query("DELETE FROM box_profiles WHERE device_id = ?");
  const listMaintenance = db.query<{ entry: string }, [string]>(
    "SELECT entry FROM maintenance WHERE until > ? ORDER BY until",
  );
  const saveMaintenance = db.query(
    `INSERT INTO maintenance (id, entry, until) VALUES ($id, $entry, $until)
     ON CONFLICT(id) DO UPDATE SET entry = $entry, until = $until`,
  );
  const removeMaintenance = db.query("DELETE FROM maintenance WHERE id = ?");
  const listIncidents = db.query<{ incident: string }, [string]>(
    "SELECT incident FROM incidents WHERE status <> 'resolved' OR updated_at >= ? ORDER BY updated_at DESC",
  );
  const getIncident = db.query<{ incident: string }, [string]>("SELECT incident FROM incidents WHERE id = ?");
  const saveIncident = db.query(
    `INSERT INTO incidents (id, incident, status, updated_at) VALUES ($id, $incident, $status, $updatedAt)
     ON CONFLICT(id) DO UPDATE SET incident = $incident, status = $status, updated_at = $updatedAt`,
  );
  const getFieldSettings = db.query<{ settings: string }, []>(
    "SELECT settings FROM field_settings WHERE id = 1",
  );
  const listWorkOrders = db.query<{ work_order: string }, [string]>(
    "SELECT work_order FROM work_orders WHERE status IN ('open', 'scheduled') OR updated_at >= ? ORDER BY updated_at DESC",
  );
  const getWorkOrder = db.query<{ work_order: string }, [string]>(
    "SELECT work_order FROM work_orders WHERE id = ?",
  );
  const saveWorkOrder = db.query(
    `INSERT INTO work_orders (id, work_order, status, updated_at) VALUES ($id, $order, $status, $updatedAt)
     ON CONFLICT(id) DO UPDATE SET work_order = $order, status = $status, updated_at = $updatedAt`,
  );
  const listNotices = db.query<{ notice: string }, [string]>(
    "SELECT notice FROM customer_notices WHERE status IN ('draft', 'approved') OR updated_at >= ? ORDER BY updated_at DESC",
  );
  const getNotice = db.query<{ notice: string }, [string]>(
    "SELECT notice FROM customer_notices WHERE id = ?",
  );
  const saveNotice = db.query(
    `INSERT INTO customer_notices (id, notice, status, updated_at) VALUES ($id, $notice, $status, $updatedAt)
     ON CONFLICT(id) DO UPDATE SET notice = $notice, status = $status, updated_at = $updatedAt`,
  );
  const listStock = db.query<{ item: string }, []>("SELECT item FROM stock_items");
  const saveStock = db.query(
    "INSERT INTO stock_items (id, item) VALUES ($id, $item) ON CONFLICT(id) DO UPDATE SET item = $item",
  );
  const removeStock = db.query("DELETE FROM stock_items WHERE id = ?");
  const getEngineeringSettings = db.query<{ settings: string }, []>(
    "SELECT settings FROM engineering_settings WHERE id = 1",
  );
  const saveEngineeringSettings = db.query(
    "INSERT INTO engineering_settings (id, settings) VALUES (1, $settings) ON CONFLICT(id) DO UPDATE SET settings = $settings",
  );
  const getGithubState = db.query<{ value: string }, [string]>(
    "SELECT value FROM github_state WHERE key = ?",
  );
  const setGithubState = db.query(
    "INSERT INTO github_state (key, value) VALUES ($key, $value) ON CONFLICT(key) DO UPDATE SET value = $value",
  );
  const getReachSettings = db.query<{ settings: string }, []>(
    "SELECT settings FROM reach_settings WHERE id = 1",
  );
  const saveReachSettings = db.query(
    "INSERT INTO reach_settings (id, settings) VALUES (1, $settings) ON CONFLICT(id) DO UPDATE SET settings = $settings",
  );
  const listReports = db.query<{ report: string }, [number]>(
    "SELECT report FROM reports ORDER BY created_at DESC LIMIT ?",
  );
  const getReport = db.query<{ report: string }, [string]>("SELECT report FROM reports WHERE id = ?");
  const latestReport = db.query<{ report: string }, [string]>(
    "SELECT report FROM reports WHERE kind = ? ORDER BY created_at DESC LIMIT 1",
  );
  const saveReport = db.query(
    `INSERT INTO reports (id, kind, report, created_at) VALUES ($id, $kind, $report, $createdAt)
     ON CONFLICT(id) DO UPDATE SET report = $report`,
  );
  const listEscalations = db.query<{ escalation: string }, []>("SELECT escalation FROM escalations");
  const saveEscalation = db.query(
    "INSERT INTO escalations (incident_id, escalation) VALUES ($id, $escalation) ON CONFLICT(incident_id) DO UPDATE SET escalation = $escalation",
  );
  const removeEscalation = db.query("DELETE FROM escalations WHERE incident_id = ?");
  const getInfraSettings = db.query<{ settings: string }, []>(
    "SELECT settings FROM infra_settings WHERE id = 1",
  );
  const saveInfraSettings = db.query(
    "INSERT INTO infra_settings (id, settings) VALUES (1, $settings) ON CONFLICT(id) DO UPDATE SET settings = $settings",
  );
  const saveFieldSettings = db.query(
    "INSERT INTO field_settings (id, settings) VALUES (1, $settings) ON CONFLICT(id) DO UPDATE SET settings = $settings",
  );
  const addBoxSnapshot = db.query(
    "INSERT INTO box_snapshots (id, device_id, at, snapshot) VALUES ($id, $deviceId, $at, $snapshot)",
  );
  const trimBoxSnapshots = db.query(
    `DELETE FROM box_snapshots WHERE device_id = $deviceId AND id NOT IN (
       SELECT id FROM box_snapshots WHERE device_id = $deviceId ORDER BY at DESC LIMIT $kept)`,
  );
  const listBoxSnapshots = db.query<{ snapshot: string }, [string, number]>(
    "SELECT snapshot FROM box_snapshots WHERE device_id = ? ORDER BY at DESC LIMIT ?",
  );
  const listRollouts = db.query<{ rollout: string }, [string]>(
    "SELECT rollout FROM rollouts WHERE status IN ('running', 'paused') OR updated_at >= ? ORDER BY updated_at DESC",
  );
  const saveRollout = db.query(
    `INSERT INTO rollouts (id, rollout, status, updated_at) VALUES ($id, $rollout, $status, $updatedAt)
     ON CONFLICT(id) DO UPDATE SET rollout = $rollout, status = $status, updated_at = $updatedAt`,
  );
  const listBots = db.query<{ bot: string; chat_id: string | null }, []>(
    "SELECT bot, chat_id FROM bots ORDER BY json_extract(bot, '$.createdAt'), id",
  );
  const saveBot = db.query(
    `INSERT INTO bots (id, bot, chat_id, updated_at) VALUES ($id, $bot, $chatId, $updatedAt)
     ON CONFLICT(id) DO UPDATE SET bot = $bot, chat_id = $chatId, updated_at = $updatedAt`,
  );
  const removeBot = db.query("DELETE FROM bots WHERE id = ?");
  const listMailAccounts = db.query<{ account: string }, []>(
    "SELECT account FROM mail_accounts ORDER BY position, id",
  );
  const saveMailAccount = db.query(
    `INSERT INTO mail_accounts (id, account, position)
     VALUES ($id, $account, (SELECT COALESCE(MAX(position), -1) + 1 FROM mail_accounts))
     ON CONFLICT(id) DO UPDATE SET account = $account`,
  );
  const removeMailAccount = db.query("DELETE FROM mail_accounts WHERE id = ?");
  const removeBotLessons = db.query("DELETE FROM bot_lessons WHERE bot_id = ?");
  const removeBotSkills = db.query("DELETE FROM bot_skills WHERE bot_id = ?");
  const listBotLessons = db.query<{ id: string; text: string; at: string }, [string]>(
    "SELECT id, text, at FROM bot_lessons WHERE bot_id = ? ORDER BY at, id",
  );
  const addBotLesson = db.query(
    "INSERT INTO bot_lessons (id, bot_id, text, at) VALUES ($id, $botId, $text, $at)",
  );
  const removeBotLesson = db.query("DELETE FROM bot_lessons WHERE bot_id = ? AND id = ?");
  const listBotSkills = db.query<BotSkillStats, [string]>(
    "SELECT name, uses, successes FROM bot_skills WHERE bot_id = ? ORDER BY name",
  );
  const countBotSkill = db.query(
    `INSERT INTO bot_skills (bot_id, name, uses, successes) VALUES ($botId, $name, 1, $worked)
     ON CONFLICT(bot_id, name) DO UPDATE SET uses = uses + 1, successes = successes + $worked`,
  );
  const listDeviceAgents = db.query<DeviceAgentRecord, []>("SELECT * FROM device_agents");
  const saveDeviceAgent = db.query(
    `INSERT INTO device_agents (device_id, enabled, paused, goal, goal_state, goal_summary, interval_minutes, updated_at)
     VALUES ($deviceId, $enabled, $paused, $goal, $goalState, $goalSummary, $intervalMinutes, $updatedAt)
     ON CONFLICT(device_id) DO UPDATE SET enabled = $enabled, paused = $paused, goal = $goal,
       goal_state = $goalState, goal_summary = $goalSummary, interval_minutes = $intervalMinutes,
       updated_at = $updatedAt`,
  );
  const latestDeviceNotes = db.query<{ revision: number; text: string; at: string }, [string]>(
    "SELECT revision, text, at FROM device_notes WHERE device_id = ? ORDER BY revision DESC LIMIT 1",
  );
  const deviceNotesAt = db.query<{ revision: number; text: string; at: string }, [string, number]>(
    "SELECT revision, text, at FROM device_notes WHERE device_id = ? AND revision = ?",
  );
  const deviceNoteVersions = db.query<{ revision: number; at: string }, [string]>(
    "SELECT revision, at FROM device_notes WHERE device_id = ? ORDER BY revision DESC",
  );
  const insertDeviceNotes = db.query(
    "INSERT INTO device_notes (device_id, revision, text, at) VALUES ($deviceId, $revision, $text, $at)",
  );
  const trimDeviceNotes = db.query(
    "DELETE FROM device_notes WHERE device_id = $deviceId AND revision <= $below",
  );
  const listProtocolCards = db.query<{ card: string }, [string]>(
    "SELECT card FROM protocol_cards WHERE device_id = ? ORDER BY updated_at DESC",
  );
  const saveProtocolCard = db.query(
    `INSERT INTO protocol_cards (id, device_id, card, updated_at) VALUES ($id, $deviceId, $card, $updatedAt)
     ON CONFLICT(id) DO UPDATE SET card = $card, updated_at = $updatedAt`,
  );
  const removeDeviceAgentData = [
    "DELETE FROM device_agents WHERE device_id = $deviceId",
    "DELETE FROM device_notes WHERE device_id = $deviceId",
    "DELETE FROM protocol_cards WHERE device_id = $deviceId",
  ].map((sql) => db.query(sql));
  const removeWorker = db.query("DELETE FROM workers WHERE id = ?");
  const setWorkerSeen = db.query("UPDATE workers SET last_seen_at = $at WHERE id = $id");
  const setWorkerInfo = db.query("UPDATE workers SET last_seen_at = $at, info = $info WHERE id = $id");
  const setWorkerConsult = db.query("UPDATE workers SET consult_projects = $projects WHERE id = $id");
  const setWorkerTasks = db.query("UPDATE workers SET task_projects = $projects WHERE id = $id");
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
    machineId: run.machineId ?? null,
    model: run.model ?? null,
    requestedModel: run.requestedModel ?? null,
    accountId: run.accountId ?? null,
    session: run.session ?? null,
    costIsEstimate: run.costIsEstimate ? 1 : 0,
    forward: run.forward ? 1 : 0,
    cacheReadTokens: run.cacheReadTokens ?? 0,
    scheduleId: run.scheduleId ?? null,
    unattended: run.unattended ? 1 : 0,
  });

  interface TaskRecord {
    task: string;
    owner_user_id: string;
    schedule_id: string | null;
    created_at: string;
    updated_at: string;
  }
  const toTaskRow = (r: TaskRecord): TaskRow | undefined => {
    const parsed = Task.safeParse(JSON.parse(r.task));
    if (!parsed.success) return undefined;
    return {
      task: parsed.data,
      ownerUserId: r.owner_user_id,
      ...(r.schedule_id === null ? {} : { scheduleId: r.schedule_id }),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  };
  const listTasks = db.query<TaskRecord, []>("SELECT * FROM tasks ORDER BY updated_at DESC");
  const getTask = db.query<TaskRecord, [string]>("SELECT * FROM tasks WHERE id = ?");
  // The owner is set when the task is created and never changed by a save.
  const saveTask = db.query(
    `INSERT INTO tasks (id, workspace_id, task, owner_user_id, schedule_id, created_at, updated_at)
     VALUES ($id, $workspace, $task, $ownerUserId, $scheduleId, $createdAt, $updatedAt)
     ON CONFLICT(id) DO UPDATE SET task = $task, schedule_id = $scheduleId, updated_at = $updatedAt`,
  );
  const deleteTask = db.query("DELETE FROM tasks WHERE id = $id");
  const linkTaskRun = db.query(
    `INSERT OR IGNORE INTO task_runs (task_id, run_id, started_at, quiet)
     VALUES ($taskId, $runId, $startedAt, $quiet)`,
  );
  const listTaskRuns = db.query<
    {
      task_id: string;
      run_id: string;
      started_at: string;
      quiet: number;
      status: RunStatus;
      cost_usd: number;
      cost_is_estimate: number;
    },
    []
  >(
    `SELECT t.task_id, t.run_id, t.started_at, t.quiet, r.status, r.cost_usd, r.cost_is_estimate
     FROM task_runs t JOIN runs r ON r.id = t.run_id ORDER BY t.started_at DESC`,
  );
  const taskForRun = db.query<{ task_id: string; quiet: number }, [string]>(
    "SELECT task_id, quiet FROM task_runs WHERE run_id = ? LIMIT 1",
  );
  interface JiraLinkRecord {
    task_id: string;
    issue_id: string;
    link: string;
  }
  const toJiraLinkRow = (r: JiraLinkRecord): JiraLinkRow[] => {
    const parsed = TaskJira.safeParse(JSON.parse(r.link));
    return parsed.success ? [{ taskId: r.task_id, issueId: r.issue_id, jira: parsed.data }] : [];
  };
  const listJiraLinks = db.query<JiraLinkRecord, []>("SELECT task_id, issue_id, link FROM jira_issues");
  const getJiraLink = db.query<JiraLinkRecord, [string]>(
    "SELECT task_id, issue_id, link FROM jira_issues WHERE task_id = ?",
  );
  const deleteJiraLinkOfIssue = db.query(
    "DELETE FROM jira_issues WHERE issue_id = $issueId AND task_id <> $taskId",
  );
  const saveJiraLink = db.query(
    `INSERT INTO jira_issues (task_id, issue_id, link) VALUES ($taskId, $issueId, $link)
     ON CONFLICT(task_id) DO UPDATE SET issue_id = $issueId, link = $link`,
  );
  interface JiraAssignmentRecord {
    task_id: string;
    repo: string | null;
    agent_kind: string | null;
    agent_id: string | null;
    handed_at: string | null;
  }
  const toJiraAssignment = (r: JiraAssignmentRecord): JiraAssignmentRow => ({
    taskId: r.task_id,
    ...(r.repo ? { repo: r.repo } : {}),
    ...((r.agent_kind === "bot" || r.agent_kind === "chat") && r.agent_id && r.handed_at
      ? { agent: { kind: r.agent_kind, id: r.agent_id, handedAt: r.handed_at } }
      : {}),
  });
  const listJiraAssignments = db.query<JiraAssignmentRecord, []>("SELECT * FROM jira_assignments");
  const getJiraAssignment = db.query<JiraAssignmentRecord, [string]>(
    "SELECT * FROM jira_assignments WHERE task_id = ?",
  );
  const saveJiraAssignment = db.query(
    `INSERT INTO jira_assignments (task_id, repo, agent_kind, agent_id, handed_at)
     VALUES ($taskId, $repo, $kind, $agentId, $handedAt)
     ON CONFLICT(task_id) DO UPDATE SET repo = $repo, agent_kind = $kind, agent_id = $agentId,
       handed_at = $handedAt`,
  );
  const deleteJiraAssignment = db.query("DELETE FROM jira_assignments WHERE task_id = ?");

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
    `INSERT INTO inbox_items (id, workspace_id, user_id, at, item, waiting_on, read_at, archived_at)
     VALUES ($id, $workspace, $userId, $at, $item, $waitingOn, NULL, NULL)`,
  );
  const pruneInbox = db.query(
    `DELETE FROM inbox_items WHERE archived_at IS NOT NULL AND id NOT IN
       (SELECT id FROM inbox_items WHERE archived_at IS NOT NULL ORDER BY archived_at DESC LIMIT $keep)`,
  );
  const openInbox = db.query<InboxRecord, [string, number]>(
    `SELECT item, read_at, archived_at FROM inbox_items WHERE user_id = ? AND archived_at IS NULL
     ORDER BY at DESC LIMIT ?`,
  );
  const archivedInbox = db.query<InboxRecord, [string, number]>(
    `SELECT item, read_at, archived_at FROM inbox_items WHERE user_id = ? AND archived_at IS NOT NULL
     ORDER BY archived_at DESC LIMIT ?`,
  );
  const unreadInbox = db.query<{ count: number }, [string]>(
    "SELECT count(*) AS count FROM inbox_items WHERE user_id = ? AND archived_at IS NULL AND read_at IS NULL",
  );
  const inboxItemsOf = db.query<{ id: string }, [string, string]>(
    "SELECT id FROM inbox_items WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))",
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

  const memorySelect = "SELECT m.record FROM memory_items m";
  const memoryWhere =
    "m.user_id = ?1 AND (m.project_id IS NULL OR m.project_id = ?2) AND (m.expires_at IS NULL OR m.expires_at > ?3)";
  const memoryList = db.query<{ record: string }, [string, string | null, string]>(
    `${memorySelect} WHERE ${memoryWhere} ORDER BY m.updated_at DESC, m.id LIMIT 30`,
  );
  const memoryFind = db.query<{ record: string }, [string, string | null, string, string]>(
    `${memorySelect} JOIN memory_search ON memory_search.rowid=m.rowid WHERE ${memoryWhere} AND memory_search MATCH ?4 ORDER BY bm25(memory_search),m.id LIMIT 30`,
  );
  const memoryCreate = db.query(
    "INSERT OR IGNORE INTO memory_items(id,user_id,project_id,expires_at,revision,updated_at,record) VALUES (?1,?2,?3,?4,?5,?6,?7)",
  );
  const memoryUpdate = db.query(
    "UPDATE memory_items SET project_id=?3,expires_at=?4,revision=?5,updated_at=?6,record=?7 WHERE id=?1 AND user_id=?2 AND revision=?8",
  );
  const memoryDelete = db.query("DELETE FROM memory_items WHERE user_id=?1 AND id=?2 AND revision=?3");
  const memoryExpire = db.query("DELETE FROM memory_items WHERE expires_at <= ?1");
  const memoryAll = db.query<{ record: string }, [string, string]>(
    "SELECT record FROM memory_items WHERE user_id = ?1 AND (expires_at IS NULL OR expires_at > ?2) ORDER BY updated_at DESC, id",
  );
  const memoryClear = db.query("DELETE FROM memory_items WHERE user_id = ?1");
  // Only the user's own cards: an id from elsewhere counts nothing and shows nothing.
  const recallRecord = db.query(
    `INSERT INTO memory_recalls (memory_id, recaller, count, last_at)
     SELECT id, ?3, 1, ?4 FROM memory_items WHERE id = ?1 AND user_id = ?2
     ON CONFLICT (memory_id, recaller) DO UPDATE SET count = count + 1, last_at = excluded.last_at`,
  );
  const recallList = db.query<
    { memory_id: string; recaller: string; count: number; last_at: string },
    [string, string, number]
  >(
    `SELECT memory_id, recaller, count, last_at FROM (
       SELECT r.*, row_number() OVER (PARTITION BY r.memory_id ORDER BY r.last_at DESC, r.recaller) AS place
       FROM memory_recalls r JOIN memory_items m ON m.id = r.memory_id
       WHERE m.user_id = ?1 AND r.memory_id IN (SELECT value FROM json_each(?2))
     ) WHERE place <= ?3 ORDER BY memory_id, last_at DESC, recaller`,
  );
  const readRoute = db.query<{ memory_route: string | null }, [string]>(
    "SELECT memory_route FROM users WHERE id=?",
  );
  const writeRoute = db.query("UPDATE users SET memory_route=? WHERE id=?");
  return {
    schemaVersion: MIGRATIONS.length,
    rooms: projectRooms(db),
    push: pushStore(db),
    pool: memoryPool(db),
    designs: designStore(db),
    imports: importStore(db),
    uiPins: uiPinStore(db),
    parts: partStore(db),
    uiFlows: uiFlowStore(db),
    findings: findingStore(db),
    retro: retroStore(db),
    agentMessages: agentMessageStore(db),
    day: dayStore(db),
    countWorkspaces: () => countWorkspaces.get()?.count ?? 0,
    memoryRoute: (userId) => {
      const raw = readRoute.get(userId)?.memory_route;
      return raw ? MemoryRoute.parse(JSON.parse(raw)) : null;
    },
    setMemoryRoute: (userId, route) => {
      writeRoute.run(route ? JSON.stringify(route) : null, userId);
    },
    listMemory: (userId, query, projectId) => {
      const words = query.match(/[\p{L}\p{N}_-]+/gu)?.slice(0, 8);
      const now = new Date().toISOString();
      memoryExpire.run(now);
      const rows = words?.length
        ? memoryFind.all(userId, projectId ?? null, now, words.map((word) => `"${word}"`).join(" OR "))
        : query.trim()
          ? []
          : memoryList.all(userId, projectId ?? null, now);
      // One record that no longer parses must not take the user's whole memory with it.
      return rows.flatMap((row) => {
        const parsed = MemoryEntry.safeParse(JSON.parse(row.record));
        return parsed.success ? [parsed.data] : [];
      });
    },
    saveMemory: (userId, draft, at) => {
      const next: MemoryEntry = {
        ...draft,
        ...(draft.expiresAt ? { expiresAt: new Date(draft.expiresAt).toISOString() } : {}),
        revision: draft.revision + 1,
        updatedAt: at ?? new Date().toISOString(),
      };
      const args = [
        draft.id,
        userId,
        draft.projectId ?? null,
        next.expiresAt ?? null,
        next.revision,
        next.updatedAt,
        JSON.stringify(next),
      ] as const;
      return (
        (draft.revision === 0 ? memoryCreate.run(...args) : memoryUpdate.run(...args, draft.revision))
          .changes > 0
      );
    },
    forgetMemory: (userId, id, revision) => memoryDelete.run(userId, id, revision).changes > 0,
    recordMemoryRecalls: (userId, ids, recaller, at) => {
      db.transaction(() => {
        for (const id of new Set(ids)) recallRecord.run(id, userId, recaller, at);
      })();
    },
    memoryRecalls: (userId, ids) =>
      ids.length === 0
        ? []
        : recallList.all(userId, JSON.stringify(ids), RECALLERS_PER_CARD).map((row) => ({
            memoryId: row.memory_id,
            by: row.recaller,
            count: row.count,
            lastAt: row.last_at,
          })),
    allMemory: (userId) =>
      memoryAll.all(userId, new Date().toISOString()).flatMap((row) => {
        const parsed = MemoryEntry.safeParse(JSON.parse(row.record));
        return parsed.success ? [parsed.data] : [];
      }),
    clearMemory: (userId) => {
      memoryClear.run(userId);
    },
    listNotes: (userId) =>
      listNotes.all(userId).map((row) => {
        const { text, ...note } = noteOf(row);
        return { ...note, ...readNote(text) };
      }),
    searchNotes: (userId, query) => notesIndex.search(userId, query),
    getNote: (userId, noteId) => {
      const row = getNote.get(userId, noteId);
      return row === null ? undefined : noteOf(row);
    },
    createNote: (userId, title, text) =>
      db.transaction(() => {
        const id = crypto.randomUUID();
        insertNote.run({ id, userId, title, text, at: new Date().toISOString() });
        notesIndex.index(id);
        return noteOf(getNote.get(userId, id) as NoteRecord);
      })(),
    updateNote: (userId, noteId, revision, title, text) =>
      db.transaction(() => {
        const at = new Date().toISOString();
        if (updateNote.run({ id: noteId, userId, revision, title, text, at }).changes !== 1) return false;
        notesIndex.index(noteId);
        return true;
      })(),
    deleteNote: (userId, noteId) => deleteNote.run(userId, noteId).changes === 1,
    pinNote: (userId, noteId, pinned) => pinNote.run(pinned ? 1 : 0, userId, noteId).changes === 1,
    listArtifactEvents: () =>
      listArtifactEvents.all().flatMap((row) => {
        try {
          return [{ ...row, event: JSON.parse(row.event) as RunEvent }];
        } catch {
          return [];
        }
      }),
    listProjects: () =>
      listProjects.all().map((p) => ({ id: p.id, name: p.name, path: p.path, addedAt: p.added_at })),
    addProject: (p) => insertProject.run({ ...p, workspace: PERSONAL_WORKSPACE }),
    removeProject: (id) => deleteProject.run({ id }),
    insertRun: (run) => insertRun.run({ ...runParams(run), workspace: PERSONAL_WORKSPACE }),
    updateRun: (run) => {
      // The folder moves when the agent does (`cd`); the model and account when the user switches them.
      const {
        engine: _e,
        ownerUserId: _o,
        machineId: _m,
        title: _t,
        createdAt: _c,
        scheduleId: _s,
        unattended: _u,
        ...rest
      } = runParams(run);
      updateRun.run(rest);
    },
    listRuns: (limit, visibleTo, unused) =>
      (unused !== undefined
        ? listRunsApart.all({ user: visibleTo ?? null, limit, unused })
        : visibleTo === undefined
          ? listRuns.all(limit)
          : listVisibleRuns.all(visibleTo, limit)
      ).map(toRunRow),
    runSessions: () => new Set(runSessions.all().map((row) => row.session)),
    getRun: (id) => {
      const record = getRun.get(id);
      return record ? toRunRow(record) : undefined;
    },
    scheduleRun: (scheduleId) => {
      const record = scheduleRun.get(scheduleId);
      return record ? toRunRow(record) : undefined;
    },
    unusedRunsBefore: (before) => unusedRunsBefore.all(before).map((row) => row.id),
    deleteRuns: (ids) =>
      db.transaction(() => {
        for (const id of ids) deleteRun.run(id);
      })(),
    recentFolders: (limit, userId) =>
      (userId === undefined ? recentFolders.all(limit) : recentFoldersOf.all(userId, limit)).map(
        (r) => r.cwd,
      ),
    appendEvent: (runId, stored) =>
      appendEvent.run({ runId, seq: stored.seq, at: stored.at, event: JSON.stringify(stored.event) }),
    listEvents: (runId) =>
      listEvents.all(runId).flatMap((row) => {
        const parsed = RunEvent.safeParse(JSON.parse(row.event));
        return parsed.success ? [{ seq: row.seq, at: row.at, event: parsed.data }] : [];
      }),
    appendRunContext: (runId, entry) => appendContext.run({ runId, payload: JSON.stringify(entry) }),
    listRunContext: (runId) => listContext.all(runId).map((row): unknown => JSON.parse(row.payload)),
    interruptLiveRuns: (at) =>
      db.transaction(() => {
        const ids = busyRuns.all().map((r) => r.id);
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
              detail: "The service stopped during this turn.",
            }),
          });
        }
        return ids;
      })(),
    insertChat: (chat) => insertChat.run({ ...chatParams(chat), workspace: PERSONAL_WORKSPACE }),
    updateChat: (chat) => {
      const { createdAt: _c, ownerUserId: _o, ...rest } = chatParams(chat);
      updateChat.run(rest);
    },
    getChat: (id) => {
      const record = getChat.get(id);
      return record ? toChatRow(record) : undefined;
    },
    listChats: (limit, userId) =>
      (userId === undefined ? listChats.all(limit) : listChatsOf.all(userId, limit)).map(toChatRow),
    listAllChats: (userId) => listAllChats.all(userId).map(toChatRow),
    deleteChat: (id) => {
      deleteChat.run({ id });
      deleteArchives.run({ id });
    },
    putArchive: (id, sessionId, at, messages) => putArchive.run({ id, sessionId, at, messages }),
    getArchive: (id) => getArchive.get(id)?.messages,
    linkChats: (from, to, at) => linkChats.run({ from, to, at }),
    chatLinks: () => chatLinks.all(),
    forkChat: (chat, messages, from, seq, at) =>
      db.transaction(() => {
        insertChat.run({ ...chatParams(chat), workspace: PERSONAL_WORKSPACE });
        for (const message of messages) appendChatMessage.run(chatMessageParams(chat.id, message));
        forkChat.run({ chat: chat.id, from, seq, at });
      })(),
    chatForks: () => chatForks.all(),
    addMemoryChange: (change) =>
      addMemoryChange.run({
        id: change.id,
        userId: change.userId,
        at: change.at,
        action: change.action,
        memoryId: change.memoryId,
        before: change.before ?? null,
        after: change.after ?? null,
      }),
    listMemoryChanges: (userId, limit) =>
      listMemoryChanges.all(userId, limit).map((row) => ({
        id: row.id,
        userId: row.user_id,
        at: row.at,
        action: row.action as StoredMemoryChange["action"],
        memoryId: row.memory_id,
        ...(row.before === null ? {} : { before: row.before }),
        ...(row.after === null ? {} : { after: row.after }),
        undone: row.undone === 1,
      })),
    markMemoryChangeUndone: (userId, id) => {
      undoMemoryChange.run(userId, id);
    },
    clearMemoryChanges: (userId) => {
      clearMemoryChanges.run(userId);
    },
    appendChatMessage: (chatId, message) => appendChatMessage.run(chatMessageParams(chatId, message)),
    setChatMessagePayload: (chatId, seq, payload) =>
      setChatMessagePayload.run({ chatId, seq, payload: JSON.stringify(payload) }),
    listChatMessages: (chatId) => listChatMessages.all(chatId).flatMap(chatMessageOf),
    chatTexts: (chatId, afterSeq) => chatTexts.all(chatId, afterSeq),
    listChatMessagesTail: (chatId, limit) =>
      listChatMessagesTail.all(chatId, limit).reverse().flatMap(chatMessageOf),
    getLayout: (userId) => {
      const row = getUi.get(PERSONAL_WORKSPACE, layoutKey(userId));
      if (!row) return undefined;
      const parsed = Layout.safeParse(JSON.parse(row.value));
      return parsed.success ? parsed.data : undefined;
    },
    setLayout: (userId, layout) =>
      setUi.run({
        workspace: PERSONAL_WORKSPACE,
        key: layoutKey(userId),
        value: JSON.stringify(layout),
        at: new Date().toISOString(),
      }),
    getPreferences: (userId) => {
      const row = getUi.get(PERSONAL_WORKSPACE, preferencesKey(userId));
      if (!row) return undefined;
      const parsed = Preferences.safeParse(JSON.parse(row.value));
      return parsed.success ? parsed.data : undefined;
    },
    setPreferences: (userId, preferences) =>
      setUi.run({
        workspace: PERSONAL_WORKSPACE,
        key: preferencesKey(userId),
        value: JSON.stringify(preferences),
        at: new Date().toISOString(),
      }),
    getUiValue: (key) => {
      const row = getUi.get(PERSONAL_WORKSPACE, key);
      return row ? JSON.parse(row.value) : undefined;
    },
    setUiValue: (key, value) =>
      setUi.run({
        workspace: PERSONAL_WORKSPACE,
        key,
        value: JSON.stringify(value),
        at: new Date().toISOString(),
      }),
    deleteUiValue: (key) => deleteUi.run(PERSONAL_WORKSPACE, key),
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
            userId: r.userId ?? null,
            sessionId: r.sessionId ?? null,
            botId: r.botId ?? null,
            inputTokens: r.inputTokens,
            outputTokens: r.outputTokens,
            cacheReadTokens: r.cacheReadTokens,
            cacheWriteTokens: r.cacheWriteTokens,
            costUsd: r.costUsd ?? null,
            costIsEstimate: r.costIsEstimate ? 1 : 0,
          });
        }
      })(),
    ledgerRows: (from, userId) =>
      ledgerRows.all(from, userId ?? null).map((r) => ({
        hour: r.hour,
        source: r.source,
        ...(r.provider === null ? {} : { provider: r.provider }),
        model: r.model,
        ...(r.account_id === null ? {} : { accountId: r.account_id }),
        ...(r.cwd === null ? {} : { cwd: r.cwd }),
        ...(r.user_id === null ? {} : { userId: r.user_id }),
        ...(r.bot_id === null ? {} : { botId: r.bot_id }),
        ...(r.session_id === null ? {} : { sessionId: r.session_id }),
        calls: r.calls,
        inputTokens: r.input,
        outputTokens: r.output,
        cacheReadTokens: r.cache_read,
        cacheWriteTokens: r.cache_write,
        billedUsd: r.billed,
        estimatedUsd: r.estimated,
        unpricedCalls: r.unpriced,
      })),
    ownCallsSince: (from) =>
      ownCallsSince.all(from).map((r) => ({
        id: r.id,
        sessionId: r.session_id,
        at: r.at,
        ...(r.provider === null ? {} : { provider: r.provider }),
        model: r.model,
        ...(r.cwd === null ? {} : { cwd: r.cwd }),
        inputTokens: r.input_tokens,
        outputTokens: r.output_tokens,
        cacheReadTokens: r.cache_read_tokens,
        cacheWriteTokens: r.cache_write_tokens,
      })),
    daySpend: (day) => {
      const byProvider = new Map<string, number>();
      const byAccount = new Map<string, number>();
      const byUser = new Map<string, number>();
      const estimatedByUser = new Map<string, number>();
      const add = (map: Map<string, number>, key: string, usd: number) =>
        map.set(key, (map.get(key) ?? 0) + usd);
      let total = 0;
      let estimated = 0;
      for (const row of daySpend.all(day)) {
        total += row.billed;
        estimated += row.estimated;
        if (row.provider !== null) add(byProvider, row.provider, row.billed);
        if (row.account_id !== null) add(byAccount, row.account_id, row.billed);
        add(byUser, row.user, row.billed);
        add(estimatedByUser, row.user, row.estimated);
      }
      return { total, byProvider, byAccount, byUser, estimated, estimatedByUser };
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
        ownerUserId: row.ownerUserId,
        scheduleId: row.scheduleId ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }),
    removeTask: (id) => deleteTask.run({ id }),
    removeTasks: (ids) =>
      db.transaction(() => {
        for (const id of ids) deleteTask.run({ id });
      })(),
    linkTaskRun: (taskId, runId, startedAt, quiet = false) =>
      linkTaskRun.run({ taskId, runId, startedAt, quiet: quiet ? 1 : 0 }),
    listTaskRuns: () =>
      listTaskRuns.all().map((r) => ({
        taskId: r.task_id,
        runId: r.run_id,
        startedAt: r.started_at,
        quiet: r.quiet === 1,
        status: r.status,
        costUsd: r.cost_usd,
        costIsEstimate: r.cost_is_estimate === 1,
      })),
    taskForRun: (runId) => taskForRun.get(runId)?.task_id,
    isQuietTaskRun: (runId) => taskForRun.get(runId)?.quiet === 1,
    addInboxItem: (item, userId, waitingOn) =>
      db.transaction(() => {
        const { readAt: _r, archivedAt: _a, ...stored } = item;
        addInboxItem.run({
          id: item.id,
          workspace: PERSONAL_WORKSPACE,
          userId,
          at: item.at,
          item: JSON.stringify(stored),
          waitingOn: waitingOn ?? null,
        });
        pruneInbox.run({ keep: ARCHIVED_INBOX_KEPT });
      })(),
    listInbox: (userId, open, archived) => [
      ...openInbox.all(userId, open).flatMap(toInboxItem),
      ...archivedInbox.all(userId, archived).flatMap(toInboxItem),
    ],
    countUnreadInbox: (userId) => unreadInbox.get(userId)?.count ?? 0,
    inboxItemsOf: (userId, ids) => inboxItemsOf.all(userId, JSON.stringify(ids)).map((r) => r.id),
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
        userId: r.user_id,
        name: r.name,
        tokenHash: r.token_hash,
        pairedAt: r.paired_at,
        ...(r.last_seen_at ? { lastSeenAt: r.last_seen_at } : {}),
      })),
    addDevice: (device) =>
      addDevice.run({
        id: device.id,
        workspace: PERSONAL_WORKSPACE,
        userId: device.userId,
        name: device.name,
        tokenHash: device.tokenHash,
        pairedAt: device.pairedAt,
      }),
    removeDevice: (id) => removeDevice.run(id).changes > 0,
    setDeviceSeen: (id, at) => setDeviceSeen.run({ id, at }),
    listUsers: () =>
      listUsers.all().map((u) => ({ id: u.id, name: u.name, role: u.role, createdAt: u.created_at })),
    addUser: (user) =>
      addUser.run({
        id: user.id,
        workspace: PERSONAL_WORKSPACE,
        name: user.name,
        role: user.role,
        createdAt: user.createdAt,
      }),
    setUserRole: (id, role) => setUserRole.run({ id, role }),
    removeUser: (id) =>
      db.transaction(() => {
        const devices = userDevices.all(id).map((d) => d.id);
        for (const query of removeUserRows) query.run({ id });
        return devices;
      })(),
    sharedAccounts: () => new Set(sharedAccounts.all().map((a) => a.id)),
    setAccountShared: (id, shared) => setAccountShared.run({ id, shared: shared ? 1 : 0 }).changes === 1,
    listWorkers: () => listWorkers.all().map(toWorkerRow),
    addWorker: (worker) =>
      addWorker.run({
        id: worker.id,
        workspace: PERSONAL_WORKSPACE,
        name: worker.name,
        tokenHash: worker.tokenHash,
        pairedAt: worker.pairedAt,
      }),
    removeWorker: (id) => removeWorker.run(id).changes > 0,
    setWorkerSeen: (id, at, info) => {
      if (info === undefined) setWorkerSeen.run({ id, at });
      else setWorkerInfo.run({ id, at, info: JSON.stringify(info) });
    },
    setWorkerConsult: (id, projectIds) => setWorkerConsult.run({ id, projects: JSON.stringify(projectIds) }),
    setWorkerTasks: (id, projectIds) => setWorkerTasks.run({ id, projects: JSON.stringify(projectIds) }),
    listEspDevices: () => listEspDevices.all().map(toEspDeviceRow),
    saveEspDevice: (device) =>
      saveEspDevice.run({
        id: device.id,
        workspace: PERSONAL_WORKSPACE,
        label: device.label,
        aliases: JSON.stringify(device.aliases),
        createdAt: device.createdAt,
        lastSeenAt: device.lastSeenAt ?? null,
        online: device.online ? 1 : 0,
        info: device.info === undefined ? null : JSON.stringify(device.info),
        chatId: device.chatId ?? null,
        topics: JSON.stringify(device.topics),
      }),
    removeEspDevice: (id) => removeEspDevice.run(id).changes > 0,
    addDeviceEvent: (record) =>
      db.transaction(() => {
        addDeviceEvent.run({ deviceId: record.deviceId, at: record.at, record: JSON.stringify(record) });
        trimDeviceEvents.run({ deviceId: record.deviceId, kept: DEVICE_EVENTS_KEPT });
      })(),
    listDeviceEvents: (deviceId, limit, since = "") =>
      listDeviceEvents.all(deviceId, since, limit).map((r) => DeviceEventRecord.parse(JSON.parse(r.record))),
    listDeviceActivity: (deviceId, since) =>
      listDeviceActivity.all(deviceId, since).map((r) => JSON.parse(r.record) as DeviceEventRecord),
    listSites: () =>
      listSites
        .all()
        .map((r) => Site.parse(JSON.parse(r.site)))
        .sort((a, b) => a.name.localeCompare(b.name)),
    saveSite: (site) => saveSite.run({ id: site.id, site: JSON.stringify(site) }),
    removeSite: (id) => removeSite.run(id).changes > 0,
    listBoxProfiles: () => listBoxProfiles.all().map((r) => BoxProfile.parse(JSON.parse(r.profile))),
    saveBoxProfile: (profile) =>
      saveBoxProfile.run({ deviceId: profile.deviceId, profile: JSON.stringify(profile) }),
    removeBoxProfile: (deviceId) => {
      removeBoxProfile.run(deviceId);
    },
    listMaintenance: (now) => listMaintenance.all(now).map((r) => Maintenance.parse(JSON.parse(r.entry))),
    saveMaintenance: (entry) =>
      saveMaintenance.run({ id: entry.id, entry: JSON.stringify(entry), until: entry.until }),
    removeMaintenance: (id) => removeMaintenance.run(id).changes > 0,
    listIncidents: (since) => listIncidents.all(since).map((r) => Incident.parse(JSON.parse(r.incident))),
    getIncident: (id) => {
      const row = getIncident.get(id);
      return row ? Incident.parse(JSON.parse(row.incident)) : undefined;
    },
    saveIncident: (incident) =>
      saveIncident.run({
        id: incident.id,
        incident: JSON.stringify(incident),
        status: incident.status,
        updatedAt: incident.updatedAt,
      }),
    getFieldSettings: () => {
      const row = getFieldSettings.get();
      return row ? FieldSettings.partial().parse(JSON.parse(row.settings)) : undefined;
    },
    saveFieldSettings: (settings) => saveFieldSettings.run({ settings: JSON.stringify(settings) }),
    listWorkOrders: (since) =>
      listWorkOrders.all(since).map((r) => WorkOrder.parse(JSON.parse(r.work_order))),
    getWorkOrder: (id) => {
      const row = getWorkOrder.get(id);
      return row ? WorkOrder.parse(JSON.parse(row.work_order)) : undefined;
    },
    saveWorkOrder: (order) =>
      saveWorkOrder.run({
        id: order.id,
        order: JSON.stringify(order),
        status: order.status,
        updatedAt: order.updatedAt,
      }),
    listNotices: (since) => listNotices.all(since).map((r) => CustomerNotice.parse(JSON.parse(r.notice))),
    getNotice: (id) => {
      const row = getNotice.get(id);
      return row ? CustomerNotice.parse(JSON.parse(row.notice)) : undefined;
    },
    saveNotice: (notice) =>
      saveNotice.run({
        id: notice.id,
        notice: JSON.stringify(notice),
        status: notice.status,
        updatedAt: notice.decidedAt ?? notice.createdAt,
      }),
    listStock: () =>
      listStock
        .all()
        .map((r) => StockItem.parse(JSON.parse(r.item)))
        .sort((a, b) => a.name.localeCompare(b.name)),
    saveStock: (item) => saveStock.run({ id: item.id, item: JSON.stringify(item) }),
    removeStock: (id) => removeStock.run(id).changes > 0,
    getEngineeringSettings: () => {
      const row = getEngineeringSettings.get();
      return row ? EngineeringSettings.partial().parse(JSON.parse(row.settings)) : undefined;
    },
    saveEngineeringSettings: (settings) =>
      saveEngineeringSettings.run({ settings: JSON.stringify(settings) }),
    getGithubState: (key) => getGithubState.get(key)?.value,
    setGithubState: (key, value) => {
      setGithubState.run({ key, value });
    },
    getReachSettings: () => {
      const row = getReachSettings.get();
      return row ? ReachSettings.partial().parse(JSON.parse(row.settings)) : undefined;
    },
    saveReachSettings: (settings) => saveReachSettings.run({ settings: JSON.stringify(settings) }),
    listReports: (limit) => listReports.all(limit).map((r) => Report.parse(JSON.parse(r.report))),
    getReport: (id) => {
      const row = getReport.get(id);
      return row ? Report.parse(JSON.parse(row.report)) : undefined;
    },
    latestReport: (kind) => {
      const row = latestReport.get(kind);
      return row ? Report.parse(JSON.parse(row.report)) : undefined;
    },
    saveReport: (report) =>
      saveReport.run({
        id: report.id,
        kind: report.kind,
        report: JSON.stringify(report),
        createdAt: report.createdAt,
      }),
    listEscalations: () => listEscalations.all().map((r) => Escalation.parse(JSON.parse(r.escalation))),
    saveEscalation: (escalation) =>
      saveEscalation.run({ id: escalation.incidentId, escalation: JSON.stringify(escalation) }),
    removeEscalation: (incidentId) => {
      removeEscalation.run(incidentId);
    },
    getInfraSettings: () => {
      const row = getInfraSettings.get();
      return row ? InfraSettings.partial().parse(JSON.parse(row.settings)) : undefined;
    },
    saveInfraSettings: (settings) => saveInfraSettings.run({ settings: JSON.stringify(settings) }),
    addBoxSnapshot: (snapshot) =>
      db.transaction(() => {
        addBoxSnapshot.run({
          id: snapshot.id,
          deviceId: snapshot.deviceId,
          at: snapshot.at,
          snapshot: JSON.stringify(snapshot),
        });
        trimBoxSnapshots.run({ deviceId: snapshot.deviceId, kept: BOX_SNAPSHOTS_KEPT });
      })(),
    listBoxSnapshots: (deviceId, limit) =>
      listBoxSnapshots.all(deviceId, limit).map((r) => BoxSnapshot.parse(JSON.parse(r.snapshot))),
    listRollouts: (since) => listRollouts.all(since).map((r) => Rollout.parse(JSON.parse(r.rollout))),
    saveRollout: (rollout) =>
      saveRollout.run({
        id: rollout.id,
        rollout: JSON.stringify(rollout),
        status: rollout.status,
        updatedAt: rollout.updatedAt,
      }),
    listBots: () =>
      listBots.all().map(
        (r): BotRow => ({
          bot: Bot.parse(JSON.parse(r.bot)),
          ...(r.chat_id === null ? {} : { chatId: r.chat_id }),
        }),
      ),
    saveBot: (row) =>
      saveBot.run({
        id: row.bot.id,
        bot: JSON.stringify(row.bot),
        chatId: row.chatId ?? null,
        updatedAt: row.bot.updatedAt,
      }),
    removeBot: (id) =>
      db.transaction(() => {
        removeBotLessons.run(id);
        removeBotSkills.run(id);
        return removeBot.run(id).changes > 0;
      })(),
    listBotLessons: (botId) => listBotLessons.all(botId),
    addBotLesson: (botId, lesson) => addBotLesson.run({ ...lesson, botId }),
    removeBotLesson: (botId, lessonId) => removeBotLesson.run(botId, lessonId).changes > 0,
    listBotSkillStats: (botId) => listBotSkills.all(botId),
    countBotSkill: (botId, name, worked) => countBotSkill.run({ botId, name, worked: worked ? 1 : 0 }),
    listMailAccounts: () =>
      listMailAccounts.all().flatMap(({ account }) => {
        const parsed = MailAccountView.safeParse(JSON.parse(account));
        return parsed.success ? [parsed.data] : [];
      }),
    saveMailAccount: (account) => saveMailAccount.run({ id: account.id, account: JSON.stringify(account) }),
    removeMailAccount: (id) => removeMailAccount.run(id).changes > 0,
    listDeviceAgents: () =>
      listDeviceAgents.all().map(
        (r): DeviceAgentRow => ({
          deviceId: r.device_id,
          enabled: r.enabled === 1,
          paused: r.paused === 1,
          ...(r.goal === null ? {} : { goal: r.goal }),
          ...(r.goal_state === "active" || r.goal_state === "done" ? { goalState: r.goal_state } : {}),
          ...(r.goal_summary === null ? {} : { goalSummary: r.goal_summary }),
          ...(r.interval_minutes === null ? {} : { intervalMinutes: r.interval_minutes }),
          updatedAt: r.updated_at,
        }),
      ),
    saveDeviceAgent: (agent) =>
      saveDeviceAgent.run({
        deviceId: agent.deviceId,
        enabled: agent.enabled ? 1 : 0,
        paused: agent.paused ? 1 : 0,
        goal: agent.goal ?? null,
        goalState: agent.goalState ?? null,
        goalSummary: agent.goalSummary ?? null,
        intervalMinutes: agent.intervalMinutes ?? null,
        updatedAt: agent.updatedAt,
      }),
    getDeviceNotes: (deviceId, revision) =>
      (revision === undefined ? latestDeviceNotes.get(deviceId) : deviceNotesAt.get(deviceId, revision)) ??
      undefined,
    listDeviceNoteVersions: (deviceId) => deviceNoteVersions.all(deviceId),
    addDeviceNotes: (deviceId, text, at) =>
      db.transaction(() => {
        const revision = (latestDeviceNotes.get(deviceId)?.revision ?? 0) + 1;
        insertDeviceNotes.run({ deviceId, revision, text, at });
        trimDeviceNotes.run({ deviceId, below: revision - DEVICE_NOTE_VERSIONS });
        return revision;
      })(),
    listProtocolCards: (deviceId) =>
      listProtocolCards.all(deviceId).flatMap(({ card }) => {
        const parsed = ProtocolCard.safeParse(JSON.parse(card));
        return parsed.success ? [parsed.data] : [];
      }),
    saveProtocolCard: (card) =>
      saveProtocolCard.run({
        id: card.id,
        deviceId: card.deviceId,
        card: JSON.stringify(card),
        updatedAt: card.updatedAt,
      }),
    removeDeviceAgentData: (deviceId) =>
      db.transaction(() => {
        for (const query of removeDeviceAgentData) query.run({ deviceId });
      })(),
    listJiraLinks: () => listJiraLinks.all().flatMap(toJiraLinkRow),
    getJiraLink: (taskId) => {
      const record = getJiraLink.get(taskId);
      return record ? toJiraLinkRow(record)[0] : undefined;
    },
    saveJiraLink: (row) =>
      db.transaction(() => {
        deleteJiraLinkOfIssue.run({ issueId: row.issueId, taskId: row.taskId });
        saveJiraLink.run({ taskId: row.taskId, issueId: row.issueId, link: JSON.stringify(row.jira) });
      })(),
    listJiraAssignments: () => listJiraAssignments.all().map(toJiraAssignment),
    getJiraAssignment: (taskId) => {
      const record = getJiraAssignment.get(taskId);
      return record ? toJiraAssignment(record) : undefined;
    },
    saveJiraAssignment: (row) => {
      if (row.repo === undefined && row.agent === undefined) {
        deleteJiraAssignment.run(row.taskId);
        return;
      }
      saveJiraAssignment.run({
        taskId: row.taskId,
        repo: row.repo ?? null,
        kind: row.agent?.kind ?? null,
        agentId: row.agent?.id ?? null,
        handedAt: row.agent?.handedAt ?? null,
      });
    },
    accounts,
    backup: (path) => {
      db.run("VACUUM INTO ?", [path]);
    },
    close: () => db.close(),
  };
}

/** One prompt or answer of the owner's runs and chats; `text` is cut to `DAY_TEXT_CHARS`. */
export interface DayMessageRow {
  source: "chat" | "run";
  id: string;
  title: string;
  cwd: string | null;
  at: string;
  role: "user" | "assistant";
  text: string;
}

/** One agent's message to another, from the sender's conversation. */
export interface DayAgentMessageRow {
  source: "chat" | "run";
  id: string;
  title: string;
  cwd: string | null;
  at: string;
  peer: string;
  text: string;
}

/**
 * A write to Jira through Vidar. comment: a comment posted · move: a transition made · assign: the assignee
 * changed · edit: fields changed. `by` is "you" or "agent"; an agent's names its conversation and call.
 */
export interface JiraActivity {
  at: string;
  key: string;
  kind: "comment" | "move" | "assign" | "edit";
  text: string;
  by: "you" | "agent";
  chatId?: string;
  runId?: string;
  callId?: string;
  /** How to take it back, `JiraUndo` in `jira.ts`; absent when Vidar cannot. */
  undo?: unknown;
}

/** A stored write with its id and whether it was taken back. */
export interface JiraActivityRow extends JiraActivity {
  id: number;
  undoneAt?: string;
}

/** What the Today page stores besides summaries: its settings, the last automatic day, the lead's open asks. */
export interface TodayState {
  autoOn?: boolean;
  autoTime?: string;
  morningInclude?: boolean;
  /** The local day today's summary was last made by itself. */
  lastAuto?: string;
  /** Days the lead was asked to write, with when it was asked. */
  pending?: Record<string, string>;
}

/** How much of one message's text a day's query reads. */
export const DAY_TEXT_CHARS = 2_000;

/** A local day's records, read by time range (`from` inclusive, `to` exclusive, ISO). */
export interface DayStore {
  /** The owner's prompts and answers in runs and chats, newest `limit`, oldest first. */
  messages(from: string, to: string, limit: number): DayMessageRow[];
  /** Agents' messages to each other (each once, from its sender), newest `limit`, oldest first. */
  agentMessages(from: string, to: string, limit: number): DayAgentMessageRow[];
  /** Folders the ledger saw model calls in on `day`. */
  usageFolders(day: string): string[];
  /** Every box's events but heartbeats and samples, newest `limit`, oldest first. */
  deviceEvents(from: string, to: string, limit: number): DeviceEventRecord[];
  reports(from: string, to: string): Report[];
  /** Stores a write; returns its id. */
  addJiraActivity(entry: JiraActivity): number;
  /** The writes of a time range that were not taken back, oldest first. */
  jiraActivity(from: string, to: string): JiraActivity[];
  /** An issue's writes, newest first. */
  jiraActions(key: string, limit: number): JiraActivityRow[];
  jiraAction(id: number): JiraActivityRow | undefined;
  /** The write an agent's tool call made in a chat or run. */
  jiraActionOfCall(
    callId: string,
    conversation: { chatId: string } | { runId: string },
  ): JiraActivityRow | undefined;
  markJiraUndone(id: number, at: string): void;
  summary(day: string): { day: string; text: string; madeAt: string; by: string } | undefined;
  saveSummary(summary: { day: string; text: string; madeAt: string; by: string }): void;
  /** Days with a summary, newest first. */
  summaryDays(limit: number): string[];
  state(): TodayState;
  saveState(state: TodayState): void;
}

export function dayStore(db: Database): DayStore {
  type Range = { from: string; to: string; limit: number };
  const messages = db.query<DayMessageRow, Range>(
    `SELECT * FROM (
       SELECT 'chat' AS source, c.id AS id, c.title AS title, c.cwd AS cwd, m.at AS at, m.role AS role,
              substr(m.text, 1, ${DAY_TEXT_CHARS}) AS text
         FROM chats c JOIN chat_messages m ON m.chat_id = c.id
        WHERE c.owner_user_id = 'owner' AND c.updated_at >= $from AND m.at >= $from AND m.at < $to
          AND m.role IN ('user', 'assistant') AND m.text <> ''
       UNION ALL
       SELECT 'run', r.id, r.title, r.cwd, e.at, json_extract(e.event, '$.role'),
              substr(json_extract(e.event, '$.text'), 1, ${DAY_TEXT_CHARS})
         FROM runs r JOIN run_events e ON e.run_id = r.id
        WHERE r.owner_user_id = 'owner' AND r.updated_at >= $from AND e.at >= $from AND e.at < $to
          AND e.event LIKE '{"kind":"message"%'
       ORDER BY at DESC LIMIT $limit
     ) ORDER BY at`,
  );
  const agentMessages = db.query<DayAgentMessageRow, Range>(
    `SELECT * FROM (
       SELECT 'chat' AS source, c.id AS id, c.title AS title, c.cwd AS cwd, m.at AS at,
              json_extract(m.event, '$.peer.title') AS peer,
              substr(json_extract(m.event, '$.text'), 1, ${DAY_TEXT_CHARS}) AS text
         FROM chats c JOIN chat_messages m ON m.chat_id = c.id
        WHERE c.owner_user_id = 'owner' AND c.updated_at >= $from AND m.at >= $from AND m.at < $to
          AND m.event LIKE '{"kind":"agent_message"%' AND json_extract(m.event, '$.direction') = 'out'
       UNION ALL
       SELECT 'run', r.id, r.title, r.cwd, e.at, json_extract(e.event, '$.peer.title'),
              substr(json_extract(e.event, '$.text'), 1, ${DAY_TEXT_CHARS})
         FROM runs r JOIN run_events e ON e.run_id = r.id
        WHERE r.owner_user_id = 'owner' AND r.updated_at >= $from AND e.at >= $from AND e.at < $to
          AND e.event LIKE '{"kind":"agent_message"%' AND json_extract(e.event, '$.direction') = 'out'
       ORDER BY at DESC LIMIT $limit
     ) ORDER BY at`,
  );
  const usageFolders = db.query<{ cwd: string }, [string]>(
    "SELECT DISTINCT cwd FROM usage WHERE day = ? AND cwd IS NOT NULL AND cwd <> ''",
  );
  const deviceEvents = db.query<{ record: string }, Range>(
    `SELECT record FROM (
       SELECT record, at FROM device_events
        WHERE at >= $from AND at < $to AND json_extract(record, '$.kind') = 'event'
          AND json_extract(record, '$.name') <> 'heartbeat'
        ORDER BY at DESC LIMIT $limit
     ) ORDER BY at`,
  );
  const reports = db.query<{ report: string }, [string, string]>(
    "SELECT report FROM reports WHERE created_at >= ? AND created_at < ? ORDER BY created_at",
  );
  const addJiraActivity = db.query<{ id: number }, Record<string, string | null>>(
    `INSERT INTO jira_activity (at, key, kind, text, by, chat_id, run_id, call_id, undo)
     VALUES ($at, $key, $kind, $text, $by, $chatId, $runId, $callId, $undo) RETURNING id`,
  );
  const jiraActivity = db.query<JiraActivity, [string, string]>(
    "SELECT at, key, kind, text, by FROM jira_activity WHERE at >= ? AND at < ? AND undone_at IS NULL ORDER BY at, id",
  );
  type ActionRow = {
    id: number;
    at: string;
    key: string;
    kind: JiraActivity["kind"];
    text: string;
    by: JiraActivity["by"];
    chat_id: string | null;
    run_id: string | null;
    call_id: string | null;
    undo: string | null;
    undone_at: string | null;
  };
  const jiraActions = db.query<ActionRow, [string, number]>(
    "SELECT * FROM jira_activity WHERE key = ? ORDER BY id DESC LIMIT ?",
  );
  const jiraAction = db.query<ActionRow, [number]>("SELECT * FROM jira_activity WHERE id = ?");
  const jiraActionOfChatCall = db.query<ActionRow, [string, string]>(
    "SELECT * FROM jira_activity WHERE call_id = ? AND chat_id = ? ORDER BY id DESC LIMIT 1",
  );
  const jiraActionOfRunCall = db.query<ActionRow, [string, string]>(
    "SELECT * FROM jira_activity WHERE call_id = ? AND run_id = ? ORDER BY id DESC LIMIT 1",
  );
  const markJiraUndone = db.query("UPDATE jira_activity SET undone_at = ? WHERE id = ?");
  const action = (row: ActionRow | null): JiraActivityRow | undefined =>
    row
      ? {
          id: row.id,
          at: row.at,
          key: row.key,
          kind: row.kind,
          text: row.text,
          by: row.by,
          ...(row.chat_id === null ? {} : { chatId: row.chat_id }),
          ...(row.run_id === null ? {} : { runId: row.run_id }),
          ...(row.call_id === null ? {} : { callId: row.call_id }),
          ...(row.undo === null ? {} : { undo: JSON.parse(row.undo) as unknown }),
          ...(row.undone_at === null ? {} : { undoneAt: row.undone_at }),
        }
      : undefined;
  const summary = db.query<{ day: string; text: string; made_at: string; by: string }, [string]>(
    "SELECT day, text, made_at, by FROM day_summaries WHERE day = ?",
  );
  const saveSummary = db.query(
    `INSERT INTO day_summaries (day, text, made_at, by) VALUES ($day, $text, $madeAt, $by)
     ON CONFLICT(day) DO UPDATE SET text = excluded.text, made_at = excluded.made_at, by = excluded.by`,
  );
  const summaryDays = db.query<{ day: string }, [number]>(
    "SELECT day FROM day_summaries ORDER BY day DESC LIMIT ?",
  );
  const state = db.query<{ settings: string }, []>("SELECT settings FROM today_settings WHERE id = 1");
  const saveState = db.query(
    "INSERT INTO today_settings (id, settings) VALUES (1, $settings) ON CONFLICT(id) DO UPDATE SET settings = $settings",
  );
  return {
    messages: (from, to, limit) => messages.all({ from, to, limit }),
    agentMessages: (from, to, limit) => agentMessages.all({ from, to, limit }),
    usageFolders: (day) => usageFolders.all(day).map((row) => row.cwd),
    deviceEvents: (from, to, limit) =>
      deviceEvents.all({ from, to, limit }).map((row) => DeviceEventRecord.parse(JSON.parse(row.record))),
    reports: (from, to) => reports.all(from, to).map((row) => Report.parse(JSON.parse(row.report))),
    addJiraActivity: (entry) => {
      const added = addJiraActivity.get({
        at: entry.at,
        key: entry.key,
        kind: entry.kind,
        text: entry.text,
        by: entry.by,
        chatId: entry.chatId ?? null,
        runId: entry.runId ?? null,
        callId: entry.callId ?? null,
        undo: entry.undo === undefined ? null : JSON.stringify(entry.undo),
      });
      if (!added) throw new Error("The Jira write was not stored.");
      return added.id;
    },
    jiraActivity: (from, to) => jiraActivity.all(from, to),
    jiraActions: (key, limit) => jiraActions.all(key, limit).flatMap((row) => action(row) ?? []),
    jiraAction: (id) => action(jiraAction.get(id)),
    jiraActionOfCall: (callId, conversation) =>
      action(
        "chatId" in conversation
          ? jiraActionOfChatCall.get(callId, conversation.chatId)
          : jiraActionOfRunCall.get(callId, conversation.runId),
      ),
    markJiraUndone: (id, at) => {
      markJiraUndone.run(at, id);
    },
    summary: (day) => {
      const row = summary.get(day);
      return row ? { day: row.day, text: row.text, madeAt: row.made_at, by: row.by } : undefined;
    },
    saveSummary: (s) => saveSummary.run({ day: s.day, text: s.text, madeAt: s.madeAt, by: s.by }),
    summaryDays: (limit) => summaryDays.all(limit).map((row) => row.day),
    state: () => {
      const row = state.get();
      return row ? (JSON.parse(row.settings) as TodayState) : {};
    },
    saveState: (next) => saveState.run({ settings: JSON.stringify(next) }),
  };
}
