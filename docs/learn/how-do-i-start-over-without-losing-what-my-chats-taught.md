# How do I start over without losing what my chats taught Vidar?

Settings › Agent › Behaviour has a panel called **Start fresh** (Turkish: Sıfırdan başla). It does two things,
in order: everything your chats hold goes into memory, then the chats are cleared after a backup (ADR 0049).

**Counting.** When the panel opens it asks the service `fresh_start_counts`. `FreshStart.counts`
(`apps/service/src/fresh-start.ts`) lists every chat of yours, the hidden Claude Code session copies too, and
asks the `Distiller` (`distill.ts`) how much each one said since its last distillation (`pending`). A chat
with enough new text is "not in memory yet". Bot lessons that are not cards yet are counted beside them.

**Putting it into memory.** "Put into memory" sends `fresh_start_distill` with your cap. `FreshStart.start`
first turns each bot lesson into a `lesson` card tagged with the bot's name, without a model call. Then it
goes through every chat, session and run with something new, newest first, and calls `Distiller.distill`
for each with the source it built itself: unlike a quiet spell, it reads bots' and boxes' chats too. The
distiller's marks (`distilled:<ref>` in `ui_state`) are the same ones the quiet path keeps, so nothing is
read twice. Old Claude Code sessions are read whatever their age; the 30-day limit and the $5 budget of
`ClaudeCodeMemory` do not apply here.

**Not racing the quiet path.** While it runs, `FreshStart` holds the distiller (`Distiller.hold`). A chat that
goes quiet meanwhile waits another ten minutes, and Claude Code's catch-up pass skips its turn. And the
distiller never reads one conversation twice at once: a second call waits for the first.

**Watching it.** After each source the service sends a `fresh_start` event: how many are done, what was
spent of the cap, how many cards were written and which conversation is being read. The panel draws it as a
bar (`FreshStartSettings.tsx`). It stops at the cap, or after the call in flight when you press Stop. A
conversation the model gave no readable answer for is counted as skipped; run it again for those.

**Clearing.** "Clear the chats…" first asks for a dry run of `fresh_start_clear`, so the confirm can say
what goes and what stays. The bots you tick stay; a box's bot always stays with its box. On "Back up and
clear" the service copies the database with `VACUUM INTO` into `backup-<date>-<time>/vidar.db` in its data
folder and stops if that fails. Then it removes the other bots, and deletes every chat except the kept
bots' chats, the boxes' chats, the Telegram and WhatsApp chats and your pinned chats. Memory, notes, spend
and everything else are other tables and stay. The panel shows where the backup went.

**Claude Code sessions stay gone.** Deleting a chat would let the next read of `~/.claude` bring its
session back. So before deleting, `ChatImports.clearSessions` (`chat-imports.ts`) writes an `imports` row of
source `claude-code-cleared` for each session, with its last write. A read of the folder skips a session
with such a row until Claude Code writes to it again; then it comes back as new work, and only what is new
since its last distillation is distilled.
