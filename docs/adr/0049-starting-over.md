# 0049. Starting over

Status: accepted (2026-12-16)

## Context

After months of use the owner's Vidar held 160 chats with 65,000 messages. 126 of them were hidden copies
of Claude Code sessions (ADR 0047), and almost a hundred of those had never been distilled: the first pass
reads only the last 30 days and stopped at its $5 budget, and Claude Code deletes its own session files after
30 days, so what they hold would soon exist only in Vidar. Ten bots had chats and lessons; the owner keeps
the two that run his HVAC boxes and builds the rest again himself.

He wants to start fresh: everything his chats hold into memory, a backup, then the chats gone. Memory,
notes, usage and spend, the ledger, designs, devices, mail accounts and Jira stay.

## Decision

Settings › Agent › Behaviour gets an owner-only panel, **Start fresh**, with two steps (`FreshStart`,
`apps/service/src/fresh-start.ts`).

### 1. Distil everything

- `fresh_start_distill { capUsd }` (default $30, `FRESH_START_CAP_USD`) reads every source of the owner with
  something new, newest first, one by one through the `Distiller` and its `distilled:<ref>` marks, so a
  source distilled before is not read again and a later quiet spell does not read it twice:
  - every chat, the bots' and the boxes' included, which the quiet path leaves to their notebooks and
    lessons; their cards are tagged with the bot's or the box's name;
  - every Claude Code session copy, whatever its age and whatever the first pass spent;
  - every run of Vidar's own engine on this computer.
- A source the `Distiller` reads in several calls (it reads at most five parts per call) is read to its end.
  A source the model gives nothing readable for is counted as `skipped` and left for the next run.
- It stops before the next source once the cap is spent (`capped`), or after the call in flight when the
  owner stops it (`fresh_start_stop`).
- It holds the distiller (`Distiller.hold`): a quiet spell's timer that ends meanwhile waits another quiet
  spell, and `ClaudeCodeMemory.catchUp` does not run, so no other distillation spends beside it. Two
  distillations of the same source never run at once: a second waits for the first, then reads only what is
  still new.
- Bot lessons (`bot_lessons`) become `lesson` cards first, without a model call, tagged with the bot's name,
  in the project of the bot's folder (`distilled:bot-lesson:<bot>:<lesson>` marks each one).
- Progress is a `fresh_start` event to the owner's windows: done of total, spent of the cap, cards written,
  the source being read, and how it ended. It goes out at most four times a second (`PROGRESS_EVERY_MS`),
  how it ended at once. The app keeps it out of the store's context, like a streaming answer, and redraws
  the bar at most every 300 ms.
- Every card written changes the state, and a state frame is the whole state: a fast model made hundreds
  of large frames a second, enough to fill a slow window's socket until frames, the last progress among
  them, were dropped. Once a burst runs past 20 frames (`STATE_BURST`), its state frames go out at most every
  100 ms (`STATE_EVERY_MS`), the last one always; shorter bursts still go out frame by frame. The app's shared layout follows the service's layout by
  its content, not by the identity of each frame's copy, so a burst no longer sets it once per frame.

### 2. Clear the chats

`fresh_start_clear { keepBotIds, dryRun }`. A dry run says what goes and what stays; the confirm shows it.

1. The database is copied first: `VACUUM INTO <data>/backup-<yyyymmdd-hhmmss>/vidar.db`. When the copy
   fails nothing is deleted.
2. The bots not kept are removed with their settings, lessons and recipe counts (`BotManager.remove`). A
   box's bot (a device bot whose device is still registered) always stays: the box would make a new one at
   the next start (`DeviceAgents.start`), so removing it would only reset it. Its checkbox shows it ticked.
3. Every chat of the owner is deleted except the kept bots' chats, the chats of registered boxes, the chats
   the gateways write to (Telegram's and WhatsApp's own chat), and the **pinned** chats. Pinning is the owner's
   own "keep this at hand"; a pinned chat he wants gone he unpins first. Team members' chats are theirs and
   stay. The chats go in one pass (`ChatManager.deleteMany`): each one's agent stops and each one is
   announced with `chat_deleted`, then one new state goes out.

Nothing else is touched: memory cards, notes, `usage`, the ledger, designs, devices, mail accounts and Jira
are other tables. Who recalled a card (`memory_recalls`) forgets a removed bot, as it does for any removed
bot (schema v62).

### 3. Claude Code sessions stay cleared

Deleting a chat forgets its `claude-code` import row (schema v44), which would make the next read of Claude
Code's folder bring the session back. Before the chats go, each cleared session gets an `imports` row of
source `claude-code-cleared` with the session's last write then. `ChatImports` leaves a session out while
that row is there and Claude Code has not written to it since; `ClaudeCodeMemory` has nothing to read once the
chat is gone. No migration: it is a new value of an existing column.

A session Claude Code writes to again comes back whole, as a new hidden copy. Its distiller mark
(`distilled:claude-code:<session>`) is kept, so only what was written after the last distillation is
distilled again.

## Consequences

- Protocol 111: `fresh_start_counts`, `fresh_start_distill`, `fresh_start_stop`, `fresh_start_clear`, the
  `fresh_start` event and the ack fields `freshStartCounts`, `freshStart` and `freshStartClear`. Agents never
  send the three that act (`vidar-control.ts`).
- The backups are full copies of the database and stay in the data folder until the owner deletes them.
- A bot's folder on disk (its recipes, its soul) is not deleted with the bot.
