# What happened to my data when cockpit became Vidar?

Nothing was lost; it moved. The product was called `cockpit` while it had no final name, and that word was
written into folders, file names, the credential store and the database. When it became Vidar (ADR 0030),
each of those places learned to find the old thing and carry it over once.

## The service, on its first start as Vidar

```ts
// apps/service/src/main.ts
const { dir: dataDir, db: dbPath, moved } = prepareDataDir();
```

`prepareDataDir` (`apps/service/src/paths.ts`) looks for the new data folder (`%LOCALAPPDATA%\vidar` on
Windows). If it is not there but the old `cockpit` folder is, it renames the folder, then renames
`cockpit.db` to `vidar.db` (with the `-wal` and `-shm` files SQLite keeps beside it). A rename is not a copy:
there is still one database, now under the new name. The log line `moved from the cockpit days: …` says what
happened.

One case cannot move at once: the old Windows sign-in launcher writes the service's output into
`service.log` in the old folder, so the file is open while the service starts and Windows refuses to rename
the folder. Then the service keeps the old folder and asks you to run `bun run service:autostart install`;
the next start moves it.

## Inside the database

Runs remember which engine ran them, and the ledger remembers who spent the tokens. Both said `cockpit`.
Schema 45 rewrites them to `vidar`, and does the same where a task, schedule or setting stores an engine as
JSON (`"engine":"cockpit"`). It runs once, like every migration, inside a transaction.

## Your API keys and logins

They live in the OS credential store under a service name, which was `cockpit`. `migratingSecretStore`
(`packages/llm/src/secrets.ts`) asks under `vidar` first. The first time a key is only under `cockpit`, it is
written under `vidar` and then removed from `cockpit`, so it is never in two places for long.

## The rest

- `VIDAR_PORT` and the other `VIDAR_*` settings fall back to their `COCKPIT_*` names.
- Agent profiles in `.cockpit/agents` still load; one with the same name in `.vidar/agents` wins.
- A phone paired before keeps its old cookie, which is still accepted.
- The desktop app renames its WebView folder (`dev.emirfs.cockpit` to `dev.emirfs.vidar`) before its window
  opens, and the page copies `cockpit.*` settings to `vidar.*`, so language, sidebar and notification choices
  stay.
