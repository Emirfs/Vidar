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
- **Tools on demand** (`tool-groups.ts`). The devices, field, Jira, agents, bot, peers, CAD, PCB, UI and
  app tools are groups. A session declares its core tools (files, shell, web, LSP, plan, ask, helpers,
  skill, notes, context_get, handover, memory) and the groups its context implies:
  - runs: none; chats: the app (`vidar`, ADR 0031);
  - a device's chat: devices, field, agents;
  - a bot: bot, field, devices, agents.
  The other groups are **mounted**, not declared: `load_tools` returns a group's rules and schemas as a tool
  result, and `call_tool` runs one of its tools (the loop unwraps the call, so approvals, the advisor, the
  timeline and the result see the real tool). A direct call to a mounted tool by its own name runs too. A
  restored session declares the groups its history called by name. Sessions without `toolGroups` (helpers,
  consultations, tests) declare everything.
  *Revised after use:* the first version added a loaded group to the tool list and its rules to the system
  prompt. Both sit at the front of the provider's cached prefix, so each load rewrote the whole cached
  conversation (1.25× its size) to save schemas worth ~15k tokens in all, ~0.05–0.1× per cached call. The
  tool list and system prompt now never change during a session; omp keeps its rarely-used tools out of
  the list the same way (mounted as shell commands).
- **Re-read guard** (`reread.ts`). A read, grep, glob, ast_grep, lsp, fetch or web_search call that returns
  exactly what the same call returned earlier in the live context (400 characters or more) is answered
  with a pointer to that earlier call. The guard forgets everything when the context loses results
  (compaction, rewind, clear).
- Prompt caching itself was already in the wire layer (Anthropic `cache_control` on the system prompt and
  the newest user turn; OpenAI `prompt_cache_key`); these changes keep that prefix stable. *Revised:* the
  last tool gets a breakpoint too on Anthropic's own endpoint (the tools survive a system prompt change),
  and a Claude subscription login uses the 1-hour entry (`extended-cache-ttl`), as Claude Code and omp do:
  a chat's next message usually comes after the 5-minute entry has expired, which had the whole
  conversation written again. API keys keep 5 minutes, where a 1-hour write costs 2×.

## 3. Lossless cleanup (M0c)

- **Archive** (`archive.ts`, `context_archive`, migration 40). Whatever is shortened is first stored word
  for word under an id; the shortened conversation names it `ctx:<id>` (or `ctx:<id>#<n>` for one tool
  result). `context_get` brings it back, whole or filtered by a query. The service keeps the archive in the
  database (`databaseArchive`), so it survives restarts; it is deleted with its chat.
- **Old tool results first.** When the context passes 75 %, tool results over 1 500 characters are
  archived behind a one-line stub (their first line). When that brings the prompt under about half the
  window, nothing is summarised. *Revised to omp's prune policy:* results the model has not read yet and
  the newest 160 000 characters (~40k tokens) of tool output stay whole, `load_tools` and `skill` results
  are never archived (the agent works by them), and nothing is archived unless it frees at least 80 000
  characters (~20k tokens): archiving rewrites the cached conversation from the first stub on, which a
  small saving does not pay for.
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
notebooks and lessons). *Revised:* the call has 8 000 output tokens and low thinking effort. With 2 000,
models that always think ran out before the JSON, and since only a finished answer moved the mark, the
same part was read again at every quiet spell. A cut-off answer now moves the mark; a failed call does not.

## 7. Learning, timeline and undo (M3)

- **Weight.** Each `get` counts a use; recall ranks equal matches by use, then by recency.
- **Supersede, not delete.** A card that `replaces` another (by the agent or the distillation) leaves the
  old one marked, visible, out of recall.
- **Timeline and undo** (`memory_changes`, migration 42). Every creation, update, replacement and deletion
  is logged with the card before and after it. `state.memoryChanges` holds the latest 40;
  `memory_undo` puts the card back as it was before a change. Settings › Workspace › Agent memory shows the
  cards with kind, pinned, distilled and replaced marks, and a "Recent changes" list with Undo.

## 8. Keeping the cache and the context in check (revised after use)

Measured against omp, the first version saved bytes per call but paid for it in cache writes. These close
that gap (`warm.ts`, `engine.ts`):

