import { Database } from "bun:sqlite";
import type { Account, AccountMetaStore, RotationMode } from "@cockpit/llm";
import {
  type EngineId,
  FINAL_STATUSES,
  type Project,
  RunEvent,
  type RunStatus,
  type StoredRunEvent,
} from "@cockpit/protocol";

/**
 * Ordered schema migrations. Index + 1 is the schema version the migration produces.
 * Append only: never edit a migration that has shipped.
 */
const MIGRATIONS: readonly string[] = [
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
];

/** The workspace every v1 record belongs to. */
export const PERSONAL_WORKSPACE = "personal";

export interface RunRow {
  id: string;
  projectId: string;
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

interface RunRecord {
  id: string;
  project_id: string;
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
  projectId: r.project_id,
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
  appendEvent(runId: string, stored: StoredRunEvent): void;
  listEvents(runId: string): StoredRunEvent[];
  /**
   * Marks runs that were live when the service last stopped as `interrupted`: their engine
   * processes died with it. Returns the ids it changed.
   */
  interruptLiveRuns(at: string): string[];
  /** Account metadata for packages/llm; never holds secrets. */
  readonly accounts: AccountMetaStore;
  close(): void;
}

/** Opens (or creates) the database at `path` and brings its schema up to date. `":memory:"` is for tests. */
export function openDatabase(path: string): ServiceDatabase {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");

  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  if (current > MIGRATIONS.length) {
    db.close();
    throw new Error(
      `Database schema v${current} is newer than this service (v${MIGRATIONS.length}). Update cockpit.`,
    );
  }
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.transaction(() => {
      db.run(MIGRATIONS[version] as string);
      db.run(`PRAGMA user_version = ${version + 1}`);
    })();
  }

  const countWorkspaces = db.query<{ count: number }, []>("SELECT count(*) AS count FROM workspaces");
  const listProjects = db.query<{ id: string; name: string; path: string; added_at: string }, []>(
    "SELECT id, name, path, added_at FROM projects ORDER BY name COLLATE NOCASE",
  );
  const insertProject = db.query(
    "INSERT INTO projects (id, workspace_id, name, path, added_at) VALUES ($id, $workspace, $name, $path, $addedAt)",
  );
  const deleteProject = db.query("DELETE FROM projects WHERE id = $id");
  const insertRun = db.query(
    `INSERT INTO runs (id, project_id, engine, title, status, model, created_at, updated_at, input_tokens, output_tokens, cost_usd, cost_is_estimate)
     VALUES ($id, $projectId, $engine, $title, $status, $model, $createdAt, $updatedAt, $inputTokens, $outputTokens, $costUsd, $costIsEstimate)`,
  );
  const updateRun = db.query(
    `UPDATE runs SET status = $status, model = $model, updated_at = $updatedAt, input_tokens = $inputTokens,
       output_tokens = $outputTokens, cost_usd = $costUsd, cost_is_estimate = $costIsEstimate WHERE id = $id`,
  );
  const listRuns = db.query<RunRecord, [number]>("SELECT * FROM runs ORDER BY created_at DESC LIMIT ?");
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

  const runParams = (run: RunRow) => ({
    ...run,
    model: run.model ?? null,
    costIsEstimate: run.costIsEstimate ? 1 : 0,
  });

  return {
    schemaVersion: MIGRATIONS.length,
    countWorkspaces: () => countWorkspaces.get()?.count ?? 0,
    listProjects: () =>
      listProjects.all().map((p) => ({ id: p.id, name: p.name, path: p.path, addedAt: p.added_at })),
    addProject: (p) => insertProject.run({ ...p, workspace: PERSONAL_WORKSPACE }),
    removeProject: (id) => deleteProject.run({ id }),
    insertRun: (run) => insertRun.run(runParams(run)),
    updateRun: (run) => {
      const { projectId: _p, engine: _e, title: _t, createdAt: _c, ...rest } = runParams(run);
      updateRun.run(rest);
    },
    listRuns: (limit) => listRuns.all(limit).map(toRunRow),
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
    accounts,
    close: () => db.close(),
  };
}
