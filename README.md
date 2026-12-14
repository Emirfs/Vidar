> **Archived on 2026-12-14.** Vidar is no longer developed. Its ESP device flows, device bots, field and GitHub bots and Jira automation continue in a new, terminal-first project, Zuro (`Emirfs/zuro`). The code and ADRs here stay readable; nothing new lands.

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/vidar-wordmark-bone.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/brand/vidar-wordmark.svg">
  <img src="docs/brand/vidar-wordmark.svg" alt="Vidar" width="260">
</picture>

**A personal, always-on AI workspace.** One local Bun service runs coding agents, chats, bots, automations, encrypted ESP32 devices, CAD/PCB tools and chat gateways — and counts every token they spend.

[![CI](https://img.shields.io/github/actions/workflow/status/Emirfs/Vidar/ci.yml?branch=main&style=for-the-badge&label=CI)](https://github.com/Emirfs/Vidar/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-171716?style=for-the-badge)](LICENSE)
[![Runtime: Bun](https://img.shields.io/badge/Service-Bun_%2B_SQLite-171716?style=for-the-badge&logo=bun&logoColor=f2efe8)](https://bun.sh)
[![Desktop: Tauri + React](https://img.shields.io/badge/Client-Tauri_%2B_React_%2B_PWA-171716?style=for-the-badge&logo=tauri&logoColor=f2efe8)](https://tauri.app)
[![Languages: EN / TR](https://img.shields.io/badge/UI-English_%2F_T%C3%BCrk%C3%A7e-171716?style=for-the-badge)](#frosted-glass-themes--bilingual-ui)

[🎬 45s Walkthrough Video](#-45-second-walkthrough-video) · [✨ Features](#-features) · [⌨️ Shortcuts](#-keyboard-shortcuts) · [🏗️ Architecture](#-architecture) · [🚀 Quick Start](#-quick-start)

<br />

<img src="docs/media/vidar-intro.gif" alt="Vidar start screen: animated ASCII fang-V logo, living ASCII field and frosted glass composer" width="100%" />

<sub>Live start screen — animated ASCII fang-V mark, drifting mist reacting to the pointer, frosted glass composer, and swappable coding-agent engines.</sub>

</div>

---

## 🎬 45-Second Walkthrough Video

Click the preview below to watch the **HD walkthrough video** ([`docs/media/vidar-walkthrough.mp4`](docs/media/vidar-walkthrough.mp4), 45s · 1.54 MB), touring the start screen, point-and-click workspace navigation, Kanban board, bots, ESP32 devices, glass palettes and notebook:

<div align="center">

[![Watch the 45-second Vidar walkthrough video](docs/media/vidar-walkthrough-poster.png)](docs/media/vidar-walkthrough.mp4)

</div>

| Step | Time | What it shows |
| :--- | :--- | :--- |
| **1. Start Screen & Composer** | `0:02 – 0:08` | Animated ASCII fang-V logo, pointer mist response, and typing directly into the frosted glass composer |
| **2. Board, Bots & Devices** | `0:08 – 0:18` | Navigating the Kanban Board, expanding Automation, inspecting Bot teams and ESP32 Devices |
| **3. Glass Palettes & EN / TR** | `0:18 – 0:31` | Opening Settings → Appearance and switching Light/Dark, Bone / Slate / Sand / Black palettes and English ↔ Türkçe |
| **4. All-in-One Workspace** | `0:31 – 0:42` | Token Spend, Schedules, split-view Markdown Notebook, CAD/PCB Designs and folding the sidebar rail |

---

## 💡 Why Vidar?

**Why I'm building it.** I want to understand how AI agents really work (the loop, tools, memory, planning, approvals) by building one myself, and to hand my own daily work to it:

- **Learning to fish:** until now I used big, well-made agent systems: [Hermes Agent](https://github.com/NousResearch/hermes-agent), [omp](https://github.com/can1357/oh-my-pi), [opencode](https://github.com/anomalyco/opencode), [Tern](https://stencil.so/tern) and [herdr](https://github.com/herdrdev/herdr). They brought me the fish; with Vidar I'm learning to fish. What Vidar takes from each is credited in [Sources](docs/product.md#sources).
- **Field devices:** the ESP32 boxes in the field report to Vidar. Device agents and bots watch them, update their firmware and open incidents when something breaks.
- **Hardware:** CAD and PCB tools sit beside the chat, so a board can be designed in the same place it is discussed.
- **On the go:** the phone app and the Telegram/WhatsApp gateways let me ask, approve and get answers from anywhere.
- **Testing itself:** a tester bot uses Vidar the way I do and files what is wrong, with pictures.

Every part comes with a plain-language note in [`docs/learn/`](docs/learn/) explaining how it works.

Daily work with AI is spread across tools you cannot change: a terminal, several coding agents, a messaging bot, a token tracker. **Vidar owns the shell, the data model and the extension points**, and treats coding agents as swappable engines. Runs render as structured messages, tool calls and approval cards — never raw terminal noise — and keep running even when every window is closed.

---

## ✨ Visual Tour & Features

### 🧩 Task Board, Agent Teams & ESP32 Devices

Move tasks from **Backlog → To do → In progress → Review → Done**, and starting a card puts the chosen engine (Claude Code, `omp`, or Vidar's own harness) directly to work. Under **Automation**, steer named **Bot** teams and monitor encrypted **ESP32 MQTT Devices** side by side.

<div align="center">
  <img src="docs/media/vidar-navigation.gif" alt="Clicking through Vidar's Kanban Board, Automation menu, Bot teams, and ESP32 Devices" width="100%" />
</div>

### 🎨 Frosted Glass Themes & Bilingual UI

Five signature frosted-glass palettes (**Bone**, **Graphite**, **Slate**, **Black**, **Sand**), full **Light / Dark / System** parity, customizable accent colors, typography & reading width, and instant **English / Türkçe** switching across the entire app.

<div align="center">
  <img src="docs/media/vidar-themes.gif" alt="Switching Vidar's frosted glass palettes, Light and Dark modes, and English/Turkish UI live" width="100%" />
</div>

### 🧩 All-in-One Workspace: Notebook, Spend, Schedules & Designs

Everything stays under one roof: a private split-view Markdown **Notebook**, a **Token Ledger & Budgets** tracker that also reads external Claude Code / `omp` logs, recurring **Schedules & Autopilots**, **CAD** ([SolidCraft](https://github.com/tangency-labs/solidcraft)) & **PCB** (`tscircuit`) design panes, encrypted **ESP32 MQTT Devices**, and a collapsible sidebar rail (`Ctrl+B`).

<div align="center">
  <img src="docs/media/vidar-workspace.gif" alt="Touring Vidar's Board, split Markdown Notebook, Token Spend, Schedules, Designs, and collapsible sidebar" width="100%" />
</div>

### Everything Included

- **Agents & Runs** — Claude Code (Claude Agent SDK), `omp` (RPC mode), and Vidar's own agent (`packages/harness`) behind one engine interface. Runs survive window close, accept follow-ups while busy, and show approval cards before risky actions.
- **Multi-Provider Chats & Artifacts** — API keys, subscription logins, or local servers (Ollama, LM Studio) with automatic account rotation and fallback. HTML, SVG, Markdown and Mermaid artifacts open beside the conversation.
- **Token Ledger & Budgets** — Counts every model call (including sessions run outside Vidar). Budgets alert, pause calls, or fall back to another model.
- **Work & Automation** — Kanban task board, unified Inbox for results/approvals/questions, recurring schedules and autopilots, private Notebook, memory store, and optional Jira Cloud sync.
- **Bots & Agent Teams** — Named bots with roles, models, lessons and skills that message each other and hand work along (including ready-made GitHub review/triage and field-ops teams).
- **Devices (ESP32)** — Internet-connected boards talk to Vidar over public MQTT brokers with per-board **AES-256-GCM** encryption: live status, commands, signed OTA updates, camera snapshots and a dedicated device agent per board.
- **CAD, Circuit Boards & Dev Tools** — Agent-editable 3D CAD (SolidCraft) and PCB (`tscircuit`) panes with revisions and comments, built-in Git client, live UI preview pane, IMAP/SMTP + Gmail mail client, and GitHub App identity.
- **Reach Anywhere** — Tauri desktop app, phone PWA with remote access, Telegram & WhatsApp gateways (Baileys or Cloud API), voice notes & speech (`whisper.cpp`), team mode with roles, and worker PCs. Every channel is optional.

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` / `⌘K` | Open Command Palette (pages, quick actions, saved layouts) |
| `Ctrl+B` / `⌘B` | Collapse or expand the sidebar rail |
| `Alt+↑ / ↓ / ← / →` | Move focus across split panes |
| `Ctrl+T` / `Ctrl+W` | Open or close workspace tabs |

*(Every shortcut can be remapped under **Settings → Appearance**.)*

---

## 🏗️ Architecture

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

The service holds all state and runs without any window open. Clients speak only the typed messages defined in `packages/protocol`. Secrets live in the OS credential store, never in the repository or the database.

| Path | Role |
| :--- | :--- |
| `apps/service` | Bun service: engines, runs, ledger, schedules, gateways, devices |
| `apps/desktop` | Tauri + React UI, also built as the phone PWA |
| `packages/protocol` | WebSocket message schemas — single source of truth |
| `packages/engines` | Engine adapters normalized to one run-event model |
| `packages/harness` | Vidar's own agent loop and built-in tools |
| `packages/llm` | Provider APIs, accounts, rotation and fallback |
| `packages/ledger` | Usage records, external session-log readers, budget arithmetic |
| `packages/gateways` | Telegram and WhatsApp gateways |
| `packages/devices` | Encrypted MQTT client, device protocol, OTA firmware updates |
| `packages/voice` | Speech-to-text (`whisper.cpp`) and text-to-speech |

---

## 🚀 Quick Start

**Prerequisites:** [Bun](https://bun.sh); for the native desktop shell also Rust (`rustup`) and MSVC Build Tools. Vidar is developed and tested on Windows.

```sh
git clone https://github.com/Emirfs/Vidar.git
cd Vidar
bun install

# 1. Start the always-on local service (ws://127.0.0.1:7420)
bun run dev:service

# 2. Open the web UI in your browser (http://localhost:1420)
bun run dev:web

# Or launch the native Tauri desktop window instead of dev:web:
bun run dev:desktop
```

Then click **Add account** on the start screen to connect an API key, subscription login, or local server (Ollama / LM Studio).

- `VIDAR_PORT` and `VIDAR_DATA_DIR` override the service port and data directory.
- `bun run check` runs TypeScript type-checking, Biome lint, and the full Bun test suite.
- More commands live in [CONTEXT.md](CONTEXT.md#commands).

---

## 📌 Status

A personal project, early and moving fast. Built for daily work on Windows, with many subsystems actively evolving (see the [roadmap](docs/roadmap.md)). Expect rapid iteration and occasional breaking changes.

## 📚 Read Next

- [Product](docs/product.md) — vision, principles, scope, and the open-source projects Vidar learns from
- [Roadmap](docs/roadmap.md) — phases and current task list
- [Decisions](docs/adr/) — architecture decision records (ADRs) and why
- [How it works](docs/learn/) — plain-language notes, one question each
- [Glossary](GLOSSARY.md) — the words this project uses

## 🤝 Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, repo rules and how to send a change. Pull requests are reviewed by Vidar itself: a reviewer bot (`vidar-reviewer[bot]`) reads each PR, checks CI and merges or asks for changes; anything sensitive waits for the maintainer.

## 📄 License

[Apache-2.0](LICENSE). You may use, change and share Vidar, including commercially, as long as you keep the license and copyright notice.
