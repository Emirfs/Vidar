# Claude Code's sessions and memories imported

> Amended by ADR 0047: sessions are kept for search and distilled into memory cards, not listed with the
> conversations; throwaway folders and Vidar's own runs are left out; a memory file belongs to its project.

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

## 4. Followed live, when the owner asks

- A switch on the Import page (`claude_code_sync { on, model, memories }`, kept in `ui_state`, off by
  default) makes the service bring Claude Code's work in by itself (`ClaudeCodeSync`,
  `apps/service/src/claude-code-sync.ts`): everything once when it starts and every ten minutes, and between
  those a watcher on `projects` that reads a session file again once it has been quiet for 0.8 s.
- A session read again only gains messages at its end, so its chat gets just the new rows, broadcast as
  `chat_message` like any answer: an open thread shows Claude Code's work as it happens. Rows never change
  once written, which is why each text block of an answer is its own message. When the chat no longer
  holds exactly what was imported (continued in cockpit, or the session rewound in Claude Code), the
  session is written as an import would, beside the chat when it was continued here.
- A change in a memory folder reads everything again, as a memory card needs its project's folder.
- It watches; it does not drive. The chat does not show Claude Code's approvals or let cockpit answer them,
  and a message written here goes to cockpit's model, not into the running Claude Code session.

## Consequences

- Protocol 59 (`claude_code_import`, `ClaudeCodeImportReport`, `claudeCodeImport`, `ChatImported.source`
  `claude-code`), schema v44 (the `chat_search_gone` trigger). Protocol 60: `claude_code_sync`,
  `ClaudeCodeSyncSettings`, `state.claudeCodeSync` (the owner's).
- Settings › Import has a section for Claude Code on this computer, shown to the owner.
- Claude Code's transcript format changes often. The reader takes every field as optional and skips what it
  does not know.
- Going on in Claude Code itself (a run that resumes the session) stays possible later from the same
  `imports` row; it is not built.
- `~/.claude/CLAUDE.md` and project `CLAUDE.md` files are instructions, not memories, and are not read.
