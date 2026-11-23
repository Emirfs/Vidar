# CONTEXT.md

Status: ACTIVE

## Role

cockpit (codename) is a personal AI workspace. One always-on local service runs coding agents,
automations and messaging gateways, keeps the token ledger, and serves a desktop app, a phone PWA and
chat bots. The computer's owner can invite other people with a role (team mode, ADR 0015) and join a second
PC as a worker (ADR 0016).

## Stack

- TypeScript everywhere. The service runs on Bun and keeps its state in SQLite (`bun:sqlite`).
- Desktop: a Tauri shell around a React UI. The same UI is built as a PWA for the phone.
- The service and its clients talk over WebSocket. Message types live in `packages/protocol`.
- Engines (agents) connect through structured protocols, not terminals: Claude Code through the Claude Agent SDK, omp through its RPC mode, plus cockpit's own engine (`packages/harness`).
- Model calls of cockpit's own engine go through `packages/llm`, which speaks each provider's API itself (ADR 0009) and adds accounts, OS-stored secrets and account rotation.

## Layout

Each folder is created in the phase that first needs it (see `docs/roadmap.md`).

| Path                | Role                                                               | Must change together with                        |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------ |
| `apps/service`      | Bun service: engines, runs, ledger, autopilots, gateways           | `packages/protocol`                              |
| `apps/desktop`      | Tauri + React UI, also built as the PWA; the Markdown reader (`.md` files open in a doc pane) | `packages/protocol`                              |
| `packages/protocol` | WebSocket message types; single source of truth                    | the service and every client                     |
| `packages/engines`  | Engine adapters that normalize every engine to one run-event model | `packages/protocol` when the event model changes |
| `packages/harness`  | cockpit's own agent loop and tools, exposed as the `cockpit` engine; `startChat` runs the same loop for chats | `packages/engines`, `packages/llm`              |
| `packages/llm`      | Accounts on any provider, secrets in the OS credential store, model list, `call()` with failover/spread rotation | the service's account messages in `packages/protocol` |
| `packages/ledger`   | Usage records, Claude Code and omp log readers, budget arithmetic  | `packages/protocol`                              |
| `packages/gateways` | The `Messenger` every gateway offers; Telegram Bot API client and bot (long polling, pairing, streamed replies, voice notes); WhatsApp links: Baileys (QR code) and the Cloud API (webhook) | `apps/service/src/gateway.ts`, `telegram.ts`, `whatsapp.ts` |
| `packages/voice`    | Speech to text (whisper.cpp), text to speech (Windows' voices), ffmpeg; finds or downloads the programs and models | `apps/service/src/voice.ts`                      |
| `docs/product.md`   | Vision, principles, scope, sources                                 | `docs/roadmap.md` when scope changes             |
| `docs/roadmap.md`   | Phases, exit criteria, current task list                           | —                                                |
| `docs/adr/`         | Hard-to-reverse decisions                                          | —                                                |
| `docs/learn/`       | Plain-language notes on how each component works                   | the component it explains                        |
| `GLOSSARY.md`       | Domain terms                                                       | —                                                |

## Contracts

- **Service ↔ clients:** WebSocket messages, defined only in `packages/protocol`.
- **Engine → service:** every engine adapter implements `Engine` (`packages/engines/src/types.ts`) and emits `RunEvent`s (`packages/protocol/src/runs.ts`, sent over the wire unchanged). The service, not the adapter, records the user's prompts as `message` events.
- **Usage:** every model call cockpit makes (its own agent and chats) is recorded by the service's `Ledger` (`apps/service/src/ledger.ts`) when it finishes, with model, account and folder; every engine and chat gets the metered `Llm` from `ledger.meter()`, never the bare one. Claude Code and omp usage, including runs cockpit started, is read only from their session logs (`~/.claude/projects`, `~/.omp/agent/sessions`) every minute, so nothing is counted twice (ADR 0008).
- **Model access:** only `packages/llm` talks to providers. Everything else uses the `Llm` interface in `packages/llm/src/types.ts` and the message types in `packages/llm/src/messages.ts`.
- **Secrets:** API keys and OAuth tokens live in the OS credential store under service `cockpit`, one entry per account id; the Telegram bot token under `gateway:telegram`; the WhatsApp Cloud API's access token, app secret and verify token as one JSON entry under `gateway:whatsapp`. SQLite holds account metadata and gateway settings only. Baileys' session keys are files in `<data>/whatsapp/session`.
- **Chats:** a chat runs cockpit's agent loop (`startChat`, `packages/harness/src/chat.ts`) in its folder, home by default, with every tool and the same approvals as a run. `ChatManager` (`apps/service/src/chats.ts`) keeps one agent session per chat while the service runs and stores in `chat_messages` what clients see (messages, agent events as `event` rows) and what the model saw (the provider's messages in `payload`, tool results and compactions as `context` rows). After a restart the conversation is rebuilt from those rows (`toModelMessages`); clients never receive payloads or `context` rows. Streamed text (`chat_delta`) is not stored. Checkpoints live in the session, so a chat's changes can be undone only until the service restarts or the chat moves to another folder.
- **Layout:** tabs and their pane trees are `Layout` (`packages/protocol/src/layout.ts`), stored by the service in `ui_state` and sent in every `state`. Clients edit it only through pure functions in `apps/desktop/src/layout.ts` and save it with `layout_set`. Which tab a window shows stays in that window. A pane never scrolls sideways: pages lay out by their pane's width (`.pane-scroll` is the `pane` CSS container), prose wraps, and only code blocks, wide tables and tool output scroll or wrap inside their own box.
- **Markdown:** chats, runs and documents render Markdown through `MarkdownText` (`apps/desktop/src/markdown.tsx`) and the `.markdown` styles; nothing renders it another way.
- **Documents:** the reader's doc pane (`{ page: "doc", path }`) reads files only through `doc_read` and its images through `doc_asset` (data URLs, because the desktop CSP allows no other images), both owner-only (`apps/service/src/docs.ts`). The desktop shell (`src-tauri/src/lib.rs`) registers `.md`/`.markdown`, keeps one instance (`tauri-plugin-single-instance`), and holds the paths it was opened with until the UI takes them with the `take_open_files` command (nudged by the `open-files` event); the UI opens them only after the service's layout arrived.
- **Gateways:** `Gateway` (`apps/service/src/gateway.ts`) decides what every gateway says and hears: it gets every run event, chat message, chat status and new inbox item from the service, sends approvals and questions with choices, answers them through the same `RunManager`/`ChatManager` calls as the app, runs the commands, sends plain text and transcribed voice notes to the gateway's own chat, and adds voice replies when switched on. A platform only supplies a `Messenger` (`packages/gateways/src/messenger.ts`): Telegram has buttons and edits, WhatsApp numbers the choices and sends answers whole. `TelegramChannel` (`telegram.ts`) runs the bot (ADR 0011); `WhatsAppChannel` (`whatsapp.ts`) runs the chosen adapter, Baileys or the Cloud API, and answers the Cloud API's webhook path (ADR 0013). Only the owner is heard. Each gateway's settings (owner, adapter, switches, its chat) are a JSON row in `gateways`. A run's or chat's "finished"/"answered" message goes out only while its `forward` column is 1 (`run_forward`, `chat_forward`; rows from before schema v13 are 1); the gateway's own chat always counts as forwarded and chats created from a gateway start forwarded. Approvals and questions go out for every conversation while `notify.approvals` is on. New runs and chats take `forward` from the one setting both gateways share, the `forwarding` row of `gateways` (`gateway_forward_default`, on by default), which `RunManager` and `ChatManager` read through a callback when they create a row.
- **Voice:** `VoiceService` (`apps/service/src/voice.ts`) turns audio into text with whisper.cpp and text into speech with Windows' voices, through `packages/voice`; both run on this machine. Programs and models come from PATH or are downloaded into `<data>/voice` on first use. The chosen model and voice are the `voice` row in `gateways`. Clients send recordings with `voice_transcribe` and get audio back from `voice_speak` in the ack.
- **Remote access:** `RemoteAccess` (`apps/service/src/remote.ts`) is a second listener, off by default, on the address and port in the `remote` row of `gateways`; it serves `apps/desktop/dist`, the WebSocket at `/ws`, the worker socket at `/worker` and the WhatsApp webhook. Every request needs a paired device's token (Bearer header or the `cockpit_device` cookie) except `/pair` and `/worker/join` (5 attempts a minute together) and the webhook (Meta's signature); `/worker` needs a worker token, which opens nothing else. `Devices` (`devices.ts`) keeps only SHA-256 hashes of tokens in `devices`; remote connections cannot change remote access, the team or workers and never see a pairing code. `Tunnels` (`tunnel.ts`) detects Tailscale and runs Cloudflare's quick tunnel; neither is installed by cockpit (ADR 0014).
- **Team:** `Team` (`apps/service/src/team.ts`) holds the users (`users`; the owner is `owner`) and decides every request by the role of the connection's user (loopback is the owner) before `server.ts` runs it; `state` is built per user and run and chat events go only to sockets that may see them. Runs, chats and tasks carry `owner_user_id`, inbox items `user_id`, usage the user whose run or chat made the call; members use only shared accounts (`accounts.shared`) and shared login engines (the `team` row of `gateways`) (ADR 0015).
- **Workers:** `Machines` (`apps/service/src/machines.ts`) keeps joined workers (`workers`, token hashes) and gives `RunManager` a forwarding `Engine` per machine; `WorkerLink` (`worker.ts`) is this service as a worker: token in the credential store (`worker:main`), address in the `worker` row of `gateways`, one outbound WebSocket, forwarded runs run by its own `RunManager`. Frames in `packages/protocol/src/machines.ts` (ADR 0016).
- **Calls:** `CallManager` (`apps/service/src/calls.ts`) takes 16 kHz PCM from `call_audio`, transcribes each utterance with `VoiceService`, hands the text to `ChatManager` (or answers the pending approval or question), and sends the answer back as WAV sentences in `call_event`s to the client that started the call only.
- **Schedules:** `Scheduler` (`apps/service/src/scheduler.ts`) stores each schedule's next fire time, fires due ones from one timer, records each fire in `schedule_fires`, and follows the run or chat until its turn ends to keep the result. A task target (an autopilot) creates a task through `TaskManager` and starts it. Timing specs are parsed by `apps/service/src/cron.ts` in the service's local time.
- **Tasks:** `TaskManager` (`apps/service/src/tasks.ts`) stores tasks in `tasks`, starts their runs through `RunManager.start` with the task's engine, folder and model, links them in `task_runs`, and moves a task by its run's turns: In progress while a turn works, Review when it ends or fails (with an inbox item), Todo when the user stopped it. Done is only set by the user (ADR 0012).
- **Inbox:** `Inbox` (`apps/service/src/inbox.ts`) is the one place that decides what is news: task results, schedule results, approvals and questions (archived by themselves once answered), budget crossings. Items are rows in `inbox_items`; each new one goes to the channels, which only decide how to say it (ADR 0012).

