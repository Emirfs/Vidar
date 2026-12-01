# Claude Code's sessions and memories imported

ADR 0025 brought claude.ai conversations in and left Claude Code's own transcripts for later. People who
worked in Claude Code before cockpit want those too, with what its agent learned about them: everything in
one place, found by search and `/recall`, and able to go on here.

Claude Code keeps both on the computer, under `~/.claude` (or `CLAUDE_CONFIG_DIR`):
`projects/<folder>/<session>.jsonl` holds one session as JSON lines, and `projects/<folder>/memory/*.md` holds
the memory files its agent wrote (front matter with `name`, `description` and a `type`, then the text;
`MEMORY.md` is only their index). Anthropic publishes no schema for either.

## 1. Read from the disk, owner only

- The service reads the folder itself (`claude_code_import`), so nothing is exported, picked or uploaded. The
  folder belongs to the service computer's user, so the request is the owner's only.
- `readClaudeCode` (`apps/service/src/claude-code-import.ts`) reads every top-level session; a subagent's
  session (in the session's own subfolder) is left out, as its parent's tool calls cover it.

## 2. A session becomes an ordinary imported chat

- Not a Claude Code run that resumes its session. A chat gets what ADR 0025 built for imports: the list,
  the tag, search, `/recall`, updates from a newer read. Claude Code drops old transcripts by itself
  (`cleanupPeriodDays`), so a run that resumes one would stop working after a while, and a chat would not.
- The chat works in the session's folder when that folder still exists (home otherwise), so cockpit's
  agent goes on in the same project with the model chosen at import.
- Only the branch Claude Code shows is kept: from the newest prompt or answer back along `parentUuid`, and
  across a compaction along `logicalParentUuid`, so the turns before it stay. Sidechain (subagent), meta and
  compaction-summary entries are left out. What Claude Code adds to a prompt (`<system-reminder>`, command
  output) is removed; a slash command reads as typed. Thinking, tool calls and tool results become events,
  with long tool inputs and outputs cut. Pasted images are not in the transcript; a note says so.
- The title is the name given in Claude Code (`custom-title`), else the first prompt.
- `imports` remembers each session (`claude-code`) like a claude.ai conversation, and
  `ChatImported.source` says which it was (the list shows "Claude Code"). Deleting the chat forgets the
  session (migration 44 widens the trigger), so a later read brings it back.

## 3. Memory files become memory cards

- With `memories`, each memory file becomes a card (ADR 0028) with source `claude-code`, its `description`
  as the title and its text as the card. Its `type` gives the kind: `feedback` is a preference (kept in
  view, as guidance on how to work should be), `project` a project card, `user` and `reference` facts. Tags:
  `claude-code` and the project folder's name.
- `imports` remembers each file (`claude-code-memory`) with its modification time. A file that has not
  changed is not read again, so a card the user deleted stays deleted. A changed file's card replaces the one
  it made before (`replaces`), which stays in the memory timeline.

## Consequences

- Protocol 59 (`claude_code_import`, `ClaudeCodeImportReport`, `claudeCodeImport`, `ChatImported.source`
  `claude-code`), schema v44 (the `chat_search_gone` trigger).
- Settings › Import has a section for Claude Code on this computer, shown to the owner.
- Claude Code's transcript format changes often. The reader takes every field as optional and skips what it
  does not know.
- Going on in Claude Code itself (a run that resumes the session) stays possible later from the same
  `imports` row; it is not built.
- `~/.claude/CLAUDE.md` and project `CLAUDE.md` files are instructions, not memories, and are not read.
