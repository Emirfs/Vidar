# How do Claude Code sessions and memories come into Vidar?

Claude Code keeps everything it did on this computer under `~/.claude`. Settings › Import › "Claude Code on
this computer" brings it in without exporting anything (ADR 0029).

**Finding it.** The service reads the folder itself: `claude_code_import` points `readClaudeCode`
(`apps/service/src/claude-code-import.ts`) at `~/.claude` (or `CLAUDE_CONFIG_DIR`). Only the computer's owner
may ask, since it is their folder. Each project folder under `projects` holds session files
(`<id>.jsonl`, one JSON object per line) and maybe a `memory` folder.

**Reading a session.** `readSession` takes the lines of one file. Claude Code writes one line per prompt,
per block of an answer and per tool result, each pointing at the line before it (`parentUuid`). Editing a
prompt starts a second chain, so the reader walks back from the newest line and keeps only that branch; a
compaction starts a new chain but names the old one (`logicalParentUuid`), so the turns before it stay.
Prompts lose what Claude Code added for the model (`<system-reminder>` and the like), paragraphs of one
answer join into one message, and tool calls, their results and thinking become events, as a Vidar run
shows them.

**Reading memories.** Each `memory/*.md` file other than `MEMORY.md` is one memory: `readMemory` takes its
front matter (`description`, `type`) and its text. `feedback` memories become preference cards of the
registered project their folder worked in (a lesson when there is none), so they stay in view in that
project's conversations only (ADR 0047); `project` ones project cards; the rest facts. Each is tagged
`claude-code` and with its project's folder name.

**Leaving things out.** Sessions and memories in throwaway folders (the temp folder, scratch, smoke and spike
folders, Vidar's talk test, worktrees) are not read in, and neither is a session that a Vidar run already
shows (`isScratch`, `db.runSessions()`).

**First a count, then the import.** A dry run says how many sessions, messages, tool calls and memory files
there are, and how many are new or changed. Importing writes each session as a chat of the owner
(`ChatImports.claudeCode` in `chat-imports.ts`): at Claude Code's dates, never forwarded to Telegram or
WhatsApp, working in the session's folder, and left out of the conversation list (`listChats`). The
`imports` table remembers each session and each memory file, so the next read only writes what changed; a
changed memory file's new card replaces the old one.

**Following them.** With "Follow Claude Code" on, the service does all this by itself (`ClaudeCodeSync` in
`claude-code-sync.ts`). It watches the `projects` folder; when Claude Code writes to a session file and then
pauses for under a second, the file is read again. Claude Code only adds lines, so the session only gains
messages at its end: `ChatImports.followSession` appends just those to the chat and sends each one to a
window that has it open. A full read every ten minutes catches anything the watcher missed.

**Using them.** A session is not a conversation in the list: searching imported conversations finds its
text and opens it, and the agent's recall quotes it. What lasts from it becomes memory cards once it has
gone quiet, as "How does work done in Claude Code become Vidar's memory?" explains.
