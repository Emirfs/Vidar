# Roadmap

A phase closes when its exit criterion has been demonstrated. Only the current phase is worked on. Sections
marked Paused were current before "a settled base"; they resume one at a time after it.

| Phase                           | Content                                                                                              | Exit criterion                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **F0 Foundation**               | Monorepo, service, SQLite, WebSocket, UI shell, design system, spikes                                | The desktop UI connects to the service and shows live data; spike findings are recorded       |
| F1 Runs                         | Claude Code and omp engine adapters, run view, approval cards, raw drawer, runs survive window close | Three runs in three projects in parallel; the one waiting for the user is visible at a glance |
| F2 Own harness and accounts     | Accounts on any provider (API key, subscription login, local), several per provider with failover or spread rotation; the `vidar` engine: own agent loop, read/write/edit/search/shell tools with approvals | A real task in a real project is finished by the `vidar` engine; a limited account hands over to the next one without the run failing |
| F3 Ledger                       | Usage from Vidar runs and from external session logs, daily dashboard, alerts, budgets that wait or fall back to another provider | Daily spend by engine, model, account and project matches the engines' own numbers           |
| F4 Telegram and autopilot timer | Telegram gateway: notifications and commands; scheduled jobs                                         | A "run waiting for you" message reaches the phone; a scheduled job fires                      |
| **MVP**                         | **F0–F4**                                                                                            | **One full working day without opening the old terminal app**                                 |
| F5 Work                         | Tasks, inbox, board, autopilots, choosing the engine per task                                        | A task is assigned to an engine and its result lands in the inbox                             |
| F6 WhatsApp and voice notes     | Baileys and Cloud API adapters (user's choice), speech-to-text, text-to-speech                       | An approval is answered from WhatsApp; a voice note sent from the phone is answered with a voice note |
| F7 Remote access and calls      | Remote listener with paired devices, Tailscale and Cloudflare tunnels, the PWA, realtime voice calls with a chat's agent | A paired phone, over HTTPS from outside the home network, holds a call in which an approval is answered by voice |
| F8+                             | Phone calls, team mode, second PC, final name ✓ (Vidar, ADR 0030, chosen early)                                                     | —                                                                                             |
| F9 Visibility and quick wins    | Mermaid and PDF export in Markdown, desktop notifications with sound, quick actions, layout templates and snapshots, failure classes with a bounded retry, helper agents under their conversation, security model note, status bar command widget | A chat waiting for an approval raises a desktop notification with sound; a Mermaid fence renders; a failed run shows its failure class and a transient failure is retried once |
| F10 Agent profiles and memory   | User-defined agent profiles, context notes that survive compaction, rewind, persistent memory, an advisor model, prewalk hand-off | A chat runs on a user profile; a note made before compaction is still known after it; the advisor flags a blocker in a real run; a prewalk run shows two models in the ledger |
| F10b Everyday use               | No caps on the agent's work, YOLO and a message queue for runs and chats, account and model fallback on limits, plan windows in view, a workflow panel, parallel reads, auto-scroll, a Fork-like Git client | A long run finishes with no call cap while messages queued during it are delivered; a limited account falls back without the user's help; a branch is created, merged and pushed from the Git client |
| F11 Other agents and tools      | ACP client engine (opencode first), MCP client, automation API and CLI                               | An opencode run finishes with an approval card; an MCP server's tool is used in a chat; a script gets a turn's result as JSON with `prompt --wait` |
| F12 Session trees and teams     | Forking a conversation at any message, persistent helper workers and a lead agent                    | A chat forks at a message and both branches go on; a lead agent hands work to two persistent workers |
| F13 Work automation             | Wake-up rules, plans with dependencies, column hand-off rules, webhook autopilots, GitHub channel     | A task waits for a webhook or CI result and resumes by itself; a GitHub comment starts a run  |
| F14 Workspace surfaces and extensions | Git panel, browser pane with "grab element", live blocks, extension system                     | An element grabbed in the browser pane reaches a chat; an extension adds a tool and a live block |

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

## Built: F2 Own harness and accounts (exit demo pending)

Every item below is built and tested. The exit criterion still has to be shown with a real account; at the
user's request work moved on to F3 before that demonstration.

Moved ahead of the ledger: the own loop makes token counting exact and is where "wait" and "fall back" can really work.
Provider layer decision: ADR 0005.

1. ✓ `packages/llm`: accounts (API key, OAuth login, local server), secrets in the OS credential store, model list, `call()` with failover/spread rotation per provider and a switch when an account hits its limit.
2. ✓ `packages/harness`: the agent loop and tools (read, list, search, write, edit, shell), approvals for anything that writes or runs, usage events, follow-ups and stop.
3. ✓ Protocol and service: account management, login flows relayed to the UI, the `vidar` engine with a model and account per run.
4. ✓ UI: Settings › Accounts (add, log in, order, rotation, remove, status); model and account pickers in the new-run dialog; every action also in Ctrl+K.
5. ✓ Learn notes: "What is an LLM call?", "What is tool calling?", "How does the agent loop work?", "How do OAuth logins work?".
6. ✓ Chats (added at the user's request): plain conversations with any model through the same accounts, without a project or tools (tools came later: "Chats with tools" below); streamed answers, history list grouped by day, rename, delete, continue later with any model. Chats is the app's start page. Learn note: "How does a chat work?".
7. ✓ Folder-first runs (added at the user's request, after herdr and Tern): a run needs no project. It starts in any folder, the last one used or home by default; projects are saved folders that group runs by path (ADR 0006). Chats and runs share one conversation list with herdr's "done until seen" dot. Agents start from the same composer as chats.
8. ✓ Workspace shell (added at the user's request, after Tern and herdr): tabs and panes split right or down, resizable and zoomable, owned by the service so every window shows the same layout and it survives restarts (ADR 0007). Conversation rail on the left, status bar below, Tern-style icon buttons with tooltips that name their keys; every action is a shortcut, a palette entry and a mouse action (right-click menus, dragging a conversation onto a pane or the tab bar, double-click to zoom). The desktop app starts the service itself when it is not running. Learn note: "How do tabs and panes work?".

First-release providers: Anthropic, OpenAI, Google, OpenRouter, GitHub Copilot, DeepSeek, Kimi (Moonshot), local OpenAI-compatible servers.

## Built: F3 Ledger (exit demo pending)

Exit evidence so far: on the user's real logs the ledger counted 4202 omp calls (68.2M input, 2.6M output
tokens, $106.65) and 1569 Claude Code calls (3164 input, 2.1M output tokens), equal to a separate count of the
same logs. Still to show: Vidar's own runs and chats with a real account, by account and project.

1. ✓ `packages/ledger`: one usage record; readers for Claude Code (`~/.claude/projects`) and omp (`~/.omp/agent/sessions`) session logs, read incrementally and deduplicated by message; budget arithmetic.
2. ✓ Service: usage table; every model call of the `vidar` engine and of chats is recorded as it finishes, with its account; Claude Code and omp usage, including runs Vidar started, comes from their own logs only, so nothing is counted twice (ADR 0008). Logs are re-read every minute.
3. ✓ Budgets: a daily dollar limit for all spend, one provider or one account. At 80% an alert; at 100% the budget either only alerts, blocks further calls until midnight, or falls back to another model. Applies to calls Vidar makes; Claude Code and omp are only counted.
4. ✓ UI: Spend page with today, the last 7, 30 or 90 days and a breakdown by engine, model, account and folder, billed and estimated spend kept apart; budget editor; today's spend and budget state in the status bar and on Overview; Spend in the sidebar and Ctrl+K.
5. ✓ Learn note: "How does the ledger count?".

## Built: Own model layer and agent toolkit (added at the user's request; real-account demo pending)

Before F4. Vidar stops depending on another agent's model library (ADR 0009) and its own agent gets a full
toolkit (ADR 0010). Shown end to end with a scripted local model: plan, a question answered by click, an
approved write, and undo of that turn. Real providers and logins still need a run with real accounts.

1. ✓ `packages/llm` without pi-ai: own message types, streaming clients for Anthropic Messages, OpenAI Chat Completions and Responses, and Gemini; catalog of 557 models with prices; subscription logins (Claude, ChatGPT, Copilot, Kimi Code).
2. ✓ Files: anchored (hash-tagged) line edits, ranged reads with summaries of large files, directory, JSON, PDF and archive reads, `.gitignore`-aware `grep` and `glob`, structural `ast_grep`, `move`, `delete`.
3. ✓ Loop: project rules (AGENTS.md, CLAUDE.md) and skills in the system prompt, todo plan, context compaction, helper agents (`task`), questions to the user, file checkpoints with undo; shown in the run view.
4. ✓ Reach: `web_search`, `fetch`, `lsp` (definitions, references, hover, symbols, diagnostics through installed language servers).
5. ✓ Learn notes: "How Vidar talks to providers", "How the agent reads and edits files", "How the agent plans and remembers", "How the agent reaches the web and code intelligence".
6. ✓ Chats with tools (added at the user's request): a chat runs Vidar's agent loop with every tool a run has (files, shell, web, `lsp`, plan, questions, checkpoints with undo, helper agents, skills and project rules, compaction) in a folder of its own, home by default and changeable per chat. Reads run freely; writes, moves, deletes and shell commands wait for Allow/Deny in the chat. Tool calls show as collapsible cards; the stored conversation, tool calls and results included, replays to the model after a restart. Protocol v9, schema v8. Learn note: "How does a chat work?" (rewritten).

## Built: F4 Telegram and autopilot timer (exit demo pending)

Every item below is built and tested against a fake Telegram Bot API (a local server) and a scripted model.
Still to show: a "run waiting for you" message on a real phone through a real bot, and a schedule firing on
its own time.

Delivery decision: long polling and one paired chat (ADR 0011). Protocol v10, schema v9.

1. ✓ `packages/gateways`: own Telegram Bot API client over `fetch` (injectable address), a bot that long-polls `getUpdates` with backoff, stores how far it read, pairs with the first private chat that sends the one-time code and ignores every other chat, plain-text messages split under 4096 characters, and replies streamed into one message edited at most every 1.5 s. The token never reaches logs or frames.
2. ✓ Service: the bot token in the OS credential store (`gateway:telegram`); notifications to the paired chat for approvals and questions (with buttons that answer them like the app does), finished and failed runs, chat answers, budgets crossing 80% and 100%, and schedule results, each switchable; commands `/status`, `/runs`, `/stop <id>`, `/ask`, `/new`, and plain text to a chat of Telegram's own with the full agent. The service starts and works without a token.
3. ✓ Schedules: own parser for `every N minutes/hours`, `daily HH:MM`, `weekdays`/`weekends`/day lists, and five-field cron lines, in local time with daylight-saving rules (a skipped time fires at the jump, a repeated one once); each starts a run or writes to a chat (an existing one or a new one each time); next fire time stored, one timer, missed fires fired once at start, "Run now", the last fires with their results. A scheduled run ends after its turn.
4. ✓ UI: Schedules page (list, switch, Run now, edit dialog, next fire, last fires) and Gateways page (token, pairing code with a Telegram link, test message, status, what to be told about); both in the sidebar and Ctrl+K, with "New schedule…", "Run schedule now", "Turn schedule on/off" and the Telegram actions.
5. ✓ Learn notes: "How does the Telegram gateway work?", "How do schedules fire?".

## Built: F5 Work (exit demo pending)

Every item below is built and tested against the scripted engines and model of the service's tests. Still to
show: a real task assigned to a real engine (Claude Code, omp or Vidar's own with a real account) whose
result lands in the inbox, and an autopilot firing on its own time.

Design decision: tasks drive runs, the inbox is stored, and Telegram follows the inbox (ADR 0012). Protocol
v11, schema v10.

1. ✓ Tasks: title, description, folder, engine (Vidar, Claude Code, omp) with model and, for Vidar's own
   engine, account; columns Backlog, Todo, In progress, Review, Done; priority, labels, created and updated
   times, linked runs with their status and cost. Stored in `tasks` and `task_runs`.
2. ✓ Assigning: Start runs the task's engine in its folder with the title and description as the prompt and
   moves the task to In progress. When the run's turn ends the task moves to Review and the inbox gets the
   result (last answer, files the turn changed, cost); a failed or interrupted run goes to Review with the
   reason; a run the user stopped puts the task back in Todo. A follow-up to the run is a new turn of the
   task. Approvals stay as they are: reads run, writes and commands wait.
3. ✓ Inbox: task results, schedule results, approvals and questions waiting (they leave by themselves once
   answered), budget alerts; read and unread, archive and back, open the task, run or chat; unread count in
   the sidebar. Every new item reaches Telegram when its switch is on; tasks have a switch of their own.
4. ✓ Board: five columns with HTML drag and drop (and the same moves in each card's right-click menu),
   create and edit dialog with "Create and start", filters by project, label and engine; cards show the
   engine, the latest run's status, cost, priority and labels. Task page with its results and runs.
5. ✓ Autopilots: a schedule's new target "Create a task" creates the task, starts it, and its result lands in
   the inbox as the task's item; the scheduled run ends after its turn like any scheduled run.
6. ✓ Ctrl+K: "New task…", "Open task", "Start task", "Mark the inbox read", Board and Inbox.
7. ✓ Learn note: "How do tasks and the inbox work?".

## Built: F6 WhatsApp and voice notes (exit demo pending)

Every item below is built and tested against a fake WhatsApp link (standing in for Baileys), a fake Graph API
(a local server), the fake Telegram Bot API and stub programs for ffmpeg, whisper.cpp and PowerShell. Checked
for real on the development machine: Baileys reaches WhatsApp and gets a QR code (not scanned), and Windows'
voice → OGG/Opus → downloaded whisper.cpp `b5907` with the base model heard the spoken sentence word for word.
Still to show: a real phone linked by QR code (or a Cloud API number behind a tunnel) answering an approval,
and a voice note from the phone answered with a voice note.

Design decision: one `Gateway` for every platform, both WhatsApp adapters, speech to text with a local
whisper.cpp and text to speech with Windows' voices (ADR 0013). Protocol v12, schema v10 (no migration:
settings are JSON rows in `gateways`).

1. ✓ Gateways: what a gateway says and hears moved from the Telegram channel into `Gateway`
   (`apps/service/src/gateway.ts`); platforms offer a `Messenger` (`packages/gateways`). Telegram behaves as
   before; requests `gateway_pair`, `gateway_unpair`, `gateway_test`, `gateway_notify` and
   `gateway_voice_replies` serve both gateways.
2. ✓ WhatsApp through Baileys: QR code on the Gateways page, session in `<data>/whatsapp/session`, reconnect
   without a scan after a restart, unlink on remove; the owner is the account's "Message yourself" chat or a
   number paired with the one-time code; other chats are ignored. The page warns that it is unofficial.
3. ✓ WhatsApp through the Cloud API: access token, phone number id, app secret and verify token checked with
   Meta, then kept in the credential store (`gateway:whatsapp`); sending text and voice notes; a webhook path
   on the service (configurable) that answers Meta's handshake only with the verify token and accepts only
   deliveries signed with the app secret. It needs a tunnel until remote access exists (F7).
4. ✓ Same notifications and commands on WhatsApp as on Telegram; choices are numbered ("1 = Allow, 2 = Deny")
   and a bare number answers; answers arrive whole. One approval reaches every gateway, and answering it on
   one settles it on the others.
5. ✓ Voice notes in: Telegram and WhatsApp voice notes are transcribed by whisper.cpp on this machine,
   echoed ("Heard: …") and handled as text. Mic button in the chat composer (record, transcribe, edit, send).
6. ✓ Voice out: per-gateway switch "answer with a voice note too" (Windows' voice → OGG/Opus via ffmpeg);
   "Read aloud" under every chat answer.
7. ✓ Settings: Gateways page gains WhatsApp (adapter choice, QR code, Cloud API details and webhook address,
   status, pairing, test message, switches) and Voice (whisper model, download progress, Windows voices,
   sample, speak-and-transcribe test). Ctrl+K: WhatsApp connect, pair and test, download speech to text.
8. ✓ Downloads on first use into `<data>/voice`: whisper.cpp (pinned release), the model, and ffmpeg when it
   is not on PATH; each through a `.part` file, with progress.
9. ✓ Learn notes: "How does WhatsApp connect?", "How do voice notes become text and back?".

## Built: F7 Remote access, PWA and voice calls (exit demo pending)

Every item below is built and tested against the scripted engines and model, a stub cloudflared and the stub
programs for ffmpeg, whisper.cpp and PowerShell. Checked for real on the development machine: a throwaway
service on spare ports with remote access on paired a device through the pairing endpoint, refused a
WebSocket without a token, with a wrong one and after revoking, accepted it with the token, served the
built app and its manifest only with the device cookie, and a headless browser paired through the pairing
page and ran the app over the remote listener. Still to show: a real phone, through Tailscale or the
Cloudflare tunnel, installing the app and holding a call with real whisper and Windows' voice, answering an
approval by voice.

Design decision: a second listener for paired devices with hashed device tokens; the loopback listener
stays as it was, except that it now refuses browser pages from other origins (ADR 0014). Protocol v13,
schema v11 (`devices`).

1. ✓ Remote listener (`apps/service/src/remote.ts`): off by default; address (127.0.0.1 for tunnels, one
   interface, or 0.0.0.0) and port (7421 by default) chosen on the Remote access page; serves the built web
   app, the WebSocket (`/ws`) and the WhatsApp Cloud API webhook. Every request needs a device token (Bearer
   header or the HttpOnly, SameSite=Strict cookie the pairing page sets) except the pairing endpoint and the
   webhook, which checks Meta's signature itself. Security headers and a strict content security policy on
   every page; files are served only from inside the app's build folder.
2. ✓ Device pairing (`apps/service/src/devices.ts`): a one-time code with a QR code of the pairing page
   (10 minutes, closed after 10 wrong tries), at most 5 pairing attempts a minute from anyone; a paired
   device gets a 256-bit token, stored only as its SHA-256; the device list shows when each was paired and
   last seen; revoking deletes the device and closes its connections at once. Devices cannot change remote
   access, pair or revoke, and never see a pairing code.
3. ✓ Tunnels (`apps/service/src/tunnel.ts`): Tailscale detected, its MagicDNS name and the `tailscale serve`
   command shown (recommended: private to the user's tailnet); Cloudflare's quick tunnel started and stopped
   from the app when cloudflared is installed, with its public address offered first for pairing and as the
   WhatsApp webhook address. Neither is ever installed by Vidar.
4. ✓ PWA: web manifest, icons, a service worker that caches the app's shell only (never data), installed
   only when the app is opened through remote access; the app connects to the address that served it.
   Phone pass: safe areas, 16px fields (no zoom on focus), bigger buttons, always-visible message actions,
   one board column per screen with snap, inbox items in one column, full-width approval buttons. The
   desktop layout is unchanged.
5. ✓ Calls (`apps/service/src/calls.ts`, `apps/desktop/src/call.ts`): a Call button in every chat opens the
   call view (transcript, status, approval or question card). Push to talk or hands-free (an energy-based
   voice detector in the browser); 16 kHz PCM streamed over the WebSocket in quarter-second pieces; whisper
   writes each utterance down (long ones in 12-second chunks while the user talks); the text goes to the
   chat's agent with every tool and the same approvals; the answer is spoken sentence by sentence with
   Windows' voice as it is written and played in order; talking over it (barge-in) stops it, and talking
   while the agent works stops the turn and sends the new words. Approvals are answered by saying "allow"
   or "deny" or by a tap, questions by naming an option.
6. ✓ Ctrl+K: "Remote access: pair a device", start or stop the Cloudflare quick tunnel; Remote access in the
   sidebar.
7. ✓ ADR 0014; learn notes: "How does remote access stay safe?", "How does a voice call work?".
8. ✓ Team mode (added at the user's request; ADR 0015): users with roles (owner, member, viewer) in `users`;
   an invite creates a user and opens a pairing code bound to them, so their devices act as them; the
   service decides every request by role (`apps/service/src/team.ts`) and sends each user only what they may
   see. Runs, chats and tasks have an owner (schema v12), tasks an assignee; the board is shared, chats and
   runs outside tasks are private, inbox items go to the person concerned, the ledger counts spend per user
   and a budget can cover one person; members use only the accounts and login engines (Claude Code, omp) the
   owner shares. Team changes, like remote access, only from the computer's own app. UI: Team page (people,
   roles, invite with QR code, devices per person, remove, sharing), "Shared with the team" on Accounts,
   per-person budgets on Spend, owner-only pages hidden for others.
9. ✓ Second PC as a worker (added at the user's request; ADR 0016): `bun run vidar worker join <url>
   <code>` (or the Team page) trades a one-time code for a worker token; the worker keeps a WebSocket open to
   the main service's remote listener (outbound, works through the tunnel), offers its engines and folders,
   sends a heartbeat, runs forwarded runs and tasks with its own `RunManager` and streams their events back;
   approvals answered on the main computer go back to it; offline means its live runs are interrupted. Main
   side `apps/service/src/machines.ts`, worker side `worker.ts`. Protocol v14, schema v12. Checked for real:
   two throwaway services on spare ports, the worker joined through the CLI, a scripted engine's run on it
   streamed to the main service, its approval was answered there, and stopping the worker interrupted it.
   UI: machine picker (owner only, once a second PC joined) in the new-run and task dialogs with the
   machine's own engines and folders; assignee picker on tasks; machine and person on run and task cards;
   "mine / everyone" on Runs, the Board and the conversation list.
10. ✓ Learn notes: "How does team mode decide who may do what?", "How does a second PC run work?".

## Built: Markdown everywhere and the Markdown reader (added at the user's request)

Checked for real on the development machine: a throwaway service on spare ports (on a copy of the
database, with gateways and schedules removed) answered `doc_read` for this repo's `docs/roadmap.md` over a
WebSocket script with its canonical path, text and modification time, and refused a folder; a headless
browser on the dev UI, pointed at that service, opened documents through Ctrl+K, followed `#anchor` and
relative `.md` links, showed a relative image, reloaded on window focus, and measured no pane wider than its
content box with every page in a vertical split at 1400 and 1240 pixels (panes of about 570 and 490 pixels).
`cargo check` builds the shell with the single-instance plugin. Still to show: the installed app opening a
double-clicked `.md`, first launch and while running.

Protocol v15 (`doc_read`, `doc_asset`, the `doc` pane view).

1. ✓ Run output as Markdown: the agent's messages in a run render like a chat's (headings, tables, lists,
   code blocks with Copy); the user's own messages stay plain text. One renderer and one `.markdown` style
   for chats, runs and documents (`apps/desktop/src/markdown.tsx`).
2. ✓ No sideways scrolling in panes: single-column lists and pages use `minmax(0, 1fr)` so a long line
   cannot widen them; pages fold by their pane's width (`.pane-scroll` is a CSS size container) instead of
   the window's; prose wraps anywhere; code blocks and wide tables scroll inside their own box; the board's
   columns wrap onto more rows in a narrow pane.
3. ✓ Document view (`apps/desktop/src/DocView.tsx`): reader layout (about 72 characters a line), file name
   as the tab title, path and modification time, Reload; reads again when the window gets the focus back.
   Service side `apps/service/src/docs.ts`: files up to 5 MB, images as `data:` URLs up to 5 MB, owner only.
4. ✓ Ctrl+K: "Open a Markdown file…" (path checked before the tab opens), "Reload documents".
5. ✓ Desktop shell: `.md` and `.markdown` registered (role Viewer); one instance, a second launch hands its
   files to the running window and focuses it; the UI takes waiting paths with `take_open_files` at startup
   and on each `open-files` event. Inert in a browser and the phone app.
6. ✓ Learn note: "How does the Markdown reader open a file?".

## Built: Choosing which conversations reach Telegram and WhatsApp (added at the user's request; real-phone demo pending)

The paired chat used to hear about every chat and run. Now each conversation says whether it is forwarded.
Built and tested against the fake Telegram API with the scripted engines and model. Still to show: a real
phone where a chat set not to forward stays quiet while its approvals still arrive.

Design decision: one default shared by both gateways (the `forwarding` row of `gateways`), not one per
platform: a conversation is either worth a message on the phone or not, whichever app the phone uses.
Approvals and questions ignore the flag because they hold work up and can be answered remotely. Protocol
v16, schema v13.

1. ✓ `forward` on runs and chats (schema v13; existing rows stay forwarded), on `RunSummary` and
   `ChatSummary`, changed with `run_forward` and `chat_forward` by whoever may steer the run or rename the
   chat. New runs and chats take the default (`gateway_forward_default`, on unless turned off); chats created
   from a gateway always start forwarded.
2. ✓ `Gateway` sends "finished" and "answered" messages only for forwarded conversations; the gateway's own
   chat counts as forwarded whatever its flag; approvals and questions still go out for every conversation
   while their switch is on; task, schedule and budget items, `/runs` and `/status` are unchanged.
3. ✓ UI: a paper plane toggle ("Send to Telegram/WhatsApp") in the pane header of a chat or run, an entry in
   the conversation list's right-click menu, and Ctrl+K commands for the focused conversation and the
   default, all shown only while a Telegram or WhatsApp chat is paired. Gateways page: "Forward new
   conversations by default", and the "finished" switch relabelled "Finished runs and chat answers (for
   conversations set to forward)".
4. ✓ Learn note updated: "How does the Telegram gateway work?" (which conversations are forwarded).

## Built: Simpler navigation and start screen (added at the user's request)

The user found the UI tiring and unclear. The sidebar now holds the conversations and three places, the
settings pages share one frame, the theme is calmer, and the composer uses chips instead of drop-downs. No
protocol change: every existing page kind stays valid in a stored layout.

Design decision: Settings is a frame around the existing page kinds, not a new `settings` page with a
section field. A new page kind would have needed a protocol change and a layout migration, and links to
`{ page: "accounts" }` and the others would have broken.

1. ✓ Sidebar: New conversation, Search and commands, the conversation list, then Inbox (unread badge),
   Board and Settings, kept as one small array (`NAV_ITEMS`). Runs waiting on you are pinned above the days
   in "Waiting for you" with their count. Overview and Runs moved to Ctrl+K and the status bar. The theme
   switch is an icon beside Settings and stays in Ctrl+K.
2. ✓ Settings: Accounts, Telegram & WhatsApp, Schedules, Projects, Spend, Remote access and Team each render
   inside `SettingsFrame`, with a list of sections and a one-line description of each. In a narrow pane
   the list becomes chips above the page. The frame remembers the last section; owner-only sections stay
   hidden from members and viewers.
3. ✓ Theme ("quiet ledger"): neutral greys, panes as sheets on the ground with no dividers in the chrome, a
   4px spacing scale, four type sizes, hover and current states as one and two tone steps. Shadows only
   on what floats. The same signal hue marks live data.
4. ✓ Composer: mode chips (Chat, Vidar agent, Claude Code, omp, with the reason as a tooltip when one
   is unavailable), and folder and model chips that open a searchable picker (`Picker`) usable from the
   keyboard. The model picker lists the last used model first and holds the account choice. The same
   chips appear in a chat's composer. localStorage keys and request shapes did not change.
5. ✓ Learn note: "How is the app's navigation organised?".

## Built: ESP devices over MQTT (added at the user's request; real-board demo pending)

Every item below is built and tested against a fake MQTT broker on a local port, a fake board that speaks
the firmware's side of the envelope, the scripted model and the fake Telegram API. Not checked against the
user's real boards: nothing was sent to them, and listening needs their keys. Still to show: a real
ESP32 field device online in Vidar through the public brokers, a status read, an approved write, and its
Telegram topic answering from the phone.

Design decision: Vidar speaks the device firmware's cloud protocol as device protocol v1, over the same public
brokers with end-to-end AES-GCM, instead of a connection to Vidar's remote listener (ADR 0017). Protocol
v17, schema v14 (`esp_devices`).

1. ✓ `packages/devices`: own MQTT 3.1.1 client over `node:tls` (CONNECT, SUBSCRIBE, PUBLISH QoS 0, PINGREQ,
   reconnect with backoff), connections to both brokers at once, the v1 envelope (AES-256-GCM, topic as
   additional data) byte for byte with the reference host (tested against a vector its `seal` produced),
   freshness (±300 s, strictly increasing `seq`, persisted across restarts), request/reply by `id` with a
   timeout, the firmware's command list and which commands only read.
2. ✓ `DeviceManager` (`apps/service/src/esp-devices.ts`): devices in `esp_devices`, keys in the credential
   store under `device:<id>`; add with a key, import a `devices.json` (keys straight to the
   credential store), generate a new id and key (shown once), rename, remove, send a command; online while
   a message arrived within 150 s, a watchdog for offline; `state.devices` and `device_event` for the
   owner. Connects only while a device exists.
3. ✓ Agent tools (Vidar's own engine, owner's chats): `device_list`, `device_status`, `device_command`,
   `device_display`; reads run freely, anything else asks for approval in the app or on Telegram.
4. ✓ Telegram topics: `createForumTopic` and `message_thread_id` in `packages/gateways`; one topic per device
   in the paired chat, each its own gateway on the device's chat (created by the first message there, its
   system prompt naming the device); online, offline and USB news posted there and noted in that chat.
   Without the bot's threaded mode, news goes to the main chat with a `[label]` prefix and the Gateways
   view says why. WhatsApp: no topics, no device news.
5. ✓ Desktop: the store keeps `state.devices` and recent `device_event`s, and the Telegram card says when
   device topics are unavailable.
6. ✓ Devices page (`apps/desktop/src/DevicesPage.tsx`, owner only, in the sidebar between Board and Settings):
   each device with a live dot, id, last seen, firmware and Wi-Fi from its last `online` event, Telegram
   topic; add (the key in a password field, never shown back), import a `devices.json` (only from the
   computer's own app), generate a key (shown once with a copy button and a warning to flash it), rename,
   remove after a confirmation, "Open device chat" (`device_chat` opens the device's chat, creating an
   empty one with the latest chat's model), "Status" (a read-only `STATUS` with its reply folded under the
   row), recent events other than online, offline and heartbeats. An empty state explains what an ESP
   device is. Ctrl+K: "Open Devices", "Add an ESP device…", "Open device chat: <label>". Folds to one
   column in a narrow pane. Checked in a browser against a throwaway service with test keys, both themes and
   a split pane.
7. ✓ ADR 0017; learn note "How does an ESP board talk to Vidar?" (the device protocol itself is defined by the device firmware, not in this repo).
8. Out of scope this round: OTA updates, the camera, the arm, Wi-Fi changes and STM bootloader updates.

## Built: Runs never end, and a run reads like a chat (added at the user's request)

The user asked why runs could be finished at all and why a finished or restarted run could never be
reached again, and found the boxed run view uglier than chats.

1. ✓ Protocol v18: `FINAL_STATUSES` gives way to `BUSY_STATUSES`/`isBusy`; every other status takes
   `run_send`. `run_stop` ends only a turn. `RunSummary.undoable`; worker `run_start` gains `resume`.
2. ✓ `RunManager` keeps engines loaded while they work and ten minutes at rest, releases them on failure,
   on service stop and after a scheduled run's turn, and resumes the run on the next message (ADR 0018).
   Schema v15: `runs.requested_model`, `account_id`, `session`, table `run_context`.
3. ✓ Resume per engine: Claude Code via the SDK's `resume` and its `session_id`; omp keeps its session and
   starts with `--resume <sessionFile>`; Vidar's engine rebuilds its history from `run_context`. Runs from
   before get their messages retold. Forwarded runs resume on their worker under the same id; sending while
   it is offline is refused with a clear message.
4. ✓ Tasks keep their run (a follow-up is the task's next turn), schedules release instead of finishing,
   gateways `/runs` and `/stop` work on turns, the inbox settles asks when a turn ends.
5. ✓ Run view in the chat design with one shared `Composer` (always shown, Stop while busy), slim pane
   header with a status dot, raw output behind an icon, expired approval/question cards; Finish run removed.
6. ✓ ADR 0018, learn note "How does a run work?", CONTEXT, GLOSSARY.
7. ✓ Checked in a browser against a throwaway copy of the service's data: the run view in both themes, a
   narrow split, and an old `done` run reading "Ready" with its composer. Sending a resumed turn against a
   real engine was not part of that check (its network was blocked); the tests cover resume per engine.

## Built: Jira on the board (added at the user's request; real-Jira demo pending)

The Board connects to Jira Cloud: the issues assigned to the owner come in as tasks, the owner comments and
moves them through Jira's transitions from Vidar, and Vidar's agent reads an issue and proposes a
comment that is posted only after approval. A Jira task works in its project's folder, so the agent writes
from what the repository holds. Checked against a local fake Jira server (tests and a browser walk-through
on a throwaway service); not yet against the user's real Jira site.

Design decision: Jira Cloud's REST API v3 with the owner's API token in the credential store, polling every
few minutes instead of webhooks, Jira owning the fields it has, and approval for every comment the agent
writes (ADR 0019). Protocol v19, schema v16 (`jira_issues`, `task_runs.quiet`).

1. ✓ `JiraClient` and `JiraManager` (`apps/service/src/jira.ts`): REST over `fetch` (no new dependency),
   Basic auth, redirects refused, errors that never carry the token; connect after `/myself` answered,
   import of `~/.jira_token.txt` (local app only), test, disconnect; sync on start, every N minutes (5 by
   default) and on demand, with Jira's page tokens.
2. ✓ Each issue mirrored as a task (`jira_issues`, `TaskView.jira`): title, description (ADF → Markdown,
   `adf.ts`), priority and status from Jira; folder from the project's default folder; the column follows
   Jira's status category only when it changes; issues that leave the scope stay, "no longer assigned".
3. ✓ Writing back: comments (Markdown → ADF), `jira_move` (one transition applied, several offered, none
   refused with what Jira offers), `jira_transition`, `jira_transitions`, `jira_issue` (description and
   every comment, live).
4. ✓ Agent tools for Vidar's own engine (`packages/harness/src/jira.ts`): `jira_issue`, `jira_comment`
   (always approved, the approval shows the exact text, also on Telegram); owner's runs and chats only,
   keys limited to the synced scope; a Jira task's run uses its issue, a resumed run too. "Draft a comment
   with AI" starts such a run in the task's folder; it is a quiet task run (`task_runs.quiet`): continuable
   like any run, but none of its turns moves the card or blocks Start. Claude Code and omp get no Jira tools.
5. ✓ Desktop: Settings › Jira (connect, import, test, disconnect, status, last sync, interval, project
   folders); Board key chips with issue type and priority, a Jira only / Local only filter, a Sync button,
   drag and drop through transitions with a picker; task page with the Jira description and comments, a
   comment composer, the transition menu, Mark done, Open in Jira and Draft a comment with AI; Jira-owned
   fields read-only in the edit dialog; Ctrl+K "Sync Jira now" and "Open in Jira: <key>".
6. ✓ Tests against `FakeJira` (`apps/service/src/testing-jira.ts`): sync creates and updates tasks, column
   mapping, ADF ↔ Markdown, one/several/no transitions, comments only after approval, the token never in
   frames, the database or the logs, the token file import.
7. ✓ ADR 0019; learn note "How does the Board talk to Jira?".

## Built: Dropping Markdown files on the window (added at the user's request; real Explorer drop pending)

Checked on the development machine: a debug build of the shell (a temporary identifier, so the installed
app's single instance was not involved) against a throwaway service on a copy of the database. Drops were
driven inside the webview through the DevTools protocol (`Input.dispatchDragEvent` with real file paths):
the overlay appeared while files hovered, an `.md` and an upper-case `.MARKDOWN` opened as tabs, a `.txt`
was skipped with the note, dropping an open file again focused its tab, and an internal view drag (DOM drag
events carrying Vidar's view type) onto a pane still split it. Still to show: a real drag from Explorer by
hand, and a real internal drag in the built app.

No protocol change.

1. ✓ `apps/desktop/src/FileDrop.tsx`: capture-phase listeners that act only on drags carrying files, the
   drop overlay, the skipped-files note; posts Markdown files with `postMessageWithAdditionalObjects`.
   Inert outside the Windows desktop app.
2. ✓ Desktop shell: a WebView2 `WebMessageReceived` listener (`accept_dropped_files`) that takes the
   `vidar:files-dropped` message from the app's own origin, reads each `ICoreWebView2File` path and
   queues existing `.md`/`.markdown` files for `take_open_files`. Tauri's native drop stays off.
3. ✓ Learn note "How does the Markdown reader open a file?" explains the drop path.

## Done: F9 Visibility and quick wins (added at the user's request, from the herdr/Multica/Tern/omp/Pi/opencode survey)

Ideas only from Multica and Stencil's Tern (their licenses); omp, Pi and opencode are MIT, herdr Apache-2.0.
Protocol v21, no schema change (new settings live in `ui_state`). Closed at the user's call: the user heard
the desktop notification with its sound in the installed app, and a Mermaid fence rendered there; the
transient retry is shown by service tests only, not yet by a real provider failure.

1. ✓ Markdown: Mermaid fences render as diagrams (`Mermaid.tsx`, loaded on first use); a document or an
   answer saves as PDF through the system print dialog. Learn note "How are diagrams drawn and documents
   saved as PDF?".
2. ✓ Desktop notifications with an optional Web Audio chime when a conversation waits, finishes or fails
   while the window is in the background (`notices.ts`, `notify.ts`, `tauri-plugin-notification`);
   settings per device in Settings › Workspace. Learn note "How does Vidar tell me something needs me?".
3. ✓ Quick actions: saved prompts, personal or shared, in the composer chip and the palette; only the
   author changes one. Learn note "How do quick actions work?".
4. ✓ Layout templates (save, apply, export, import as JSON) and the last 10 layout snapshots to restore.
   Learn note "How is a broken layout put back?".
5. ✓ Failure classes on failed runs (banner with the usual fix) and beside chat errors; timeout and
   provider failures retried once per turn on the same or a resumed engine. Learn note "What happens
   when a turn fails?".
6. ✓ Helper agents (`task`) listed under their conversation in the rail, fading 90 s after they finish.
   Learn note "How do helper agents show up in the list?".
7. ✓ Learn note "What can the agent do on this computer?": rights, folder limits, approval modes, undo,
   roles, how to isolate.
8. ✓ Status bar command: owner-only, local-only, run every interval through `runShell`. Learn note "How
   does the status bar command run?".

## Built: F10 Agent profiles and memory (exit demo pending)

Protocol v23, no schema change (memories and run profiles live in `ui_state`). Still to show with a real
account: a chat on a user profile, a note kept across a compaction, an advisor blocker in a real run, and a
prewalk run with two models in the ledger.

1. ✓ Agent profiles: Markdown with strict front matter in `<folder>/.vidar/agents` and
   `~/.vidar/agents` (model, approvals, thinking, tools, advisor, prewalk), created, edited and
   deleted in Settings › Workspace (added at the user's request: no files by hand); Profile chip in the
   composer for chats and Vidar runs, with "Manage profiles…". Learn note "How do agent profiles work?".
2. ✓ Context notes: the `notes` tool's notebook stays in the system prompt and survives compaction and
   restarts.
3. ✓ Rewind: the `rewind` tool folds the turn's exploration into a report. Learn note "How does the agent
   keep notes and rewind?".
4. ✓ Persistent memory: the `memory` tool (recall, retain, forget, reflect) per user, listed and deletable in
   Settings › Workspace. Learn note "How does the agent remember things between chats?".
5. ✓ Advisor: a profile's advisor model reviews write/exec calls; findings show as cards and a blocker forces
   an approval in any mode. Learn note "What does the advisor do?".
6. ✓ Prewalk: a profile's prewalk model takes the rest of the turn at the first file change; the run view
   and the ledger show both models. The agent loop note covers profiles, advisor and prewalk.

## Built: Agent workspace (added at the user's request, on its own branch beside F9 and F10)

Track the requested capabilities, phase gates and verification in the
[agent workspace implementation checklist](agent-workspace.md). Its schema changes are v17 to v23 (they
follow Jira's v16) and it shares protocol v32 with F10. Its sourced memory entries, notebook and team pool
are a different store from F10's `memory` tool (see GLOSSARY). Existing pending exit demos stay open.

## Built: Full control of field boxes (added at the user's request; real-board demo pending)

The owner asked to see everything their ESP32 field devices report and to send every request the old
system (the firmware's host tools and Hermes MCP) sent, OTA, Wi-Fi, STM bootloader, camera and arm included.
Built beside F10b; tested against a fake board that follows the firmware (`FakeFieldBox`), alone and behind
the fake MQTT broker. Still to show: the two real boards listed with their status, a command and an OLED
line sent from the app, and one update; no state-changing request goes to a real board without the owner's
OK each time.

Design decision: Vidar drives the boards step for step like the firmware's host tools, installs signed
releases as they are, signs with an imported key only when needed, and runs updates as per-device jobs
(ADR 0020). Protocol v35, schema unchanged (v14 `esp_devices.info` holds the new facts).

1. ✓ `packages/devices`: board kinds and the command catalog (`fieldai.ts`, browser-safe subpath
   `catalog`), more STM reads count as reads, signed manifests and STM image checks (`firmware.ts`, checked
   against real Python-signed releases), the ESP, STM app and STM bootloader flows (`updates.ts`), camera
   photos with resends (`camera.ts`), chunk streams and event waits on `DeviceLink`, `FakeFieldBox`.
2. ✓ `DeviceManager`: board kind from `devices.json`, event facts, `device_refresh`, `device_request`,
   `device_camera`, `device_releases`, `device_firmware` jobs with cancel, `device_firmware_settings`
   (releases folder, signing key in the credential store); a `firmware` event to the device's chat and topic.
3. ✓ Agent tools `device_wifi`, `device_arm`, `device_camera`, `device_firmware`: reads run freely, changes
   ask for approval.
4. ✓ Desktop: "Details" under each device (`DeviceDetail.tsx`): overview and status, command box with the
   board's catalog, OLED, Wi-Fi, camera, arm, firmware with progress; Ctrl+K "Device: <label>" and "Read
   device status: <label>".
5. ✓ ADR 0020, learn note "How does a firmware update reach a field box?",
   glossary.

## Built: Claude-like workspace, artifacts and notes (added at the user's request)

The owner asked for the layout of Claude Desktop, artifacts, a Git client that looks like Fork and a proper
notebook app. Protocol 36, schema v24. Checked in a browser against a throwaway service with a scripted
model: the sidebar and its icon rail in both themes, an HTML artifact opened by itself beside the chat and
its page running in the preview (the in-app test browser refuses sandboxed frames, so the preview was
checked in an unsandboxed copy of the same address), a document artifact, the Artifacts page, a note
created, saved by itself and listed, and the Git client on a repository with a merge. Not yet seen in the
built desktop app (WebView2).

1. ✓ Shell: warm palette and the Clay accent (the new default), a sidebar with New chat, Search, the
   pages, Recents and a profile menu (Settings, Appearance, theme), folding to an icon rail; one tab hides
   the tab strip; a serif greeting over a larger composer with a round send button.
2. ✓ Artifacts: the agent's `artifact` tool and RunEvent, a card in the thread, the panel beside it
   (Preview/Code, versions, copy, download), isolated page previews served by the service, the Artifacts
   page. Learn note "How does an artifact preview stay apart from Vidar?".
3. ✓ Git client in Fork's look: labelled toolbar icons, upper-case sidebar sections, coloured branch,
   remote and tag labels, author avatars, bolder lanes.
4. ✓ Notebook as a notes app: many notes, pinned first, search, Write/Split/Read, autosave with revision
   checks, export, delete; the old notebook became the first note. Learn note "Who can see my notebook?"
   rewritten.

## Built: Device agents, messages between agents and the Agents canvas (added at the user's request; real-board demo pending)

The owner asked for four things:

- Each device's AI works on its own: it listens, decides and acts, and keeps going on a goal.
- AIs and devices talk to each other.
- Every piece of work is visible as diagrams, live thinking, a decision log and plans.
- What a device's AI works out (an air conditioner's protocol) is kept as notes that update live.

Design in ADR 0021. Protocol v38, schema v25. Still to show: one real board's agent turned on, given a
goal, writing its notebook and a protocol card, and a chat handing it work with `agent_send`.

1. ✓ `DeviceAgents`:
   - Wakes on board events, a goal (until `device_goal`), periodic checks and messages.
   - Gathers triggers while busy; runs in YOLO.
   - Slows down past 80 % of the 5-hour window.
   - `device_agents` table; `device_agent_set`.
2. ✓ Device notebook (`device_notes`, 50 revisions) and protocol cards (`protocol_card`); `device_notes_read`,
   `protocol_card_list`; revisions in the device summary.
3. ✓ `AgentDirectory` and the `agent_list`, `agent_send` (with `wait`), `agent_read` tools.
   - `agent_message` stored in both conversations; chains stop after 8 hops.
   - The owner's chats and Vidar runs get these tools, and get the device tools too.
4. ✓ Thinking: streamed live (`agent_stream`, runs included) and stored per model call (`thinking` event).
   Each wake is stored (`wake` event).
5. ✓ Desktop:
   - The Agents page: an SVG canvas with live arrows and pulses, recent activity, and an inspector with
     live, decision log, plan, notebook and cards.
   - The device's Agent tab: on/off, pause, goal, check period.
   - Thread cards for thoughts, wakes and agent messages.
6. ✓ ADR 0021, learn notes "How does a device's agent work on its own?" and "How do agents write to each
   other?", glossary.

## Paused: F10b Everyday use (added at the user's request after a merge run stopped at the call cap)

F10 and the agent workspace are merged into `main`. Protocol v34.

1. ✓ No caps on the agent's work: no model-call cap per turn, helper or consultation, no shell timeout
   (full output goes to a file the read tool can open), no caps on helpers, plan items, notes, memories,
   templates, quick actions or profiles. Profiles lose `maxCalls`.
2. ✓ Plan windows (5-hour and weekly) in the status bar and the composer's Account picker.
3. ✓ A conversation follows content that grows and jumps to its end when the user sends.
4. YOLO and thinking controls for runs and their follow-ups.
5. Message queue like omp: Enter steers the running turn, Alt+Enter queues a follow-up.
6. Fallback on limits: a pinned account falls back to its siblings; a provider's fallback model takes
   over when all its accounts are limited; chats show the switch.
7. Workflow panel: plan steps with the calls made in each, helpers and what the agent does now.
8. Read-only tool calls of one model message run in parallel.
9. Git client like Fork: branches, remotes, tags, stashes, commit graph, diffs, and fetch, pull, push,
   merge, rebase, cherry-pick, revert, reset, stash and tag actions.

## Built: Design line (added at the user's request, ADR 0043)

The look agreed on 2026-12-09, built in small steps. Each step is checked in the installed app with a picture
before it is done; the values are in `docs/design-line.md`. Built and checked in a test Vidar on 2026-12-09;
where the build differs, ADR 0043 "As built" says how. It closes once the user has seen it in the installed app.

1. ✓ Tokens: the neutral tones, type sizes, radii and motion tokens in `styles.css`; glass, the colour field,
   `daylight.ts` and `glassLight.ts` removed.
2. ✓ Shell: the tab shelf (the selected tab joins the page), the status pill, the sidebar's conversations
   grouped by folder.
3. ✓ Conversation: the compact pane header, the owner's bubble, folded tool calls, change chips, the ask card.
4. ✓ One sign of work: the working wave and the header sweep replace every pulse, breath and ring; `*` for a
   working row or tab.
5. ✓ The side column: Flow first, artifacts, devices and files as tabs with a dot, the wider artifact tab,
   the flow strip above the composer, and focus.
6. ✓ Peek for files, pull requests and tasks named in a conversation.
7. ✓ The start screen: the character mark, the greeting, the composer and "Where you left off"; the
   composer's live weather removed.
8. ✓ Inbox: "Waiting for you" and updates as compact rows, the selected item in the side column.
9. ✓ Devices in columns by state with live cards; a card opens the full detail beside the other devices.
10. ✓ Git in Fork's layout (with F10b item 9).
11. ✓ Learn notes: "How does the side column decide what to show?" and "How does Vidar show that an agent
    works?".

## Planned: F11 Other agents and tools

1. ACP client engine: any agent that speaks the Agent Client Protocol becomes an engine; opencode first.
2. MCP client: stdio and HTTP servers, OAuth, their tools offered to Vidar's agent with approval tiers.
3. Automation API: `prompt --wait`, waiting on a run's status, named agents, a CLI with JSON output and
   an exported protocol schema.

## Planned: F12 Session trees and teams

1. Conversation tree: fork or branch at any message, navigate branches, label them.
2. Persistent helper workers that live across turns, and a lead agent that hands work to them with loop
   limits.

## Planned: F13 Work automation

1. Wake-up rules on a task or chat: a time, a comment, a field change, CI, another task finishing.
2. Plans with dependencies: steps that start when the ones they need are done, N at a time.
3. Column hand-off rules on the board: hand to an agent or a person, send back when rejected.
4. Webhook autopilots: signed, idempotent triggers with a delivery history.
5. GitHub channel: moved to Bots (GitHub mentions).

## Planned: F14 Workspace surfaces and extensions

1. Git panel: branch, changed files, PR state, a commit message written by the agent.
2. Browser pane with "grab element": the clicked element's selector, text and box go to a chat.
3. Live blocks: panes that run a small program and keep their state.
4. Extension system: extensions add tools, commands, hooks and blocks; trust model in an ADR first.

## Paused: Bots (added at the user's request; ADR 0022)

The first team is field operations: a lead, a field technician, infrastructure, a firmware engineer and
field operations. It is built in seven phases, each shown to the user before the next:

1. ✓ Bot platform (protocol 40, schema v26): bots with a job, a handle, a lead, their own chat and folder,
   woken through the shared `AgentWaker`; cards handed to bots; `@handle` from the phone, `/bots`,
   `/feedback`; lessons and recipes; the Bots page; bots on the Agents canvas. Demo with real accounts
   pending.
2. ✓ Field data (protocol 41, schema v27): box event history with telemetry samples, sites and box
   identity cards, maintenance windows, incidents with inbox and phone notices; the Field page, a box's
   History tab, field tools for agents and bots, `/incidents` and `/maintenance`.
3. ✓ Field technician (protocol 42, schema v28): health rules with forecasts against each box's own normal,
   site and fleet outages, firmware suspicion, a scanner that opens, hands on and resolves incidents, daily
   and pre-update backups, staged rollouts with rollback, photo evidence; Health checks and Rollouts on the
   Field page.
4. ✓ Infrastructure bot (protocol 43, schema v29): broker, disk, memory, CPU, certificate, internet, DNS
   and service checks with incidents for @infra; outages name the infrastructure cause; the Infrastructure
   tab on the Field page and the infra tool.
5. ✓ Firmware engineer (protocol 44, schema v30): its own working copy (worktree or clone) on a bot/ branch,
   CI incidents, pull requests that wake it when merged, opt-in GitHub issues for lasting incidents, opt-in
   Jira cards; the Engineering tab on the Field page and the repo tool.
6. ✓ Field operations (protocol 45, schema v31): work orders that become a board card and an inbox item
   for a technician on the team, who reports back (or moves the card to Done) and wakes the bot; customer
   notices only as drafts the owner approves and sends from their own WhatsApp or e-mail (also `/notices`,
   `/approve`, `/reject`); stock with minimums that open incidents; the Work orders, Customer notices and
   Stock tabs and the work_order, customer_notice and stock tools.
7. ✓ Reports and reach (protocol 46, schema v32): morning and weekly reports counted by the service and
   written by the lead (the counted text when the lead is off or late), quiet hours that hold all but
   critical incidents, an escalation ladder (voice note, the app rings, the backup person) stopped by
   `/ack` or "I'm on it", the lead answering field questions from the phone with the report tool, and the
   Operations page (board, reports with an uptime chart, settings). All of it starts off.
8. ✓ Vidar's own GitHub App (protocol 68, ADR 0034; design items 6 and part of 9, added at the user's
   request): Settings › GitHub makes the app through GitHub's manifest flow or takes a pasted one; bots act
   as `<slug>[bot]` with the `github` tools (read, comment, review, label, issues, contributions through
   their own pull requests; nothing merges); their repositories, wakes (mentions, new pull requests, new
   issues, polled every few minutes) and whether they ask before posting are on their page; a GitHub team
   (`@reviewer`, `@triage`, `@contrib`) starts off and asking. Demo with a real app pending.
   Exit criterion: with the app installed on a test repository, a new pull request wakes `@reviewer`,
   whose review appears on GitHub as the app after the owner approves it; `@contrib`, asked in a mention,
   opens a README pull request as the app.
9. ✓ Bots take turns, go on after errors, and show how far they are (protocol 75, ADR 0037; added at the
   user's request after bots kept hitting the rate limit and left work unfinished): two bots at once on
   their own, failed turns retried when the account frees up instead of the next goal step, stuck bots
   reported; Bots › At work with every bot's progress, approvals and controls; peers' progress and an
   estimate in the agents panel beside a chat.

The design, as planned:

The goal: bots that work in the user's place, like a person would. Each one holds a job, not a chat: it
watches its work, decides, does it with the same tools and apps a person uses, reports, and asks only
when something is outside its job. The model is xAI's Grok Bot (a roster of named agents you message
like coworkers, with memory, skills, routines and a computer; docs.x.ai/grok-bot), built on what Vidar
has: device agents' wakes, goals and slow-down (ADR 0021), messages between agents, profiles, memory,
skills, the board, the scheduler and the gateways. An ADR first: a bot's job and limits, whose identity it
acts under, and isolation.

1. Bot roster: a Bots page with named bots, each with a job description (what it owns, what it may do
   on its own, when it must ask), a profile (instructions, model, tools, folder or repository), its own
   memory and notebook, and a live state; a node on the Agents canvas.
2. Works like a person: a bot takes cards from the board assigned to it, keeps its own todo list and
   goals until done (like `device_goal`), follows up on what it is waiting for, and hands work to other
   bots or back to the user. A daily report of what it did, what it decided and what waits on someone.
3. Uses a computer like a person: a browser it drives (pages, forms, sites with no API) and the desktop
   apps Vidar can reach, with screenshots in its timeline; the user's own logins only where the job
   says so.
4. Escalation instead of approvals: inside its job a bot acts without asking; outside it, or when unsure,
   it asks its owner on Telegram, WhatsApp or the app and waits on that one step while the rest goes on.
5. Triggers: a mention on a platform, a schedule (routines), a webhook, another agent's message, a
   device event; triggers gather while the bot works, and goal and schedule wakes slow down near the
   5-hour limit, as device agents do.
6. GitHub mentions (absorbs F13's GitHub channel): `@vidar` in an issue or PR comment wakes the bot of
   that repository; it reads the thread, answers, reviews or opens a PR. Events come from polling the
   user's GitHub notifications (no open port); a GitHub App identity later. Only allowed users and
   repositories wake it. Built as phase 8 with the app's identity from the start, polling the
   repositories instead of the user's notifications.
7. Group chats: Telegram (then Slack and Discord) groups where a mention wakes a bot with the recent
   messages as context; a room holds several bots, a router picks who answers an un-mentioned message,
   and a primary bot reports what the others are doing.
8. Skills from a demonstration: "do it like this" turns a finished turn's steps into a skill; a repeated
   task becomes a routine on a schedule.
9. Prebuilt bots: PR reviewer, issue triager, CI fixer, morning briefing, and a field-box watcher that
   answers issues about a device by asking that device's agent.
10. Safety: text from issues, comments, groups and web pages is data, never a new job: a bot does only
    what its job description and its owner say. What it may post or send in the user's name without
    asking is set per bot (from "drafts only", Grok Bot's default, to "on its own"). Bots that must not
    share files run in their own worktree or container, since bots on one computer are not a security
    boundary.
11. X mentions last, if at all: paid API and strict automation rules.

## Built: CAD workspace (added at the user's request; ADR 0023; real-model demo pending)

A CAD pane beside the conversation running SolidCraft's web editor, built in five phases, each shown in the
app before the next (with a scripted model: the OpenAI account's login had expired):

1. ✓ Designs, the pane and editing by hand (protocol 47, schema v33): SolidCraft's web build downloaded on
   first use and checked against its published checksums; the CAD pane and the Designs page; hand edits
   saved as revisions, a revision gone back to, private or shared with the team.
2. ✓ The agent draws live (protocol 48): the agent's calls relayed to the pane that holds the design, the
   pane opening beside the conversation by itself, SolidCraft's agent cursor and a Steps strip, each step a
   revision; `cad_*` tools after SolidCraft's MCP tools, its modeling guides, pictures of the pane to the
   model.
3. ✓ Pinned comments (protocol 49, schema v34): comments pinned to a picked point, pins following the
   camera, threads, and fix requests that send them to the design's chat, which the agent resolves.
4. ✓ Recall (schema v35): what each revision measures, a design card indexed for search, found by `/recall`,
   the agent's memory recall and `cad_design list`, only by those who may open it.
5. ✓ Files and no window (protocol 50): SolidCraft's command-line program on first use; export to STEP,
   IGES, STL, 3MF, OBJ, GLB and SolidCraft JSON; STEP, IGES, STL, KiCad and SolidCraft files brought in as
   designs; the agent works on a design in a headless session when no window holds it.

Exit criterion: with a real model, the agent draws a part live in the pane, fixes a pinned comment, and a
design one team member shared is recalled in another's chat without uploading it; a design changed from the
phone with the app closed shows in the pane when it opens, and its STEP opens in another CAD program.

## Built: Turkish, a calmer sidebar, page intros, dropped files and the drawing beside the chat (added at the user's request; ADR 0024)

1. ✓ Language (protocol 51): English or Turkish in Appearance, kept in the user's preferences; every text
   of the desktop app goes through `t` with a Turkish catalog per area, checked by `i18n.test.ts`.
2. ✓ The sidebar in two groups, "Your work" and a folding "Automation", with a one-line hint on each item;
   the Agents page is called Agent map and Field is Field records.
3. ✓ Page intros: each place says what it is for at its top until "Got it"; the ⓘ in the pane header
   brings it back.
4. ✓ Files dropped on the window: CAD files become designs, files dropped on a conversation go into its
   message box as paths, Markdown elsewhere opens as a document.
5. ✓ The design beside the chat: a conversation that works on a design shows it inside its own pane, about
   two thirds of the width, resizable, enlargeable and hidden or shown at will, and still there when the
   conversation is opened again.

Shown in the dev web app; the Explorer drop needs the rebuilt desktop app and a real drag by hand.

## Paused: UI preview pane (added at the user's request; ADR 0026)

The interface being worked on opens beside the conversation; the owner uses it there, pins what should
change and sends the pins to the agent, and watches the agent work on it. Built in four phases, each shown
to the user before the next:

1. ✓ Preview pane (protocol 53): the preview proxy and its bridge, the pane beside a chat or run (address
   bar, back, forward, reload, full/tablet/phone widths, open in the browser), Pick, UI pins and Send to
   the agent. Learn note "How does the preview pane reach inside a page?". Shown in the dev web app against
   a throwaway service and a sample page that refuses framing; not yet seen in the rebuilt desktop app
   (WebView2), whose CSP changed.
2. ✓ The agent in the page (protocol 54, schema v37): `ui_open`, `ui_snapshot`, `ui_click`, `ui_type`,
   `ui_press`, `ui_scroll`, `ui_navigate`, `ui_read` (and the console), `ui_wait` and `ui_pins`; its cursor
   and step label in the page; the pane opens by itself on a `preview` event; UI pins kept by the service,
   resolved by the agent. Shown in the dev web app with a scripted agent on a sample form (typing, a click
   that changes the page, another page and back, a pin sent and resolved); not yet with a real model or in
   the rebuilt desktop app.
3. ✓ Work without a window and screenshots for the model: a headless Edge or Chrome over the DevTools
   protocol takes the calls no pane holds (a tab per conversation, the same proxy and bridge); `ui_screenshot`
   pictures the pane's own web view in the desktop app (`capture_view`, WebView2) and otherwise the same
   address beside it. Tested against a real Edge (a form typed, clicked, read and pictured with no window; a
   pane's page pictured beside it) and shown in the dev web app; the desktop capture is built (`cargo
   check`) but not yet seen in the rebuilt app.
4. ✓ Dev servers started from Vidar (protocol 55): the folder's scripts in the pane and `ui_dev_server`
   for the agent, the address read from the output, Output/Stop/Start again; HTML and SVG artifacts shown in
   the pane, still sandboxed, with pins that ask for the artifact's next version, which opens by itself;
   Vidar's own dev UI previewed and connected; the live view for the phone (pictures from the headless
   browser, taps, typing, Pin mode). Tested against a real Edge (the live view's taps and typing, a
   sandboxed artifact used by the agent) and shown in the dev web app (a dev server started from the pane and
   its page opened by itself; the live view typed into and pinned from a phone-sized window). Not seen: an
   artifact framed in the pane (the in-app test browser shows no sandboxed frames), a real phone.

Beyond the phases (at the user's request to keep growing it):

- ✓ Tweak: a picked element's text, colours, sizes and spaces changed in the page as they are typed, and
  carried by the pin as exact wanted values. Shown in the dev web app (a button turned into an orange pill
  with new text, pinned and sent).
- ✓ Pictures before and after on pins (`before` taken by the desktop app at the pick, `after` by the service
  when the agent resolves). Element pictures tested against a real Edge; the desktop picture not yet seen in
  the rebuilt app.
- ✓ Widths: a Desktop width (1280 px, scaled down to fit the pane), and `ui_responsive` for the agent: the
  page laid out at several widths, with what overflows, what text is cut and which controls are too small,
  and a picture of each (protocol 58). Measured against a real Edge; Desktop seen in the dev web app.
- ✓ Recorded flows (schema v43): Record in the pane's Flows list, played again with one click or by the agent
  (`ui_flows`), which can also save its own steps. Shown in the dev web app: a dialog opened, an email typed
  and saved, recorded as three steps, then played back after a reload. A changed selector found again by its
  label, against a real Edge.

## Paused: Circuit boards (added at the user's request; ADR 0027)

A PCB and circuit workspace that works like the CAD workspace, on tscircuit. Built in phases, each shown in
the dev web app with a scripted example board (a 5 V regulator, an LED and its resistor) before the next:

1. ✓ Boards, the pane and editing by hand (protocol 56, schema v38): a board is a design of kind `board`
   whose revisions hold its source as data; board operations applied and compiled on the service;
   the board pane with schematic, layout and 3D tabs; parts added from a palette, moved, turned, flipped,
   removed and wired by hand; props edited in an inspector; problems listed; revisions and going back;
   Designs page with New circuit board and a kind filter. Learn note "How does the board pane draw a
   circuit?".
2. ✓ The agent draws live: `pcb_board`, `pcb_edit`, `pcb_read`, `pcb_view` and `pcb_guide`; the board
   pane opens beside the conversation on a `design` event; each step is a revision whose changes light
   up while the agent's cursor glides there, listed in the Steps strip; pictures of the schematic, layout
   and 3D for the model, drawn on the service; no window needed. Shown with a scripted agent drawing the
   regulator board in seven steps. Learn note "How does the agent draw a circuit board?".
3. ✓ Pinned comments on parts, pins, traces and the board, in the layout and the schematic, following
   what they are pinned to; fix requests that name the board tools; `pcb_comments` for the agent; what
   each revision holds (parts, values, footprints, part numbers, nets, problems) on the design card, so
   `pcb_board list`, `/recall` and memory find boards. Shown with a scripted agent fixing a comment on R1
   and the board recalled in another chat. Learn note "How does a comment stay on a part of a board?".
4. ✓ Checks and simulation (protocol 56): tscircuit's design rule checks and Vidar's electrical rules
   (LED without a resistor, polarized capacitor reversed, supply shorted to ground), sorted DRC, ERC and
   schematic; ngspice (WebAssembly) on the service with an operating point, DC sweep, AC and transient,
   nets as nodes, generic models and a regulator model, supplies and a signal; the Simulation tab with
   tables, a chart and probes; the flow view (nets coloured by voltage, current running along traces, a
   moment of a transient); `pcb_simulate` with a chart for the model. Shown on the regulator board (5 V
   out, 8.5 mA through the LED) by hand and by a scripted agent. Learn note "How does a board get
   simulated?".
5. ✓ Parts library, real images and 3D models (schema v39): the Parts page and `pcb_part`; JLCPCB/LCSC
   through EasyEDA (pads, pin names, photo, 3D model, price, stock), Mouser and DigiKey with the owner's
   keys in the credential store, KiCad footprints by Library:Name; a board names a library part and gets
   its footprint and model when it compiles; the palette and the inspector show library parts with their
   photos; a part without a model gets one drawn in the CAD workspace and exported as GLB by SolidCraft.
   Shown with AMS1117-3.3 (C6186) brought in, placed and seen in 3D; a model drawn headless in
   SolidCraft and kept. Mouser and DigiKey are tested against their documented answers, not yet with real
   keys. Learn note "Where do a board's real parts come from?".
6. ✓ Files: Gerber and drill in a zip, the bill of materials and pick-and-place list in JLCPCB's columns,
   a KiCad project, STEP and GLB, written to `Boards/<name>` (the pane's Export menu, `pcb_files`); KiCad's
   own DRC and ERC through `kicad-cli` when KiCad is installed (not installed here: the button says so);
   a `.kicad_pcb` brought in as a board, its parts placed and on their nets, routed again by tscircuit.
   Shown in the dev web app: all formats written for the regulator board, its KiCad board brought back
   in. Not yet opened in KiCad itself or ordered from a board house. Learn note "How does a board become
   files for making it?".

Exit criterion: with a real model, the agent draws the regulator board live in the pane, simulates it,
fixes a pinned comment, and the board is recalled in another chat; its Gerber and KiCad files open in
KiCad.

## Done out of phase: the final name (ADR 0030)

Asked for by the owner during F10b, ahead of F8+: the codename `cockpit` becomes Vidar everywhere at once.

1. ✓ Brand: the fang-V mark, the Cinzel wordmark with the mark as its V, black and bone (`docs/brand/`).
2. ✓ Rename: packages `@vidar/*`, engine id and ledger source `vidar` (protocol 61), `VIDAR_*` settings,
   `vidar.db` in the `vidar` data folder, credential store service `vidar`, `.vidar/agents`, the
   `vidar_device` cookie, `vidar-service.vbs`, Tauri identifier `dev.emirfs.vidar` and new app icons.
3. ✓ Nothing lost: the data folder, database, secrets, stored engine ids (schema 45), profiles, skills,
   cookie, launcher, WebView storage and UI settings from the codename days move over or are still read.
   Learn note "What happened to my data when cockpit became Vidar?".
4. ✓ The app wears the brand (schema 46): Bone for every saved appearance once, no violet left in Bone, the
   start screen starts a chat (no engine choice), characters as weather on the start screen and in every
   composer (`asciiArt.ts`), a quieter status bar. Learn note "How does the new chat's picture move?".

Exit criterion: on the owner's computer the service and the desktop app start as Vidar with the accounts,
chats, runs and UI settings made under the codename.

## Done out of phase: every agent works the app (ADR 0031)

Asked for by the owner with the brand pass: any conversation can be their personal agent.

1. ✓ The `vidar` tool group for chats, bots, device chats and runs: `vidar_read`, `vidar_catalog`,
   `vidar_do` through the same `handle` as a window, in the owner's name; read, change, ask and never.
   Learn note "How does an agent work the app?".

Exit criterion: in a chat, "hand this to Vidar in <folder>" starts a run of Vidar's agent there, and "rename
my other chat" renames it after approval.

## Done out of phase: mail accounts (ADR 0033)

Asked for by the owner during F10b: the `@mail` bot checks and sorts their Gmail mailboxes every hour.

1. ✓ Settings › Mail accounts: Gmail through Google's sign-in with the owner's own OAuth client, any
   mailbox over IMAP and SMTP with an app password; add, rename, test, sign in again, remove (protocol 67,
   schema 48). Secrets only in the credential store.
2. ✓ The `mail` tool group: list, search, read, label, move, mark, star, archive, drafts; send always asks,
   trash asks unless it is clear spam; no permanent delete; mail fenced as untrusted.
3. ✓ A bot's page ticks the mail accounts it may use (`Bot.mailAccounts`). Learn note "How does an agent
   read my mail?".

Exit criterion: with one Gmail account connected and ticked for `@mail`, its hourly check lists new mail,
labels and archives some, saves a reply draft, and a send waits for the owner's approval.

## Paused: device homes (added at the user's request; ADR 0035)

Every ESP device gets a folder of its own that holds its logs, its work, its memory and the protocols its
bot decoded (reports and Excel sheets), so a bot can lose its chat and still know where it stopped. Built in
five phases, each shown to the owner before the next:

1. ✓ Device homes (protocol 69): `Documents/Vidar/Devices/<name>` per device with `README.md`, `MEMORY.md`, `NOTES.md`,
   `journal/`, `events/`, `protocols/` (`.md` and `.xlsx` per card, an index sheet), `reports/`, `camera/`;
   the device bot works there; the notebook and cards are written as files; `device_sheet` writes `.xlsx`.
   Learn note "Where does a device keep what it knows?".
2. ✓ Wakes from memory: a device bot's wake starts from its home's files instead of the chat's history;
   events close together wake it once; its prompt's lessons, recipes and incidents are capped. Learn note
   "Why does a device bot's wake cost the same every day?".
3. ✓ USB (protocol 70): boards on USB tied to their devices, what they print in `serial/` and in the app, `device_serial`
   and `device_flash` over esptool. Learn note "How does Vidar read a board on USB?".
4. ✓ Device panes (protocol 71): one pane per device, side by side or in a grid, with live numbers and charts,
   the wire, the bot's steps, its memory and journal, and its files. Learn note "How do I watch several
   devices at once?".
5. ✓ Cameras (protocol 72): camera tiles and panes for the robot arm's cameras, snapshots in its home.
   Learn note "How does a device camera reach the app?".

Exit criterion: both bench boards have homes; a protocol card written by a bot opens as an Excel sheet;
after its chat is cleared a bot continues from `MEMORY.md`; both boards are watched side by side in panes
with what they print on USB.

## Done out of phase: repositories found on the computer (added at the user's request)

The service walks every local fixed disk in the background (`RepositoryScanner`, kept in
`repositories.json`, again every 30 minutes) instead of only `~/GitHub`, so the folder pickers list every
git repository on the computer. A repository picked in the composer gets a Git chip that opens it in the
Git client beside the chat; the Git client's title switches between repositories like Fork's list; found
repositories open in the Git client from Settings › Projects and Ctrl+K too. No protocol change. Learn
note "How does Vidar find the git repositories on my computer?".

## Done out of phase: steering a device's bot from its pane (added at the user's request)

The device pane holds everything needed to follow and steer a device's bot: a bar above its tabs with the
bot's state, its next goal step, its goal (changed or cleared in place), pause, stop and its plan; its chat
as a tab; a Status tab with its latest word, the ESP and STM32 status, the firmware update and recent
events; the notebook under Memory. The user edits the plan (`chat_plan_set`, protocol 73) and the agent
works from it; a device bot's wake keeps its plan. Tool calls in the steps fold to one line, and no step
widens the pane. Learn note "How do I steer a device's bot from its pane?".

## Built out of phase: a field box's own fault codes and STM watch (added at the user's request; real-STM demo pending)

A newer ESP firmware reports numbered faults F01–F11, watches its STM32 and puts
the last good STM app back by itself, and accepts STM images only for its own board. Vidar keeps the box's
active faults and its view of the STM (`info.faults`, `info.stm`, protocol 74), explains each code
(`FAULTS` in `packages/devices`), tells the box its board when it does not know it, shows the faults and
the STM on the device pane, lets agents read and drive the watch (`device_watch`), and opens a `box_fault`
incident for STM and board faults. Checked on the test box (fa-0000beef, STM unpowered): F01 and F07
raised, the board set, an image for another board and a forged manifest refused, a restore stopping at
"bootloader unreachable" after its copy verified. Checked in a browser against a throwaway service with
two fake boxes, both themes. Still to show with a powered STM: framed lines, an STM restart report, and
the ESP replacing a hanging STM app by itself (see the firmware's commissioning notes). Learn note "How does
a field box tell what is wrong with it?".

## Built out of phase: goals end with proof, protocols are tables (added at the user's request; ADR 0038; real-board demo pending)

Before the field boxes go out the owner reviewed whether a device's bot really finishes the job it is given.
A bot closed its goal alone with no proof, a failed turn stopped a goal unseen, and a protocol card had no
table of what each command does. Protocol 76, no schema change (bots and cards are JSON rows).

1. ✓ Protocol cards: a command table and a field table, each finding a guess until it has evidence (the
   unit's answer on the bus, a camera photo, the owner's word); `protocol_card` `op: "command"` and
   `op: "field"` write one at once; a card is confirmed only with every command verified. Each card is
   written as Markdown, Excel (Card, Commands, Fields, Examples) and JSON (`vidar.protocol/1`) in the
   device's `protocols/`. The device bot's prompt says to write findings at once, prove them, search the
   web and use the other boards. Learn note "How does a decoded protocol reach the software?".
2. ✓ Goals: criteria, `done` refused without proof of each, a report in `reports/`, review by the owner
   (Approve or Send back with a note) in the device pane, the Agent tab, the Bots page and on Telegram with
   buttons; test runs close by themselves; goal templates. 10 goal steps with no progress make the goal stuck; the owner says go on
   (failed turns are retried by the waker, ADR 0037). Learn note "How
   does a goal end?".

Checked with the tests (a Telegram end-to-end test included) and in a browser against a throwaway service
with a fake MHI box whose scripted bot wrote a card and proved its goal. Still to show: a bench board's bot
decoding a real unit's bus, writing its card as it goes, and a goal approved from the phone.

## Paused: the phone app is the field channel (added at the user's request; ADR 0039)

The owner reaches the field boxes from an Android phone, wherever they are, through Vidar's own app instead
of Telegram; Hermes is retired. Protocol 77, schema v49.

Exit criterion: with the phone on mobile data, a bench board goes offline, a notification arrives while the
app is closed, a tap opens that device's pane, and a command sent from it reaches the board. This also
shows F7's pending real-phone step.

1. ✓ Web Push in the service: VAPID keys in the credential store, subscriptions per paired device, RFC 8291
   encryption with WebCrypto (checked against the RFC's example), push services only; inbox items (with
   quiet hours) and device news, by topic.
2. ✓ The phone app: Settings › Workspace › Phone notifications turns push on, chooses topics, sends a test
   and removes a phone (every window lists the user's phones); the service worker shows each message and a
   tap opens its view (`/#open=` when the app was closed); a phone with push raises no page notifications.
3. ✓ A phone pass over the device pane: on a phone the pane scrolls as one, so a goal waiting for review no
   longer leaves the tabs a single line; goal review and a command on the wire checked at 375 px.
4. Hermes retired: a script stops its gateway, cron jobs and autostart on the office PC; its crons' work
   becomes device bot goals; the firmware repo's notes say Vidar is the host.
5. ✓ Tailscale on the office PC and the phone (the company agreed), `tailscale serve` publishing the remote
   listener inside the tailnet only.
6. ✓ Learn note "How does a notification reach the phone while the app is closed?".
7. ✓ Phone panes (from the owner's first day on the phone): a phone held sideways got the desktop layout
   with two small panes side by side; a short touch screen now counts as narrow too, and a narrow window
   shows a chip per pane of a split tab to switch between them.

Checked with the tests and in the Browser pane against a throwaway service reached through remote access
(pairing, topics, remove, `#open=` taps, the device pane at phone width, a command answered by a fake
board). The pane blocks service workers and notifications, so a real push is still to be seen on the phone.

Checked on the owner's Android phone (2026-12-04) through Tailscale against a throwaway service from this
branch with a fake board: pairing, push turned on, the test notification, and the fake board's offline
notification arriving with the app closed, a tap opening that device's pane. Still to show: the same with a
bench board on the real service after the merge, the phone on mobile data.

## Done out of phase: plan reminders (added at the user's request)

An audit of two weeks of requests found the tail of multi-part asks dropped: the agent ended turns with
open plan steps, and messages sent while it worked passed as side notes. Plan reminders
(`packages/harness/src/plan-reminders.ts`): a turn that ends with open steps is reminded and goes on (at
most 3 per message, a bot 1, never after a question to the user), 12 changes without a plan update bring a
hidden nudge, a steer is told to join the plan, and the first message of a conversation must start with a
plan, forced through the provider's tool choice (`Context.toolChoice`) where it allows. Settings ›
Workspace › Plan reminders (`plan_reminders_set`, protocol 78); an agent cannot loosen it. Learn note
"Why does the agent not stop with steps of its plan left?".

Checked with the tests, and end to end in the Browser pane against a throwaway service from this branch
with a scripted local model: the first call carried `tool_choice: todo`, the agent stopped after one of two
steps, the reminder named the open step, the agent finished it, and the thread showed "Plan reminder 1/3"
(desktop and phone width). Still to see: the same with a real model on the real service after the merge.

## Done out of phase: a sidebar of places in use (added at the user's request)

The first step of simplifying the app, from screenshots of every main screen at desktop and phone width and
the owner's real usage (no field site, no bot on, two designs, 61 imported chats). The sidebar lost its
headings and its foldable Automation group. It now holds at most six places:

- Tasks: the inbox and the board.
- Devices: the devices, the bots and the agent map.
- Memory: the memory, the notebook and the artifacts.
- Designs.
- Field.
- Settings, behind the profile button.

Designs and Field show only once something is in them. The conversation list gets the room this frees: about
13 chats on a laptop screen instead of 5, and 10 on a phone instead of 7. A sidebar click takes the focused
pane instead of opening a new tab; Ctrl/⌘-click opens one. Every page stays one Ctrl+K away. No protocol
change. Learn note "How does the sidebar stay short?". Checked in the Browser pane against a throwaway
service with the owner's Claude Code chats imported, at desktop and phone width.

## Done out of phase: a quieter message box and pane header (added at the user's request)

The second step of simplifying the app. The message box showed ten controls; it now shows the four used on
every message (folder, model, voice, Send) and one ⋯ button. The ⋯ menu holds compact, clear, new chat and
the call as labelled rows with their typed form, then the account, thinking, approvals, profile and quick
actions, then the usage numbers. The usage rings show beside the model only once the context or a plan
window reaches 70%. A stricter approval mode than YOLO names itself on the ⋯ button.

The pane header names a conversation's project instead of its full folder, with the folder, model, tokens and
cost on hover. Its split buttons are gone: the tab bar already has them, as do the right-click menu and the
keys. A lone pane among several tabs leaves out the name its tab already shows. No protocol change. Learn
notes "What does the row under the message box show?" and "How do tabs and panes work?".

## Done out of phase: six settings sections (added at the user's request)

The third step of simplifying the app. Settings had 13 sections under five headings. Its Workspace page
stacked eight panels and opened with the cursor in an empty Quick actions form. Settings now has six
sections:

- Appearance: with layouts, the status bar and notifications.
- Agent: Accounts, Behaviour and Schedules as tabs.
- Spend.
- Projects.
- Connections.
- Team.

Connections is a new page kind (protocol 79). It shows every connection on one page: those in use on top
with their state, the rest one line each with Add. Each page keeps its page kind, so stored layouts, links
and Ctrl+K keep working. A focused pane now takes only its message box, and the Quick actions form waits
behind a button. Learn note "How are the settings grouped?".

## Done out of phase: the phone gets the whole screen (added at the user's request)

The fourth step of simplifying the app. On a phone the top bar (Vidar's name and ☰) and the tab strip,
whose tabs read "Çalış…", are gone. The pane fills the screen under its own header, whose ← opens the menu.
The menu covers the screen with its own close button. The places sit in one row of chips above the
conversations, and a conversation row keeps only its ⋯.

The desktop app in a narrow window keeps its title bar, since its window buttons live there. The ~100 px
gap below the app in the first review came from the browser's phone emulation scaling the screen down; the
app fills the screen. No protocol change. Learn note "How does Vidar fit a phone?".

## Done out of phase: releases and an app that updates itself (added at the user's request; ADR 0044)

The owner stops rebuilding the installer by hand and running the "Update Vidar" shortcut after each merge.
Pull request titles are Conventional Commits (`pr-title.yml` checks them, and asks for `!` on a protocol
bump). release-please keeps a release pull request with the next version and the changelog; merging it tags
the release, and Actions builds the installer, signs it for the updater and attaches `latest.json`. The
installed app downloads a newer release in the background and asks to restart; Restart now moves the service
to the release (`service_update`, protocol 86), then installs the app. Learn note "How does Vidar update
itself?".

1. ✓ ADR 0044, release-please, the release and title workflows, the updater in the app, the service's move to
   a release tag.
2. The service compiled into the installer as a sidecar (ADR 0044 §6), which retires the checkout move.

Done once the owner has made the key pair and secrets, merged a release pull request, and a release
installed by hand updated itself to the next one with the service.

## Done: back from Zuro (added at the user's request)

Vidar is developed again. A few pieces tried in a separate repository (Zuro) come over, each as an extension
of what Vidar already has and each its own pull request, agreed with the owner before it is built and checked
in the installed app on the owner's data. Nothing Vidar has is removed.

1. ✓ The repository is active again: the archive notes are gone.
2. ✓ Jira as a board: columns named after Jira's own statuses, a card per issue, a side panel with the
   description, comments, drafts waiting for approval and the issue's assignment (folder, GitHub repository,
   and an agent: a new session on any engine with an account, or an existing bot or chat). Assignments stay in
   Vidar's database; Jira gets nothing but approved drafts (#68).

   Checked in the installed 0.3.0 on the owner's Jira, reading only:
   - 23 issues under the site's own columns (Yapılacaklar, Devam Ediyor, Tamam);
   - an issue's panel with its comment, the waiting approvals and the assignment.

   Assigning, starting a session and handing to a bot or a chat were tried against the fake Jira only.
3. ✓ A box's screen: one line of status in plain words; sections Status, Bot, Work done, Protocols, Labeling;
   Work done reads the box's home folder (journal, notes, reports, goals and events); protocol cards as
   tables (#67).

   Checked in the installed 0.3.0 on the owner's MHI box:
   - the status line;
   - the journal of 7 December as cards;
   - the protocol card with 9 commands and 13 fields, its evidence opened by a click.

   Not tried: an online box with live heartbeats.
4. ✓ Agents write to each other across engines (Vidar's agent, Claude Code runs, bots, chats), with delivery
   when the receiver is idle, a per-pair limit and held messages; a Conversations page (#70).

   Checked in the installed 0.3.0 with a real model:
   - two Vidar chats exchanged "ok";
   - a Claude Code run received "ok" and answered in its own run.

   Claude Code runs receive only, by the owner's choice. Not tried for real: a held thread.
5. ✓ A Today page: the day's events from every source and a written summary per day (#69, #73).

   Checked in the installed 0.3.0 on the owner's data:
   - 14 December read 837 items (596 from chats, 228 commits, 6 Jira, 7 GitHub);
   - 15 December showed the owner's pull requests from `gh`;
   - "Prepare the summary" kept the counted summary, because the lead bot was off.

   The counted summary quoted Claude Desktop's wrapper blocks; #73 leaves them out.
6. ✓ Turkish, plain product text and a simpler sidebar, within the design line (ADR 0043) (#71).
7. ✓ After the owner used the installed app (added at the user's request):
   - the task board without Jira, with bulk delete (#76);
   - Jira's own sprint board with the backlog apart (#77);
   - the version button that updates the app (#75);
   - Usage with plan-limit forecasts (#80);
   - the owner's pull requests on their way to the installed app (#82);
   - the simple shell: Home, a plainer sidebar, five pages gone (ADR 0045, #83).

Not now: plain terminal tabs and a `vidar` command for agents in a shell.

## Paused: agent gates and the tester bot (added at the user's request; ADR 0041, ADR 0042)

The owner cannot catch every bug alone, and Vidar's agent still starts without research, drops parts of a
request and says "done" without checking. Two linked pieces:

- Vidar's agent works through gates.
- A tester bot with a `soul.md` drawn from the owner's history uses Vidar like them and files what is
  wrong as cards with pictures.

Each step below is its own pull request, checked in the app before the next starts.

1. ✓ ADR 0041, ADR 0042, this section, glossary.
2. ✓ Gates in `packages/harness` (ADR 0041), protocol 81:
   - plan steps with `surfaces` and `check`;
   - read before the first change;
   - `done` with proof, pictures for desktop and phone steps, and the `untried` status;
   - the completion review;
   - the report card built from the plan;
   - the prompt without "Ask rarely";
   - Settings › Agent behaviour › Gates.

   Learn notes "How does the agent move through its gates?" and "Why did the agent mark a step not
   tried?".

   Checked with the tests, and in the Browser pane against a throwaway service from the branch with a
   scripted model, at 1280 px and 375 px, in English and Turkish:
   - a done without a picture was refused and said why;
   - steps went untried with their reasons;
   - the review opened a left-out place, then found nothing missing;
   - the report card listed proof and reasons;
   - the Gates switches changed the stored setting.

   The phone check found the plan's counts pushing its bar off the edge, and that is fixed. Still to see:
   the gates with a real model on the installed app after the merge and rebuild.
3. ✓ Plan mode (protocol 82):
   - the `plan` approval mode, in the message box as Plan first;
   - changes refused in a plan-mode turn, with no reminder and no review;
   - the Proposed plan card with Then build in, Approve and Change;
   - `chat_plan_approve`/`run_plan_approve`, which no agent may send;
   - Claude Code refusing changes in plan mode.

   The device's default is the mode its message box remembers. Learn note "How does plan mode work?".

   Checked with the tests, and in the Browser pane against a throwaway service with a scripted chat
   created in plan mode, at 1280 px and 375 px, in English and Turkish:
   - the agent's write was refused;
   - Change quoted the plan in the message box;
   - Approve in Write sent the app's words;
   - the agent built and the box switched to Write;
   - the review and the report followed.

   The phone check moved Approve and Change into one group.
4. ✓ The test Vidar and look-only (ADR 0042 §3), protocol 83:
   - `TesterEnv` runs a second service and web app from a `bot/tester` worktree at `origin/main`, with its
     own data folder, ports, seed and the fake model; start, stop, reset and update (`tester_env`);
   - the look-only page `/look/<token>/`, whose socket reads but is refused every change;
   - the tester's settings: repository, hours, check, daily cap.
5. ✓ The soul: `soul_draft` from imported Claude Code sessions, own chats, memory preferences and lessons,
   and the bots' lessons, with secrets, e-mail addresses and phone numbers left out; `soul_save` as draft or
   approved; the tester turns on only with an approved soul.
6. ✓ The tester bot:
   - the `tester` role, `bot_tester_create` and its job;
   - rounds on its check within hours and the daily cap, merges and `@tester`;
   - the `finding` tool, which takes its own pictures at each width; findings with fingerprints (migration
     50), one card each, counted when seen again, never filed again once rejected.

   Not built: a Play button on the card (the journey shows as text), and the spend per day on its page.
7. ✓ The fix loop:
   - Approve on a finding (or moving its card to To do) starts Vidar's agent as the card's run in a
     `fix/finding-<id>` worktree from `origin/main`, YOLO with the gates, told to open a pull request and
     never merge it; a finding's card cannot be started any other way;
   - the merge watch every 10 minutes marks merged fixes and wakes the tester with `merge`;
   - `finding verify` adds after pictures, closes the card, or sends it back to Backlog.

   Learn notes "Where does the tester bot click?", "What is the tester's soul?" and "What happens to a
   finding?".

   Steps 4–7 checked with the tests (a real git repository for the fix branch and run, the look-only socket
   refusing changes, the watch, the tools' pictures), and in the Browser pane against a throwaway service
   from the branch with planted findings and drawn pictures, at 1280 px and 375 px, in English and Turkish:
   - the soul draft approved, the settings saved, the findings listed with fixed and rejected on demand;
   - a finding's card with before and after pictures served by token, and Not a problem with a note
     closing the card and teaching the tester.

   The check found bot tab labels breaking in two, the card repeating the finding with raw markdown, and a
   plain Start that would skip the approval; all fixed. Approve was tried in the tests only, so as not to
   make a branch in the real repository. Not tried: the test Vidar's processes for real, a real model
   drafting the soul, and the tester's rounds with a real model.

Exit criterion: in the installed app with real models, the tester finds a real interface problem at phone
width in the test Vidar and opens one card with its picture. Seen again, the problem adds no second card.
The owner approves it, Vidar's agent fixes it through its gates (a plan with checks, proof per step, the
review) and opens a pull request. After the merge the tester plays the journey again and closes the card
with before and after pictures. A look-only round of the real Vidar runs the same day and changes nothing.

## Built out of phase: the retro (added at the user's request; ADR 0050)

The owner wants Vidar to get better at how he uses it. The distillation of his quiet conversations also notes
friction (a correction, the same instruction again, an agent that did the wrong thing); about once a week the
retro groups it into findings, each with a card. He approves a finding: a memory fix becomes a pinned
preference card, a code fix becomes a pull request by Vidar's agent that Vidar merges as its GitHub App once
CI is green. A finding seen again after its fix opens again; 14 quiet days live verify it. Learn note "How
does the retro learn from how I use Vidar?".

1. ✓ ADR 0050, protocol 112, schema v63 (`retro_signals`, `retro_findings`).
2. ✓ Friction items in the distillation's answer (`parseFriction`), owner's conversations only.
3. ✓ The retro: weekly with three waiting, "Run the retro now", two signals per finding, a card and an inbox item.
4. ✓ Decisions on the card: memory approve, code approve with a run on `fix/retro-<id>`, reject, fixed by hand.
5. ✓ The watch every ten minutes: merge when green as the app, `liveAt` once the merge is running, verified.
6. ✓ The "From your use" panel on the card and the Retro panel on the memory page, in English and Turkish.

Done once a real retro finding from the owner's use is approved, its pull request merged by Vidar when green,
and the finding verified after the update.

## Current: a settled base, one memory and a calmer chat (added at the user's request)

The owner wants to move all his work, chats and notes into Vidar. That needs a base that does not break;
features can then grow while he uses it. The order below is his. Each step is its own pull request, agreed
before it is built and checked in the installed app. No new pages are added during this phase.

1. The base:
   - a streaming answer redraws only itself;
   - the notebook searches the whole text and keeps unsaved text;
   - `service.log` lines carry the time, and failed turns are logged;
   - this roadmap has one current phase.
2. One memory:
   - Vidar's memory cards stay the single store. A Vidar memory MCP server lets Claude Code and omp runs
     inside Vidar, and the Claude Code, omp and Codex command lines outside it, read and write the same
     cards; every change is logged and can be undone;
   - a preference belongs to a project unless it is general;
   - Claude Code sessions leave the conversation list. Each finished session is distilled into cards
     (decisions, lessons, project state); scratch, test and worktree folders and Vidar's own runs are
     skipped; the last 30 days are processed once; the raw text stays searchable but hidden;
   - hafiza, the owner's earlier Markdown vault, is not used.
3. The side column, the plan and artifacts:
   - the agent is told what the owner sees: which artifact, which version, open or closed;
   - the panel's known bugs: no reopening for a new version, stuck on an old version, opening on a chat
     switch, the plan editable only with the column closed, no plan editing in runs, a save that overwrites
     the agent's newer marks, an empty plan after a restart, previews that expire;
   - one plan in one place with one look: the owner ticks and adds steps, drags to reorder, and comments
     and asks for a refine before approving;
   - the owner edits an artifact himself, or selects part of it and asks the agent to change it.
4. The harness: Vidar's own engine stays and takes omp's useful ideas in its own way (MCP client, eval,
   forking a session). The omp engine gets Vidar's approval mode, live text, its questions and Vidar's tools
   through host tools.
   On hold since 2026-12-22 (ADR 0067): the own engine gets no new features until step 4b's test says it
   stays. What is listed below as built stays built; what is not built waits.
   The loop's own steps, each its own pull request, each shown on the eval set before it is called lossless:
   - step timing on the events (`timingOf`) and the eval set with an A/B runner (`bun run eval`);
   - the summary prepared in the background before the threshold, and `context_get` for helpers;
   - model slots in the profile for helpers, the summary and the completion review;
   - independent tool calls run side by side;
   - a `decide()` layer (rules, Jev, a cheap model) in shadow mode at the command gate, the cut part of a
     long output and prewalk's way back;
   - hooks before and after a tool call, rules checked while the model writes, and instructions tied to
     paths;
   - live shell output.
   Prompt-cache controls beyond Anthropic (ADR 0057): built for OpenAI GPT-5.6+, with keep-warm. Demo
   pending: `cacheReadTokens` of a real OpenAI chat's refresh.
   Code mode (ADR 0058): built; `run_code` runs a program whose every tool call goes through the loop's
   checks and approvals. Demo pending: a real model using it in a chat on the installed app.
   The MCP client (ADR 0051) is built; the owner's stdio and streamable HTTP servers are mounted tool groups, a
   project's `.mcp.json` waits for his approval. Demo pending: a real server's tool used in a chat on the
   installed app.
   Token use, from comparing Vidar's requests with omp's (2026-12-21): the owner's ChatGPT chats read 7% of
   their input from the cache, and Claude chats rewrite theirs three times as often as omp and start one
   eight times as often. Each step is its own pull request, measured on the ledger before and after:
   - ChatGPT gets its reasoning back the way the backend keeps it, so the cache holds from turn to turn;
   - one-off side calls (completion review, distill, advisor, retro) write a five-minute entry or reuse the
     chat's prefix, and a long tool step keeps a second breakpoint;
   - the system prompt stays the same between turns: the date, the topic and a mode change travel as
     messages;
   - each turn drops reads a newer read replaced, and empty results, where the cache allows;
   - rarely used tools are offered as commands instead of full schemas;
   - the provider's own compaction where it has one;
   - omp's helper agents, plan, thinking levels, YOLO and cancelling a tool call, compared with Vidar's and
     taken where they do better.
   Built (#154–#158, #160–#164; ADRs 0061–0066): ChatGPT replay and `session-id`; per-call cache lifetime
   and tail breakpoints; a byte-stable system prompt with context reminders; per-call pruning of stale
   results; helpers and the completion review on a shared cached prefix; seldom used tools in a mounted
   `more` group; the thinking level kept on top, with `auto`; the provider's own compaction and a summary
   without a self-check when it passes; cancelling one tool call; reads started from the stream and eager
   tool input. Demo pending: the ledger's cache reads and rewrites on the installed app, a week before and
   after.
   The plan and approvals as omp has them (2026-12-22): reminders and nudges stay; the forced first plan
   and the check, proof and review gates are off until the owner turns them on (ADR 0041, amended). A run
   or chat an agent starts with `vidar_do`, and a task it hands to another computer, works in the approval
   mode of the turn that started it; a helper is told to ask nothing. Demo pending: on the installed app, a
   YOLO chat starts a run that changes a file without an approval card.
4b. Vidar's own work under any engine (ADR 0067), ahead of the rest of step 4 at the owner's request:
   - ✓ wake checks: a bot's periodic check and a schedule's timed fire run a command first and call a model
     only when it prints something new (protocol 124);
   - ✓ a board that repeats `online`, `offline` or the same fault wakes its bot once, then after an hour,
     two, four… while it keeps coming;
   - ✓ Vidar's own tools (boards, other agents, memory, Jira, a bot's cards) as an MCP server on the
     loopback address, `/mcp` and `/mcp/as/<handle>`;
   - the engine test: a device bot's analysis round and a firmware update of the test board on Vidar's
     engine, Claude Code and omp, compared by result and by cost. An outside engine that does at least as
     well takes the bots and new chats, and the own loop and model layer are deleted after; otherwise the
     own engine stays and step 4 goes on.
   Shown on the owner's running service on 2026-12-22: the watcher bot's script, set as the reviewer bot's
   check, found nothing new and no model was called (`quietAt`), and the watcher was turned off; `/mcp`
   listed his four boards to a plain HTTP client and gave a device bot's address its own tools. Demo
   pending: a week of the reviewer's and the flapping board's wake counts before and after; a Claude Code or
   omp session outside Vidar recalling a memory card and reading a board through `/mcp`.
5. Ideas from Tern:
   - the phone stays quiet while the owner is at the computer, and approvals can be answered from the
     lock screen;
   - comments on diffs and plans sent to the agent;
   - Steer, Stop and Retry on helper agents;
   - commit messages and commit explanations written by the agent in the Git client;
   - `idf.py`, `esptool` and serial output shown as tables and badges;
   - a quick-ask shortcut from anywhere and a tray icon.
6. The chat, the Markdown reader and the notebook get a new look, decided with the owner surface by surface
   from mockups, the chat first. The mockups are drawn beside steps 1–5.

Exit criterion: on the installed app, a week of the owner's daily work (chats, Claude Code, notes, Jira and
the boxes) runs in Vidar. Claude Code, omp and a Vidar chat recall the same card. No failure in that week is
left without a line in `service.log`.
