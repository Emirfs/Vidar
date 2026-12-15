# How does work done in Claude Code become Vidar's memory?

When you work in Claude Code outside Vidar, the decisions you reach and the lessons you learn there should
reach Vidar's agent too. Vidar does not show those sessions as chats. It turns each finished session into
memory cards, the same kind of cards a quiet Vidar chat leaves behind (ADR 0047).

**Reading the sessions.** With "Follow Claude Code" on (Settings › Connections › Import from Claude), `ClaudeCodeSync`
(`apps/service/src/claude-code-sync.ts`) reads `~/.claude/projects` when the service starts and every ten
minutes, and watches the folder in between. Each session is stored as a chat, with its messages indexed for
search (`ChatImports.claudeCode` in `chat-imports.ts`), but `listChats` in `db.ts` leaves those chats out,
so the conversation list never shows them. Searching imported conversations still finds their text, and the
agent's recall still quotes it.

**Leaving out throwaway work.** `isScratch` (`claude-code-import.ts`) looks at the session's folder name and
the path it worked in. Sessions in the temp folder, in scratch, smoke or spike folders, in Vidar's talk test
or in a worktree are not stored at all. Neither is a session that is a Vidar run's own Claude Code session
(`db.runSessions()`), since that run already shows it.

**Waiting for the session to end.** Claude Code has no "session ended" signal, so quiet stands in for it.
Each time the watcher sees a session grow, `ClaudeCodeMemory.touched` (`claude-code-memory.ts`) restarts
the distiller's ten-minute timer for `claude-code:<session>`. When the timer runs out, the `Distiller`
(`distill.ts`) reads the prompts and answers written since its last mark and asks the model for at most
eight cards.

**The first time.** After each read of the folder, `ClaudeCodeMemory.catchUp` looks for quiet sessions of the
last 30 days that have something new. It writes a count to `service.log`, then distils the newest 20, then
the next 20 at the next read, until none are left or $5 is spent (the spend is kept in `ui_state`, so a
restart does not reset it). After that, each read catches up on sessions Claude Code wrote to since, for
work done while the service was off.

**Which project a card belongs to.** A session that worked in a registered project gives cards with that
project's id, tagged `claude-code` and the folder's name. Before asking, the distiller shows the model all of
that project's cards, not only the newest ones, so it does not repeat what an older card says. The model
marks a card `general` when it holds everywhere, such as how you like answers written, and that card stays
unscoped. Claude Code's own memory files are placed the same way: a `feedback` file is a preference of its
project, or a lesson when no registered project matches. `Memories.pinned` gives a new conversation only the
general preferences and those of its own project, so one repository's rules do not show up in another's
chats.

**Seeing them.** The memory page has a "Where from" filter: Claude Code, Vidar (the agent and its
distillations) or by hand. Each card also shows where it came from. A Claude Code card's source,
`claude-code:<session>`, names the session it was distilled from.