## Commands

Prerequisites: Bun, plus Rust (rustup) and the MSVC Build Tools for the desktop shell.

| Command | Does |
| --- | --- |
| `bun install` | Installs every workspace |
| `bun run dev:service` | Runs the service with reload on change (`COCKPIT_PORT`, `COCKPIT_DATA_DIR` override the defaults) |
| `bun run dev:web` | Runs the UI in a browser on `http://localhost:1420` |
| `bun run dev:desktop` | Runs the UI inside the Tauri window (starts Vite itself; do not also run `dev:web`) |
| `bun run build:desktop` | Builds the desktop app |
| `bun run check` | Type check, Biome lint/format check, tests |
| `bun run service` | Runs the service without reload (`COCKPIT_PROJECT_ROOTS` sets the folders scanned for project suggestions; default `~/GitHub`) |
| `bun run service:autostart install \| uninstall \| status` | Starts the service hidden at Windows sign-in via a VBScript in the user's Startup folder; logs to `service.log` in the data folder |
| `bun run cockpit worker join <url> <code> [name] \| leave \| status` | Makes the service running on this computer a worker of the main service at `<url>` (its remote address), with the code from the main computer's Team page |

## Caveats

- **Claude Agent SDK billing:** signed in with a Claude plan, the SDK draws from the subscription limits. An `ANTHROPIC_API_KEY` environment variable switches billing to the API. Anthropic announced a change to this once and then paused it, so re-check before depending on it. Source: Claude Help Center, "Use the Claude Agent SDK with your Claude plan".
- **WhatsApp through Baileys** is unofficial and can get the number banned; use a secondary number. Its "Message yourself" chat does not ring the phone: pair another number for notifications that do. The Cloud API path is official but needs a Meta Business account, and its webhook needs a public HTTPS address: the service is loopback-only, so a tunnel must forward to `http://127.0.0.1:7420/webhooks/whatsapp` until remote access (F7) exists. Meta lets a business write freely only within 24 hours of the user's last message.
- **Voice downloads on first use:** whisper.cpp (pinned release `b5907`, Windows and Linux builds) and the model (75 MB to 1.5 GB) from GitHub and Hugging Face, and a static ffmpeg (about 180 MB) when none is on PATH. Text to speech uses System.Speech through `powershell.exe`, which lists the desktop (SAPI) voices only, not every voice Windows Settings shows.
- **Multica code must not be copied** (ADR 0004).
- **Windows PTY:** `Bun.Terminal` runs through ConPTY (oven-sh/bun#29522); colors, Unicode and resize were verified in the F0 spike. It is used only for the raw drawer. Do not hard-code `pwsh`, because it may not be installed.
- **omp falls back between providers by itself** and reports it with `retry_fallback_*` events. cockpit records the fallback and does not stack its own on top.
- **Agent SDK cost under a subscription** (`total_cost_usd`) is an API-price estimate, not money spent. The ledger keeps estimated and billed spend apart, using `apiKeySource`.
- Spike evidence: `docs/spikes/f0.md`.
- **The loopback listener (`127.0.0.1:7420`) has no authentication** and refuses browser pages whose `Origin` is not the desktop app or the dev server. Anything reachable from another machine goes through remote access and its device tokens (ADR 0014); never bind the loopback listener elsewhere.
- **The desktop CSP allows `connect-src ws://127.0.0.1:7420` only** (`apps/desktop/src-tauri/tauri.conf.json`). Changing the service port means changing the CSP too.
- **Database migrations are append-only** (`apps/service/src/db.ts`); the schema version is SQLite's `user_version`. A database from a newer service is refused, never modified.
- **One program per Telegram bot token.** Telegram serves a bot's updates to one long poll at a time; a second cockpit with the same token, or a webhook set on the bot, makes Telegram answer 409 (shown on the Gateways page). cockpit never sets a webhook.
- **Schedules use the service machine's local time.** A daily 02:30 fires at 03:00 on the night the clock skips 02:00–03:00 and once on the night 02:30 happens twice.
- **omp asks for approvals only when its approval mode says so.** Its default is `yolo`; cockpit does not override it. Set `tools.approvalMode` in omp's user or project config to get approval cards for omp runs.
- **The Claude Agent SDK runs its own bundled Claude Code** (`node_modules`), not the `claude` on PATH. Its version moves with the SDK package.
- **Stopping the service stops every live run.** Engine processes end with it (stdin closes); on the next start those runs are marked `interrupted`.
- **Folder paths are canonical** (`realpathSync.native`): Windows 8.3 short names such as `EMIR~1.SAR` and different casing resolve to one folder. Runs store their folder; a run's project is derived from it on every listing (ADR 0006), so adding or removing a project never rewrites runs.
- **The desktop app starts the service if nothing answers on `127.0.0.1:7420`**, by running the sign-in launcher (`bun run service:autostart install` writes it). Without that launcher the app only shows "reconnecting". Tauri's own file drop is off (`dragDropEnabled: false`) so HTML drag and drop works in WebView2.
- **Markdown files open in cockpit only once Windows is told so.** The installer registers cockpit for `.md` and `.markdown`, but Windows asks the user once (the first double-click, or Settings › Default apps) to choose cockpit; it never takes over an existing default by itself. The reader reads through the service: with the service down, a document pane shows an error until it is back.
