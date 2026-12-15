# Product

## Problem

The author's daily work is spread across tools nobody here controls: a terminal app, several coding
agents, a messaging agent, a token tracker. No one of them can be changed to fit. Which tool to use for
what stays unclear, and token spend cannot be seen in one place.

## Vision

A personal AI Vidar: one modern, quiet interface where tasks, chats and agent runs live together.
It is reachable from the phone and grows step by step into a voice assistant. It is built and
maintained with AI, and the author learns how every part works along the way.

## Principles

1. **Own the shell, plug in the engines.** Vidar owns the UI, the data model and the extension points. Agents are engines that can be swapped; choosing one is a setting, not a migration.
2. **Structured, not terminal.** Runs render from events as messages, tool calls and approval cards. A raw terminal exists only in the opt-in raw drawer.
3. **Always on.** A local service holds the state and keeps working when every window is closed. Desktop, phone and chat are clients of it.
4. **Spend is visible and bounded.** Every token is recorded. Budgets can alert, wait or fall back.
5. **Reuse before invention.** Take what open-source projects already solved, with licenses respected (see Sources).
6. **Learnable.** Every component ships with a plain-language note in `docs/learn/`.
7. **Optional channels.** Telegram, WhatsApp and voice are add-ons. The core works without any of them.

## Users

v1: one person, on one Windows PC. The data model keeps workspace and owner fields so team use can
come later.

## Scope

| Area     | v1 (MVP: F0–F3)                                                                  | Later                                                              |
| -------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Runs     | Claude Code (Agent SDK) and omp (RPC) runs, approval cards, survive window close | Own harness (F4), more engines                                     |
| Work     | Runs grouped by project, inbox                                                   | Tasks, board, autopilots (F5)                                      |
| Spend    | Ledger, daily dashboard, alerts                                                  | Wait and fall back inside the own harness (F4)                     |
| Channels | Telegram: notifications and commands; scheduled jobs                             | WhatsApp, both adapters (F6); realtime voice and phone calls (F7+) |
| Memory   | Vidar's memory cards (ADR 0028)                                                  | The same cards for every engine and for agents outside Vidar, through a memory MCP server |
| Reach    | Desktop app                                                                      | Phone PWA, second PC, team mode                                    |

**MVP exit:** the author spends one full working day without opening the old terminal app.

## Non-goals

- Writing a terminal emulator. The raw drawer uses existing components.
- Rebuilding Claude Code or omp. They stay engines. The own harness is a separate engine.
- Hosting Vidar for other people while it is private.

## Look and feel

The design line is ADR 0043, with its values in `docs/design-line.md`. A system like Linear with more
detail: compact, calm neutral greys on opaque sheets, details folded until asked for, smooth motion that
only moves and fades, no glass. A sidebar of conversations grouped by folder, a tab shelf at the top, the
conversation in the middle and one tabbed side column at its right (the flow first; artifacts, devices and
files arrive as tabs), never more than two columns of content; focus gives an artifact the stage and peek
shows a file or a pull request without moving anything. Characters are the signature (the start screen's
mark, the working wave), never a raw terminal in the default view. Raycast's keyboard-first command
palette stays. The Git client follows Fork's layout; the notebook reads like a notes app.

## Engines

| Engine      | Connection                                                               | Notes                                            |
| ----------- | ------------------------------------------------------------------------ | ------------------------------------------------ |
| Claude Code | Claude Agent SDK (TypeScript): streamed messages, `canUseTool` approvals | Billing follows the sign-in; see CONTEXT caveats |
| omp         | `omp --mode rpc`: JSONL commands and events over stdin/stdout            | MIT                                              |
| Own harness | In-process, `packages/harness`                                           | Written from scratch, borrowing from Pi and omp  |

## Sources

| Project                     | License                          | What we take                                                                 |
| --------------------------- | -------------------------------- | ---------------------------------------------------------------------------- |
| omp (can1357/oh-my-pi)      | MIT                              | Harness techniques: edit tool, compaction, subagents, RPC protocol           |
| Pi                          | MIT                              | A minimal agent core to read and learn from                                  |
| herdr                       | Apache-2.0                       | Ideas: run status model, agent-facing socket API                             |
| Hermes Agent (NousResearch) | MIT                              | Telegram and WhatsApp gateways, cron, assistant behavior; ported from Python |
| tokscale                    | MIT                              | Session-log readers for engines run outside Vidar                          |
| Baileys                     | MIT                              | WhatsApp Web adapter                                                         |
| Multica                     | Apache-2.0 with extra conditions | **Ideas only** (task → run → engine, autopilot, inbox); see ADR 0004         |
| opencode (anomalyco/opencode) | MIT                            | Ideas for F11: ACP engine, MCP client, agent profiles, rule-based permissions |
| Tern (Stencil; stencil.so/tern) | Binary under MIT; no source published | **Ideas only**: notifications, Mermaid, browser pane, live blocks, git panel, review comments, command lenses |
| SolidCraft (tangency-labs/solidcraft) | MIT or Apache-2.0; name, logo and icons under its brand licence | The CAD pane: its web editor and command-line program, downloaded from its releases and checked, never vendored; its modeling guides (ADR 0023) |
