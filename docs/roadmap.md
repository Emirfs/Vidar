# Roadmap

A phase closes when its exit criterion has been demonstrated. Only the current phase is worked on.

| Phase                           | Content                                                                                              | Exit criterion                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **F0 Foundation**               | Monorepo, service, SQLite, WebSocket, UI shell, design system, spikes                                | The desktop UI connects to the service and shows live data; spike findings are recorded       |
| F1 Runs                         | Claude Code and omp engine adapters, run view, approval cards, raw drawer, runs survive window close | Three runs in three projects in parallel; the one waiting for the user is visible at a glance |
| F2 Ledger                       | Usage from cockpit runs and from external session logs, daily dashboard, alerts                      | Daily spend by engine, model and project matches the engines' own numbers                     |
| F3 Telegram and autopilot timer | Telegram gateway: notifications and commands; scheduled jobs                                         | A "run waiting for you" message reaches the phone; a scheduled job fires                      |
| **MVP**                         | **F0–F3**                                                                                            | **One full working day without opening the old terminal app**                                 |
| F4 Own harness                  | LLM calls, tool calling, read/edit/bash tools, wait and fall back on budget                          | A real task is finished by the own harness                                                    |
| F5 Work                         | Tasks, inbox, board, autopilots, choosing the engine per task                                        | A task is assigned to an engine and its result lands in the inbox                             |
| F6 WhatsApp and voice notes     | Baileys and Cloud API adapters (user's choice), speech-to-text, text-to-speech                       | —                                                                                             |
| F7+                             | Realtime voice in the PWA, phone calls, team mode, second PC, final name                             | —                                                                                             |

## Done: F0 Foundation

Exit criterion met: the desktop app (Tauri dev and built) and the browser UI connect to the service and
show its live status; they reconnect on their own after a service restart.

### Spikes (done; findings in `docs/spikes/f0.md`)

Each spike ends with a short written finding (ADR or CONTEXT caveat), and its throwaway code is deleted.

1. ✓ **Claude Agent SDK:** start a run signed in with the Claude plan; stream messages; answer one approval through `canUseTool`; read the usage numbers from the result.
2. ✓ **omp RPC:** start `omp --mode rpc`; send a prompt; receive events; find out how approvals and usage are reported.
3. ✓ **Bun.Terminal on Windows:** run a shell through ConPTY; resize; check Unicode and colors. This is for the raw drawer only.
4. ✓ **Tauri + Bun service:** a built Tauri app loads the React UI and connects to the service over WebSocket.

### Build

5. ✓ Monorepo: Bun workspaces, strict TypeScript, Biome for lint and format, `bun test`.
6. ✓ `packages/protocol`: hello, welcome, status, ping/pong, error; Zod schemas parsed on arrival.
7. ✓ `apps/service`: Bun service with SQLite migrations and a loopback WebSocket endpoint; starts with no channels configured.
8. ✓ `apps/desktop`: Tauri + React shell that shows the live service status and reconnects with backoff.
9. ✓ Design system: "achromatic ledger" tokens in `apps/desktop/src/styles.css`, light and dark themes, sidebar, Ctrl+K command palette.

### Learn notes

10. ✓ `docs/learn/`: "What is a service?", "How does WebSocket work?", "What is a PTY?".

## Done: F1 Runs

Exit criterion met: three runs in three projects ran in parallel (two Claude Code, one omp); the Runs badge,
window title and the "Waiting for you" group showed which ones needed an answer, and approvals were
answered from the list, from the run view and from the command palette.

- ✓ Engine contract (`packages/engines/src/types.ts`) and one run-event model (`packages/protocol/src/runs.ts`).
- ✓ Claude Code adapter (Agent SDK, `canUseTool` approvals, follow-ups, stop) and omp adapter (RPC, approval dialogs when omp's approval mode asks).
- ✓ Service: projects with git-repository suggestions, runs and events in SQLite, live runs marked `interrupted` after a service restart.
- ✓ UI: Runs, run view with approval cards, composer and raw drawer, Projects, new-run dialog; every action has a button and a command-palette entry (Ctrl+K, Ctrl+N).
- ✓ Autostart at Windows sign-in: `bun run service:autostart install` (not installed by default).
- ✓ Learn note: "How does a run work?".

## Next: F2 Ledger

Task list to be planned before work starts.
