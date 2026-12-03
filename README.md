<img src="docs/brand/vidar-wordmark.svg" alt="Vidar" width="240">

> Says nothing. Finishes everything.

[![ci](https://github.com/Emirfs/Vidar/actions/workflows/ci.yml/badge.svg)](https://github.com/Emirfs/Vidar/actions/workflows/ci.yml) [![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Vidar is a personal AI workspace. One always-on local service runs coding agents, chats, automations and
chat gateways, and records every token they spend. You reach it from a desktop app, from your phone (PWA),
and from Telegram or WhatsApp.

![Vidar's start screen: the sidebar, a new conversation and the composer](docs/images/vidar-home.png)

<sub>The start screen of a fresh install, before a model account is added.</sub>

## Why

Daily work with AI is spread over tools you cannot change: a terminal, several coding agents, a messaging
bot, a token tracker. Vidar owns the shell, the data model and the extension points, and treats agents as
swappable engines. Runs render as messages, tool calls and approval cards, not as a raw terminal.

## Features

- **Agents and runs.** Claude Code (through the Claude Agent SDK), omp (RPC mode) and Vidar's own agent
  (`packages/harness`) behind one engine interface. Runs keep working when every window is closed, take
  follow-up messages while busy, and ask for approval before risky actions.
- **Chats.** Conversations with Vidar's agent on any provider: API keys, subscription logins or a local
  server (Ollama, LM Studio). Accounts rotate and fall back when one is spent. Artifacts (HTML, SVG,
  Markdown, Mermaid) open beside the conversation.
- **Token ledger and budgets.** Every model call is counted, including Claude Code and omp sessions run
  outside Vidar (read from their logs). Budgets alert, hold calls back or fall back to another model.
- **Work.** Tasks on a board, an inbox for results, approvals and questions, schedules and autopilots,
  a notebook, a memory store, and an optional Jira Cloud link.
- **Bots and agent teams.** Named bots with a job, a model and their own lessons and skills, which can
  message each other and hand work along.
- **Devices (ESP32).** Internet-connected boards talk to Vidar over public MQTT brokers, every message
  encrypted with the board's own AES-256-GCM key (the device protocol is defined by the device firmware,
  not by this repo). Live status, commands, signed firmware updates, camera photos and a device agent per
  board.
- **Mail.** IMAP/SMTP mailboxes, with Gmail sign-in.
- **CAD and circuit boards.** A CAD pane built on [SolidCraft](https://github.com/tangency-labs/solidcraft)
  and a circuit board pane on tscircuit, both editable by the agent, with revisions and comments.
- **Developer tools.** A Git client, a UI preview pane, a Markdown reader and a GitHub App identity for
  the agent.
- **Reach.** Telegram and WhatsApp (Baileys or the Cloud API), voice notes and speech (whisper.cpp),
  remote access for the phone PWA, team mode with roles, and a second PC as a worker. Every channel is
  optional.
- **English and Turkish** UI, light and dark themes.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    D["Desktop app<br/>(Tauri + React)"]
    P["Phone PWA"]
    G["Telegram / WhatsApp"]
  end
  subgraph S["Vidar service (Bun)"]
    WS["WebSocket API<br/>packages/protocol"]
    E["Engines<br/>packages/engines"]
    H["Vidar's agent<br/>packages/harness"]
    L["Model layer<br/>packages/llm"]
    LG["Ledger and budgets<br/>packages/ledger"]
    GW["Gateways<br/>packages/gateways"]
    DV["Devices<br/>packages/devices"]
    DB[("SQLite")]
  end
  D & P <--> WS
  G <--> GW
  WS --> E --> H --> L --> LG
  E --> CC["Claude Code / omp"]
  L --> M["Model providers<br/>(APIs, local servers)"]
  DV <--> MQ["Public MQTT brokers"] <--> B["ESP32 boards"]
  LG --- DB
```

The service holds all state and runs without any window open. Clients speak only the messages defined in
`packages/protocol`. Secrets live in the OS credential store, never in the repository or the database.

| Path | Role |
| --- | --- |
| `apps/service` | Bun service: engines, runs, ledger, schedules, gateways, devices |
| `apps/desktop` | Tauri + React UI, also built as the PWA |
| `packages/protocol` | WebSocket message types, the single source of truth |
| `packages/engines` | Engine adapters normalised to one run-event model |
| `packages/harness` | Vidar's own agent loop and tools |
| `packages/llm` | Provider APIs, accounts, rotation and fallback |
| `packages/ledger` | Usage records, log readers, budget arithmetic |
| `packages/gateways` | Telegram and WhatsApp |
| `packages/devices` | MQTT client, device protocol, firmware updates |
| `packages/voice` | Speech to text and text to speech |

## Quick start

Prerequisites: [Bun](https://bun.sh); for the desktop shell also Rust (rustup) and the MSVC Build Tools.
Vidar is developed and used on Windows.

```sh
bun install
bun run dev:service   # the service on ws://127.0.0.1:7420
bun run dev:web       # the UI in a browser on http://localhost:1420
# or, instead of dev:web, the desktop window:
bun run dev:desktop
```

Then add a model account from the start screen. `VIDAR_PORT` and `VIDAR_DATA_DIR` change the service's port
and data folder. `bun run check` runs the type check, lint and tests. More commands are in
[CONTEXT.md](CONTEXT.md#commands).

## Status

A personal project, early and moving fast. It is built for one person on one Windows PC, and many parts
still wait for their real-world demo (see the [roadmap](docs/roadmap.md)). Expect breaking changes and
rough edges.

## Read next

- [Product](docs/product.md): vision, principles, scope, and the open-source projects Vidar learns from
- [Roadmap](docs/roadmap.md): phases and the current task list
- [Decisions](docs/adr/): architecture decisions and why
- [How it works](docs/learn/): plain-language notes, one question each
- [Glossary](GLOSSARY.md): the words this project uses

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the repo rules
and how to send a change. Pull requests are reviewed by Vidar itself: a reviewer bot
(`vidar-reviewer[bot]`) reads each one, checks CI and merges or asks for changes; anything sensitive waits
for the maintainer.

## License

[Apache-2.0](LICENSE). You may use, change and share Vidar, also commercially, as long as you keep the
license and copyright notice.
