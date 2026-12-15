# Memory from Claude Code

ADR 0029 brought each Claude Code session in as a chat in the conversation list and each Claude Code memory
file in as a memory card. After a week of real use the owner found the result wrong in two ways. The
sessions sat in the list as a second, read-only history that nothing learned from: "Claude Code chats should
go and memory should be added; they just sit there." And the memory files' `feedback` entries became
preferences, which every new session reads, so one project's guidance ("a separate branch per change") showed
up in every other project's chats.

The roadmap's current phase settled the direction (`docs/roadmap.md`, step 2, "One memory"): Vidar's memory
cards stay the single store; Claude Code sessions leave the conversation list and are distilled into cards;
throwaway work and Vidar's own runs are skipped; the last 30 days are processed once; the raw text stays
searchable but hidden; a preference belongs to a project unless it is general.

## Decision

### 1. Sessions are kept, not listed

- A Claude Code session is still read and stored as ADR 0029 describes (a chat row, its messages, the
  `imports` row, the `chat_search` index). That keeps search, the agent's recall excerpts (`chat:<id>#<seq>`)
  and the tester's soul sources working, and the session text is what the distillation reads.
- `listChats` leaves out every chat that is the target of a `claude-code` import, so the conversation list,
  the tab counts and the latest-chat lookups never see them. The list's Claude Code tab and its live dot are
  gone; claude.ai imports keep their tab.
- A search hit still opens the session's chat, so the raw text can be read when someone looks for it.
- No migration: the rule follows from the `imports` table, so chats imported before this change are hidden
  too.

### 2. Throwaway work and Vidar's own runs are left out

`isScratch` (`apps/service/src/claude-code-import.ts`) leaves a session out of the import, and so out of
memory, when its folder under `projects` or the path it worked in is:

- in the temp folder (Claude Code's scratchpads, smoke tests), unless the service's home is itself in there;
- a scratch, smoke or spike folder, or Vidar's `vidar-talk-test`;
- a worktree (`.claude-worktrees`, `.claude/worktrees`): the repository's own sessions carry what lasts.

A session whose id is a run's engine session (`runs.session`) is a Vidar Claude Code run, already shown as a
run, and is left out too. Memory files in throwaway folders are skipped the same way.

### 3. Quiet sessions become cards

- A new distiller source, `claude-code:<session>` (`ClaudeCodeMemory`,
  `apps/service/src/claude-code-memory.ts`), reads the stored session's prompts and answers like a chat's.
  The `Distiller`, its prompt, its parts, its marks and its secret check are unchanged.
- Live: with Claude Code followed and its memories on (`claude_code_sync { on, memories }`), each session
  the watcher sees grow starts the distiller's ten-minute quiet timer; another write restarts it.
- Once: after each read of the folder, the quiet sessions of the last 30 days with something new are
  distilled, newest first, at most 20 per read (one read every ten minutes), until they are done or $5 is
  spent in all, kept across restarts in `ui_state` (`claude-code-memory`). Before each pass a count goes to
  `service.log` (sessions, characters, about how many tokens, budget left), and after it what was written
  and spent. Once that first pass is over, later passes read only sessions Claude Code wrote to since, so
  work done while the service was off is not lost; those are not held to the budget, like a quiet chat.
- The model is the owner's memory route, else the model Claude Code's sessions go on with; the calls go
  through the ledger like every distillation (`distill:claude-code:<session>`).

### 4. Cards belong to projects

- `Memories.retain` takes a `projectId`. A distilled card belongs to the registered project the
  conversation worked in (a chat's or run's folder, a session's path), unless the model marks it `general`:
  a preference about how the user works everywhere. This holds for Vidar's chats and runs too.
- The distiller shows the model every live card of that project, not only the 60 newest cards, so a backfill
  of old sessions does not write again what an older card already says.
- The fixed block (`Memories.pinned`) takes the session's project: general cards and that project's cards,
  never another project's. Recall still searches every card.
- A Claude Code memory file belongs to the registered project its folder worked in. Without one, a
  `feedback` file becomes a lesson instead of a preference: recall finds it, but not every session reads it.
  Preference cards imported before this change are moved the same way once.
- Cards from a Claude Code session are tagged `claude-code` and the folder's name, with the source
  `claude-code:<session>`.

### 5. Where a card came from

`memoryOrigin` (`packages/protocol/src/memory.ts`) reads a card's source as Claude Code (`claude-code`,
`claude-code:<session>`), Vidar (`agent`, `chat:<id>`, `run:<id>`) or by hand (anything a person typed on
the memory page). `memory_list` takes an `origin`, and the memory page has a "Where from" filter and shows
each card's origin.

## Consequences

- Protocol 103: `memory_list.origin`, `MemoryOrigin`, `memoryOrigin`. No schema change.
- The Import page says sessions are kept for search and become memory cards, and the switch reads "Follow
  Claude Code". Turning it on is what starts the distillation and the 30-day pass.
- The first pass spends real money on the memory route's account, at most $5. A session older than 30 days
  is distilled only when Claude Code writes to it again.
- Throwaway sessions imported before this change stay in the database and in search; deleting them is left
  to the owner.
- Claude Code and omp runs inside Vidar, and those command lines outside it, still cannot read or write the
  cards; the memory MCP server in the same roadmap step is a separate change.
