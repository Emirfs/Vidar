# What is a service?

A **service** is a program that starts, then waits. It has no window. It sits in the background and
does work when something asks it to, or when a timer goes off.

cockpit has one: `apps/service`. Everything else (the desktop window, later the phone and Telegram)
is a **client** that talks to it. This split is ADR 0001.

## Why not put everything in the desktop app?
Because a window can close. If the agents lived inside the window, closing it would kill them. A
service keeps running, so:

- a run keeps going when you close the window,
- an autopilot can fire at 03:00,
- Telegram can reach it while the laptop lid is closed (once it runs as a background service).

## What ours does today
```ts
// apps/service/src/main.ts, shortened
const db = openDatabase(join(dataDir, "cockpit.db")); // its memory: one SQLite file
const service = startService({ port: 7420, db, version }); // it starts listening
```

- **It listens on one address**, `ws://127.0.0.1:7420`. `127.0.0.1` means "this computer only": no other machine on the network can connect. That matters because the service will control agents that can run commands.
- **It keeps its state in a file**: `cockpit.db` under `%LOCALAPPDATA%\cockpit` on Windows. Close everything, start again, and the data is still there.
- **It upgrades its own database.** `db.ts` holds a numbered list of changes (migrations). On start, it applies the ones this file has not seen yet. If the file comes from a *newer* cockpit, it refuses to touch it instead of guessing.

## Try it
```sh
bun run dev:service   # starts the service, restarts it when you edit its code
```
Then open the desktop app. Stop the service with Ctrl+C and the app says "Unreachable"; start it
again and the app reconnects on its own.
