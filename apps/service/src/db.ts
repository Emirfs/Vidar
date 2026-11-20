import { Database } from "bun:sqlite";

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
];

export interface ServiceDatabase {
  readonly schemaVersion: number;
  countWorkspaces(): number;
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
  return {
    schemaVersion: MIGRATIONS.length,
    countWorkspaces: () => countWorkspaces.get()?.count ?? 0,
    close: () => db.close(),
  };
}
