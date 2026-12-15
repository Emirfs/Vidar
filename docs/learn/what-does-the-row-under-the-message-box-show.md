# What does the row under the message box show?

The message box (`Composer.tsx`) keeps one calm row under the text: **+** (attach a file, a picture, a
screenshot from the clipboard or a box's serial log; a chat also starts a voice call here), the folder,
the **mode chip** (the approval mode: Plan first, Always ask, Write, Without asking, plus the agent profile
in the same menu), the **model chip** ("Opus 4.5 · medium": the model, its thinking level and the account
in one menu), then the **context ring**, the microphone and Send. While the agent works and the box is
empty, Send is Stop.

Above the text sit the plan's one line (its bar, "Plan 3 of 5 done" and the step now; a click opens it)
and the chips: attachments and @ mentions, each with ✕. Messages waiting for the agent show as one line on
top of the box: "1 message queued · its text ✕".

Typing `@` lists the folder's files (`files_suggest`), the bots and the boxes; `/` at the start lists
`/plan`, `/compact`, `/clear`, `/new` and the quick actions. Arrows move, Enter or Tab picks, Escape
closes. A picked file, bot or box becomes a chip that goes out as `@path`, `@handle` or `@box` in front of
the text; how attachments travel is in `how-does-a-message-carry-a-picture.md`.

The context ring (`ContextRing` in `apps/desktop/src/UsageMeter.tsx`) is always there, "context N%" on
hover, amber at 70% and red at 90%. A click shows the context's numbers with "Where the context goes"
folded under it, what the conversation spent, and a chat's keep-warm choice while it is on. The 5-hour and
weekly plan windows are in the status bar.

## Context
Every model call reads the whole conversation, so the size of the agent's latest call is how full its
context is. The service keeps that number from the agent's last `usage` event: input, cache read and cache
write tokens together (`promptTokensOf` in `apps/service/src/runs.ts`, the `usage` case in `chats.ts`). A
helper's calls do not count, since a helper has a context of its own. The app divides it by the model's
context window (`ModelView.contextWindow`). Past 75% Vidar's agent summarises older messages
(`COMPACT_AT` in `packages/harness/src/compaction.ts`), so the bar drops after a long session.

## 5-hour and weekly limits
A subscription account (Claude, ChatGPT) reports its plan windows in the headers of every answer, and the
service reads them from the plan's usage endpoint every five minutes. It keeps the latest as
`AccountView.quota`: each window's used percent and when it resets. The meter shows the windows of the
account the conversation uses: the one you picked, or with automatic rotation the provider's account that
reported last. A `~` marks a number older than 15 minutes; a window past its reset shows `–` until the next
reading. An API key has no plan windows.

## Folder and model
The folder chip is the agent's working directory. When the agent moves itself with `cd`, the service
stores the new folder for the chat or run and the chip follows. The model chip lists every provider's models,
grouped by provider, so switching to another AI is one pick (the account falls back to Automatic when the
provider changes). For Vidar's own agent the model picker works mid-conversation: the next message carries the new `model` (and account) in `run_send` or
`chat_send`, the service stores it and calls `setModel` on the live agent, and the conversation goes on
with that model, any provider's. Claude Code and omp runs choose their own model, so they have no picker.

## Compact, clear and new chat
A chat, and a run of Vidar's own agent on this computer, has three commands in the / list,
typing `/compact`, `/clear` or `/new` alone in the box does the same (the composer catches it, so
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
chat whose cache is kept warm shows one more line under its context ring, with the same choice for that
chat alone; what it does is the line's tooltip. A chat with keep-warm off has no such line.
