# Context economy and memory

**Status:** built on branch `feature/advanced-memory`, merged into `main`. Protocol 57, schema v42
(migrations 40–42; the branch had them as 33–35 and protocol 47 before main's CAD, preview and board work
took those numbers). The CAD, board and preview tools joined the tool groups as `cad`, `pcb` and `ui`.

The owner pays for every token an agent reads, and long sessions get slow, forgetful and expensive. Before
this ADR:

- every tool schema was sent on every call, whether the turn needed it or not;
- the context notes were joined into the system prompt, so each `notes` write changed the prefix and threw
  away the provider's prompt cache;
- compaction fired at 75 % of the window and wrote a lossy summary: tool results were cut to 2 000
  characters and the raw text was gone;
- nothing stopped an agent from reading the same file twice, or a whole 1 000-line file to find one
  function;
- the agent's memory was a free-text list per user in `ui_state`, recalled by word overlap, written only
  when the agent remembered to call `retain`.

This ADR has two halves. **Context economy** (M0) makes each call cheaper without losing anything.
**Memory** (M1–M3) makes what was learned survive the session. Both live in the harness
(`packages/harness`) and the service, for every agent (chats, runs, helpers, device agents, bots), not in
prompt rules the model may ignore.

## 1. Measure first (M0a)

- Each model call of cockpit's engine carries a **token breakdown** on its `usage` event
  (`breakdown.ts`, `ContextBreakdown`): system prompt, notes, tool schemas (and how many), user messages,
  answers, tool results, and tool results per tool (the eight largest). Estimates use the 4-characters-per-
  token rule of `compaction.ts`; the provider's `input`/`cacheRead`/`cacheWrite` stay the total.
- Chats and runs keep the latest main-agent breakdown (`contextBreakdown` in `ChatSummary`/`RunSummary`);
  the usage panel under the composer lists it, largest part first.

## 2. A smaller, stable prompt (M0b)

- **Notes leave the system prompt.** The `notes` write call carries the text; the loop puts the notebook
  back where the conversation loses that call: in the first message of a restored session, in a
  compaction's summary message, and in a rewind's report. The system prompt now changes only when the
  turn's profile, folder or loaded tool groups change.
- **Tools on demand** (`tool-groups.ts`). The devices, field, Jira, agents, bot and peers tools are groups.
  A session starts with its core tools (files, shell, web, LSP, plan, ask, helpers, skill, notes,
  context_get, handover, memory) and the groups its context implies:
  - plain chats and runs: none;
  - a device's chat: devices, field, agents;
  - a bot: bot, field, devices, agents.
  `load_tools` lists the other groups in one line each and adds one for the rest of the session (with its
  prompt rules); a call to a tool of a group not loaded yet loads that group first, and a restored session
  loads every group its history used. Sessions without `toolGroups` (helpers, consultations, tests) load
  everything, as before.
- **Re-read guard** (`reread.ts`). A read, grep, glob, ast_grep, lsp, fetch or web_search call that returns
  exactly what the same call returned earlier in the live context (400 characters or more) is answered
  with a pointer to that earlier call. The guard forgets everything when the context loses results
  (compaction, rewind, clear).
- Prompt caching itself was already in the wire layer (Anthropic `cache_control` on the system prompt and
  the newest user turn; OpenAI `prompt_cache_key`); these changes keep that prefix stable.

## 3. Lossless cleanup (M0c)

- **Archive** (`archive.ts`, `context_archive`, migration 40). Whatever is shortened is first stored word
  for word under an id; the shortened conversation names it `ctx:<id>` (or `ctx:<id>#<n>` for one tool
  result). `context_get` brings it back, whole or filtered by a query. The service keeps the archive in the
  database (`databaseArchive`), so it survives restarts; it is deleted with its chat.
- **Old tool results first.** When the context passes 75 %, tool results over 1 500 characters before the
  kept tail are archived behind a one-line stub (their first line). When that brings the prompt under
  about half the window, nothing is summarised.
- **Summaries keep what matters.** A summary's message names the archive id of the part it replaces, lists
  the paths, commit hashes, issue keys, device ids and `ctx:` references the user and the agent wrote that
  the summary does not mention (`missingTerms`), and quotes the user's own messages in that part word for
  word (`userWords`, up to 6 000 characters), with the plan and notes after it.
- **Rewind** archives the folded exploration and the report names it.
- **Skeleton before body.** `read` returns the outline (first lines plus declarations with line numbers) for
  files over 400 lines or 24 000 characters unless a range is asked for.