- **Keep-warm, per chat** (`chat_keep_warm`, protocol 63, schema v47): off, 30 minutes, 1, 2 or 4 hours,
  picked in the usage panel under the message box. Shortly before the cache entry of the latest request
  expires (at 90 % of its lifetime, at least ten seconds early), the agent sends that request again, byte for
  byte, on the account and model that wrote it, with `max_tokens: 0` (`Context.cacheWarm`; Anthropic answers
  at once with no output). That reads the cache and restarts its lifetime at the price of a cache read.
  Warming stops when the window since the turn ended runs out, when a refresh fails or finds nothing cached
  (as in omp), or once the refreshes would cost more than writing the conversation into the cache again (the
  ratio of the write and read prices the last call's usage showed). Refreshes are usage events with
  `cacheWarm`, so their cost is counted. Other protocols than Anthropic's Messages API are not warmed.
- **Idle compaction** (omp's): a conversation of 200k tokens or more that waits is compacted at the moment
  its cache would otherwise be lost: right before the entry expires, or when keep-warm stops; never within
  two minutes of a turn. It keeps the newest ~50k tokens and summarises the rest, so the next message starts
  small instead of writing 200k tokens into the cache. Its `compacted` event says `idle`.
- **The summary reads the cache.** The compaction summary is asked as the conversation's next message, with
  the same system prompt, tools, model and thinking as the agent's calls, naming the message from which
  everything stays word for word. The provider reads the whole conversation from its cache instead of a
  transcript at full price. When that answer has no text, the transcript on a fresh prompt is the fallback.
- **Ceilings for large windows.** Compaction fires at 75 % of the window but never past 690k tokens (omp's
  ceiling); the kept tail and the handover threshold follow it (a third of the threshold, and 80 % of it), so
  a 1M-token model no longer carries 600–750k tokens per call before anything happens.
- **Honest counts.** Chats and runs keep the tokens read back from the cache apart (`cacheReadTokens`). The
  usage panel shows new tokens, cache reads and cost; the runs list counts only new tokens.

## 9. Summaries that do not invent, memory that works (revised after review)

**Compaction.** A summary must not lose what matters or add what was never said:

- The summary is written on the cached conversation, then **checked once more** against it: the model
  removes what the conversation does not support and adds what is missing (instructions, decisions, exact
  paths, commands, numbers, errors, the next step). Both calls read the same cache.
- Its rules ask for exact copies of paths, commands, numbers and errors, and "unclear" instead of a guess.
- **Invented specifics are flagged mechanically**: paths, ids and references the summary names that appear
  nowhere in the replaced conversation (`unsupportedTerms`) are listed as possibly wrong, next to the ones it
  forgot (`missingTerms`).
- The message tells the agent to search the archive with `context_get` for exact wording instead of
  trusting the summary, says how many of the user's messages are only in the archive, and carries the fixed
  memory block again.

**Memory.** A review of every path found these, all fixed:

- `recall`'s kind, tag and since filters never reached the store (the wrapper that adds designs and
  imported chats dropped them); `get` could not read the design and chat items recall listed.
- Matching lowercased with English rules: "İstanbul" split in two, "IŞIK" did not find "ışık", and Turkish
  suffixes never matched. Words are now folded the same for every language and a word's first four
  letters find its longer forms. The memory page and `/recall` use the same search (`Memories.search`)
  instead of FTS, which had the same faults.
- Only the distiller refused secrets; now every writer does (agent, imports, memory page).
- The memory page's writes skipped the timeline and could not forget or share agent cards (`m-…` ids were
  refused as non-UUIDs; protocol 64).
- Deleting or undoing a card that had replaced another left the older one hidden for good.
- The fixed block was not shown again after a clear and could be summarised away; pinned cards past its
  budget were dropped without a word (now named by title).
- The distiller read only the newest 40 000 characters of a long stretch and moved past the rest; it now
  reads in parts, oldest first. A member's distillation was billed to the owner.

Known limits that stay: matching is by words, not meaning (no embeddings); "Clear all" also clears the
memory page's cards (one store); a conversation that goes quiet within ten minutes of a service restart is
distilled only after its next turn.

## Settings

The budgets are constants with efficient defaults: compaction at 75 % (at most 690k tokens), handover at 80 %
of that, idle compaction from 200k tokens, prune above 1 500
characters, helper answers 8 000, fixed block 2 000, distillation after 10 minutes. **Not done yet:** making
them editable in Settings. The distillation model is per user through the existing memory route.

## Order of work (as built)

M0a `3a458f3`, `55d87bb` · M0b `136f929`, `420c6a0`, `38c61c6` · M0c `be1cfce` · M0d `594af8b` ·
M1 `014733e` · M2 `16cd92f` · M3 `8464f4e`.

## What affects what

Every mechanism here either changes the cached prefix or adds a model call, and the price of the first is
1.25× (2× for a 1-hour entry) of everything after the change, against 0.05–0.1× for reading it. A change
to one mechanism is checked against this list before it lands:

| Mechanism | Changes the cached prefix? | Extra model calls |
|---|---|---|
| Tool list (core + declared groups) | Only at session start, a profile that narrows the tools, or a restore | — |
| System prompt (rules, folder, skills, declared groups' rules) | Only at session start, `cd`, another turn profile | — |
| Mounted groups (`load_tools`, `call_tool`) | No: results are appended | One call to load a group |
| Notes | No: the write call carries them | — |
| Re-read guard | No: replaces only the new result | — |
| Archiving old tool results | Yes, from the first stub: hence the 20k minimum and the protect window | — |
| Compaction summary | Yes, from the start of the messages | One summary call that reads the cached conversation |
| Idle compaction | Yes, while the cache is still readable, once per wait | The summary call |
| Keep-warm refresh | No: the same request again | One cache read per refresh, only while on |
| Rewind | Only the current turn's tail | — |
| Handover | Starts a new prefix in a new chat | The agent's handover answer |
| Cache entry lifetime | A message after it expires rewrites everything (keep-warm, the 1-hour entry and idle compaction answer it) | — |
| Distillation | No (its own prompt) | One per quiet spell with new text |

## Open questions

- Keep-warm for runs (a run has no setting yet), and for providers whose caches can be refreshed another way.
- Budgets in Settings (above), and a session cost budget that asks to continue, hand over or stop.
- Handover for runs, and for bots and device agents (they would need their chat to move with them).
- How long `context_archive` and `memory_changes` rows are kept.
- Distilling a run handed to a worker, and project-scoped cards (`projectId`) from the session's folder.
- Whether device notebooks (ADR 0021) become memory cards or stay separate documents linked to them.
