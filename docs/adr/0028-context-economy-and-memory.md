# Context economy and memory

**Status:** draft (branch `feature/advanced-memory`, not merged until the whole system has settled).

The owner pays for every token an agent reads, and long sessions get slow, forgetful and expensive. Today:

- every tool schema is sent on every call, whether the turn needs it or not;
- the context notes are joined into the system prompt (`engine.ts`, `notesSection`), so each `notes`
  write changes the prefix and throws away the provider's prompt cache;
- compaction (`compaction.ts`) fires at 75 % of the window and writes a lossy summary: tool results are cut
  to 2 000 characters and the raw text is gone;
- nothing stops an agent from reading the same file twice, or a whole 2 000-line file to find one function;
- `memory_items` (migration 19, FTS5) holds free-text facts with tags; recall is one keyword search, and
  nothing is written unless the agent remembers to call `retain`.

This ADR has two halves. **Context economy** (M0) makes each call cheaper without losing anything.
**Memory** (M1–M3) makes what was learned survive the session. Both are enforced by the harness
(`packages/harness`) for every agent (chats, runs, helpers, device agents, bots), not left to prompt rules
the model may ignore.

## 1. Measure first (M0a)

Nothing is optimised before it is measured.

- Each model call records a **token breakdown** next to the usage it already stores: system prompt, tool
  schemas, notes, memory block, conversation history, tool results (per tool), cached vs. uncached.
- Estimates use the same 4-characters-per-token rule as `compaction.ts`; the provider's real `input`,
  `cacheRead`, `cacheWrite` stay the source of truth for the total.
- The app shows the breakdown per turn and per session, so each later step is judged by numbers
  (target: the same task, before and after).

## 2. A smaller, stable prompt (M0b)

- **Cache-friendly fixed prefix.** The order is: fixed instructions → tool schemas → project rules and
  skills → conversation. Nothing that changes inside a session (notes, time of day, memory hits) lives in
  the prefix. Provider cache breakpoints are set at the end of the prefix and at the last stable message.
- **Notes leave the system prompt.** The notebook is sent as a small message right before the newest user
  turn (or attached to it), so writing notes no longer invalidates the cache.
- **Tools on demand.** Tools are grouped (files, shell, web, lsp, devices, field, cad, jira, agents,
  memory…). A turn starts with the core group plus the groups its context implies (a device chat gets
  devices; a CAD pane open gets cad; a bot gets its role's groups). A `tools` meta-tool lists the other
  groups in one line each and loads a group's schemas when the agent asks; loaded groups stay for the
  session so the prefix stays stable after the first load.
- **Re-read guard.** The harness remembers which file ranges were read and their hash. Reading the same
  unchanged range again returns "unchanged since call N" instead of the text; changed files are read again.

## 3. Lossless cleanup (M0c)

Compaction no longer throws text away.

- **Archive, then shrink.** Before a part of the conversation is shortened, its raw text is stored in an
  archive table under an id; the shortened message keeps a `ctx:<id>` reference. A `context_get` tool (or
  `read ctx:<id>`) brings any part back verbatim.
- **What is never shortened:** user messages, decisions, errors, file paths with line numbers, numbers and
  ids, and the last exchanges inside the keep share.
- **Term check.** After a summary is written, the harness checks that the paths, ids and identifiers found
  in the original part appear in the summary or in an explicit "archived" list; missing ones are appended.
- **Old tool results first.** Large tool results that later turns did not refer to are archived and
  replaced with a one-line stub before any message is summarised.
- **Skeleton before body.** Reading a large source file returns its outline first (the existing summary of
  `files/read.ts`, extended to declarations with line ranges); the body is read by range.
- **Helper rules.** A helper gets only its scope, a token budget and the tools it needs; its result must be
  findings with paths, not logs. The harness truncates a helper answer over its budget into the archive.

## 4. Batching and stop points (M0d)

- **Batch tools.** Read several files or ranges, grep several patterns, and run several read-only device
  commands in one call, so one round trip replaces many.
- **Stop points.** Before an expensive step (a large read, a helper, a long web fetch) the agent states the
  scope and estimated cost; past a session budget the harness asks the user to continue, hand over, or
  stop.
- **Self handover.** When the context passes a threshold, the agent saves its notes and memory, writes a
  short handover, opens a **new session itself** with that handover as the first message, and continues
  there. The old session is archived and linked both ways; the user does not have to open a new chat or
  retype anything.

## 5. Memory cards (M1)

Memory stays in cockpit's database (`memory_items` + FTS5), shareable with the team pool, not in a
separate repository.

- **Cards.** A memory item gets a kind (`fact`, `decision`, `preference`, `lesson`, `project`, `task`,
  `log`), a scope (user, project, folder, device, bot), a source (session and message), a confidence and a
  validity window. Project and task cards hold the living state of a piece of work.
- **Fixed block.** A small pinned block (user preferences, the current project card) is sent every session
  as one stable message after the prefix, within a budget.
- **Three-step search.** `recall` returns titles and ids first (cheap), then the chosen cards, then their
  sources only when asked. Filters: kind, scope, tags, time, project.

## 6. Session-end distillation (M2)

When a session ends, hands over, or idles long enough, a distillation pass reads it and writes cards
(decisions, lessons, updated project/task state, a session log). The owner chooses the distillation model
per user. Writing is fully automatic with no approval, but every write is visible on the memory page and
can be undone.

## 7. Learning, timeline and undo (M3)

- Cards that are recalled and used gain weight; cards contradicted by a newer one are marked superseded,
  not deleted.
- A timeline shows what was learned, from which session, and what changed.
- Every automatic write is an event that can be reverted from the timeline.

## Settings

Token budgets (session, helper, fixed memory block, notes, handover threshold) ship with efficient
defaults and can be changed in Settings. The distillation model is a per-user setting.

## Order of work

M0a → M0b → M0c → M0d → M1 → M2 → M3. Each step lands with its measurement from M0a. Work happens in the
worktree `C:\GitHub\kisisel\cockpit-memory` on `feature/advanced-memory`, branched from `main` at
`2c6a3f0`; it is merged only when the whole system has settled.

## Open questions

- Which providers support explicit cache breakpoints, and what the fallback is for the others.
- Archive retention: how long `ctx:` parts are kept, and whether they count toward a user's storage.
- How tool groups are chosen for bots whose job spans several groups.
- Whether device notebooks (ADR 0021) become memory cards or stay separate documents linked to them.