- **Helpers.** A helper is told to answer in findings, well under 8 000 characters, reading outlines and
  ranges; an answer over 8 000 characters reaches the main agent cut, with the whole of it archived.

## 4. Batching and handover (M0d)

- **Batching.** The loop already runs consecutive read-tier calls of one model message together; the tool
  rules now say so ("calls that do not depend on each other go in one message"), which gives batching
  without new batch tools.
- **Self handover** (`handover.ts`). Past 60 % of the window, a chat's agent is asked once (a `[cockpit]`
  message after its tool results) to finish its step, save notes and memory, and call `handover` with a
  handover for an agent that knows nothing. `ChatManager.handover` opens a new chat with the same owner,
  folder, model, account and forwarding, titled "… (cont.)", whose first message is the handover plus the
  notes; it starts working at once. The link is stored (`chat_links`, migration 41) and shown both ways
  (`continuedIn`/`continuedFrom`, a note in the old chat, links in the thread). A bot's chat and a device's
  chat stay one chat and get no handover tool; runs have none yet.

## 5. Memory cards (M1)

- **Storage.** The agent's memory moved into `memory_items` (migration 19, FTS5), the memory page's store,
  as decided: shareable with the team pool, one place for a person's notes and the agent's cards. The old
  `ui_state` list moves there once, ids and times kept. `MemoryDraft` grew optional card fields: `kind`
  (fact, decision, preference, lesson, project, task, log), `tags`, `pinned`, `confidence`, `uses`,
  `supersededBy`, `distilled`, `createdAt`; ids may be `m-xxxxxxxx` as well as UUIDs.
- **Fixed block.** A new conversation's first message starts with the pinned cards and the preferences
  (pinned first, within 2 000 characters), once, so it is cached with the history.
- **Three-step search.** `recall` lists matching cards by title with kind, tags and date (filters: `kind`,
  `tag`, `since`); `get` reads chosen cards whole with their source session (and counts a use); the source
  (`chat:<id>`, `run:<id>`) can be read with the agent tools. `retain` takes `kind`, `title`, `pinned` and
  `replaces`; a replaced card is kept (superseded) out of recall.

## 6. Session-end distillation (M2)

`Distiller` (`distill.ts`): ten minutes after a chat or a cockpit run on this computer goes idle (cancelled
if it gets busy), one call reads what was said since the last distillation (at least 1 500 characters, at
most the newest 40 000) and the user's existing cards, and returns at most eight cards as JSON, one of them a
short log of the session. Cards are validated field by field; anything that looks like a secret is
dropped; `replaces` only points at existing cards. They are written with `distilled: true` and the session
as source. The model is the user's memory route (the setting the memory page already has) when set, else
the conversation's own model and account. Bot and device chats are not distilled (they keep their own
notebooks and lessons).

## 7. Learning, timeline and undo (M3)

- **Weight.** Each `get` counts a use; recall ranks equal matches by use, then by recency.
- **Supersede, not delete.** A card that `replaces` another (by the agent or the distillation) leaves the
  old one marked, visible, out of recall.
- **Timeline and undo** (`memory_changes`, migration 42). Every creation, update, replacement and deletion
  is logged with the card before and after it. `state.memoryChanges` holds the latest 40;
  `memory_undo` puts the card back as it was before a change. Settings › Workspace › Agent memory shows the
  cards with kind, pinned, distilled and replaced marks, and a "Recent changes" list with Undo.

## Settings

The budgets are constants with efficient defaults: compaction at 75 %, handover at 60 %, prune above 1 500
characters, helper answers 8 000, fixed block 2 000, distillation after 10 minutes. **Not done yet:** making
them editable in Settings. The distillation model is per user through the existing memory route.

## Order of work (as built)

M0a `3a458f3`, `55d87bb` · M0b `136f929`, `420c6a0`, `38c61c6` · M0c `be1cfce` · M0d `594af8b` ·
M1 `014733e` · M2 `16cd92f` · M3 `8464f4e`.

## Open questions

- Budgets in Settings (above), and a session cost budget that asks to continue, hand over or stop.
- Handover for runs, and for bots and device agents (they would need their chat to move with them).
- How long `context_archive` and `memory_changes` rows are kept.
- Distilling a run handed to a worker, and project-scoped cards (`projectId`) from the session's folder.
- Whether device notebooks (ADR 0021) become memory cards or stay separate documents linked to them.
