# How do Claude conversations come into cockpit?

Someone who used Claude before cockpit asks Claude for their data (Settings › Privacy › Export data) and
gets a zip by e-mail. Picking it in Settings › Import, or dropping it on the window, turns every
conversation in it into a cockpit chat (ADR 0025).

**Sending the file.** The page reads the file itself and sends it in 6 MB pieces, as base64, with
`import_upload` (`uploadExport` in `apps/desktop/src/claudeImport.ts`). A drop works without the desktop
shell: `FileDrop.tsx` sees a `.zip` (or `conversations.json`) dropped anywhere but a conversation, hands
the `File` to the Import page (`offerClaudeExport`) and opens it. The service collects the pieces in memory
for that user (`ChatImports.upload` in `apps/service/src/chat-imports.ts`).

**Reading it.** `readClaudeExport` (`apps/service/src/claude-export.ts`) opens the zip, takes
`conversations.json` and `projects.json` and never looks at `users.json`. Each conversation becomes rows
the way a chat stores them: prompts with their attached documents' text, Claude's answers, artifacts as
`artifact` events (an `update` is applied to the version before), thinking and tool calls as events. When
Claude kept edited branches, only the one ending at the newest message stays.

**First a count, then the import.** `claude_import` with `dryRun` answers how many conversations,
messages, artifacts and documents there are, and how many are new or newer than what is here. The page
shows that, asks which model to go on with, and then imports for real: in one transaction, chats owned by
the caller, at Claude's dates, never forwarded to Telegram or WhatsApp. The `imports` table remembers each
conversation's Claude id and date, so importing a newer export later only writes what changed.

**Using them.** An imported chat is an ordinary chat with a "Claude" tag and a line on top. Writing in it
goes on with the chosen model, which reads the earlier turns as plain text. Its text is indexed in
`chat_search`: typing three letters in the conversation filter shows matching messages, the Import page
searches them, and `/recall` or the agent's `memory recall` brings the best matches into a new
conversation. Most imported chats are older than the 200 the list keeps; opening one from a search makes
the service send the chat with its messages, and the pane shows it anyway.
