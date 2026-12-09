# What does the row under the message box show?

Under the text there is one row (`Composer.tsx`) with four things you use on every message: the folder
the agent works in on the left; the model, voice input and Send on the right. Stop joins Send while the
agent works.

Everything else sits behind one ⋯ button next to the folder. Its menu has two groups, each under a small
title, and the context below them:

- **Actions**: Summarise, Clear, New conversation and, where the conversation has one, Call, two to a row
  (each tooltip gives the typed form), then the quick actions;
- **Settings**: the account, thinking level, approval mode and agent profile for the next turns;
- **Context**: how full the agent's context is, with "Where the context goes" folded under it, and what the
  conversation spent so far.

The 5-hour and weekly plan windows are not in this menu: the status bar shows them all the time, and the
ring beside the model shows them once they get high. Leaving them out keeps the menu short enough to fit a
1280x800 screen without scrolling (`.composer-options` may grow to 560px, other popovers stop at 460px).

The button stays a plain ⋯ while the approval mode is YOLO, the default. A stricter mode shows its name on
it, so asking before every change never comes as a surprise.

The usage rings (`UsageIndicator` in `apps/desktop/src/UsageMeter.tsx`) appear beside the model only once
the context or a plan window reaches 70% (`USAGE_SHOWN_AT`). They show the context fill and the shortest
plan window (5 hours); the weekly window joins them past 70%. A ring turns amber at 70% and red at 90%. A
click opens every number with its reset time (`UsageDetails`); the ⋯ menu shows the same component with
`contextOnly`, the context row alone.

## Context
Every model call reads the whole conversation, so the size of the agent's latest call is how full its
context is. The service keeps that number from the agent's last `usage` event: input, cache read and cache
write tokens together (`promptTokensOf` in `apps/service/src/runs.ts`, the `usage` case in `chats.ts`). A
helper's calls do not count, since a helper has a context of its own. The app divides it by the model's
context window (`ModelView.contextWindow`). Past 75% Vidar's agent summarises older messages
(`COMPACT_AT` in `packages/harness/src/compaction.ts`), so the bar drops after a long session.

## 5-hour and weekly limits
A subscription account (Claude, ChatGPT) reports its plan windows in the headers of every answer. The
service keeps the latest as `AccountView.quota`: each window's used percent and when it resets. The meter
shows the windows of the account the conversation uses: the one you picked, or with automatic rotation the
provider's account that reported last. Vidar makes no extra calls for these numbers, so they are as fresh
as the last answer; a `~` marks a number older than 15 minutes or past its reset. An API key has no plan
windows.

## Folder and model
The folder chip is the agent's working directory. When the agent moves itself with `cd`, the service
stores the new folder for the chat or run and the chip follows. The model chip lists every provider's models,
grouped by provider, so switching to another AI is one pick (the account falls back to Automatic when the
provider changes). For Vidar's own agent the model picker works mid-conversation: the next message carries the new `model` (and account) in `run_send` or
`chat_send`, the service stores it and calls `setModel` on the live agent, and the conversation goes on
with that model, any provider's. Claude Code and omp runs choose their own model, so they have no picker.

## Compact, clear and new chat
A chat, and a run of Vidar's own agent on this computer, has three commands at the top of the ⋯ menu,
each with its typed form beside it; typing `/compact`, `/clear` or `/new` alone in the box does the same (the composer catches it, so
the agent never gets that text). A run sends `run_compact` and `run_clear` instead. A run's agent is
released after ten minutes at rest; the service then starts it again at rest from the stored conversation
(`RunStart.idle`, no turn) to compact or clear it. Claude Code and omp keep their own conversation, so
their runs have no such buttons.

- **Compact** sends `chat_compact`. The live agent (`compact()` on the handle in
  `packages/harness/src/engine.ts`) summarises everything before your latest message with one model call,
  the same summary automatic compaction writes, and keeps that last exchange word for word. The chat shows
  "N earlier messages summarised… as you asked", and the context ring drops after the next answer. A single
  short exchange has nothing to summarise, so the service says so instead.
- **Clear** asks once, then sends `chat_clear`. The agent drops its whole conversation, plan and notes
  (`clear()`), and the service stores that as a `compacted` change with no messages, so a restart replays
  nothing from before it either. Your messages stay on screen above a "Context cleared" line; the next
  message starts fresh in the same folder with the same model.
- **New chat** leaves this conversation in its tab and opens the start screen in a new tab, set to its
  folder and model (and to Vidar's agent for a run; `newStart.ts`).

Compact and clear wait for the turn to end (stop it first): both change what the agent reads, which must
not happen in the middle of its work.

## Keep the cache warm
A chat can keep its prompt cache warm after each turn (ADR 0028), so a reply after a pause reads the
conversation cheaply. The choice for new chats is in Settings › Agent › Behaviour (`KeepWarmSettings.tsx`).
It is kept on this device, in localStorage, like the remembered thinking and approval choices: when the
start screen creates a chat (`chat_create`), it sends `chat_keep_warm` with those minutes right after. A
chat whose cache is kept warm shows one more line at the bottom of its ⋯ menu, with the same choice for that
chat alone; what it does is the line's tooltip. A chat with keep-warm off has no such line.
