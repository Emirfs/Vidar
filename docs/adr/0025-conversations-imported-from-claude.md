# Conversations imported from Claude

People who used Claude (claude.ai or Claude Desktop) before cockpit want their history with them: to read
it, find what was said, and go on with a conversation. Claude Desktop keeps no conversations on the
computer (it is a claude.ai client; `%APPDATA%\Claude` holds a marker file and logs only), so the one
source is the data export: Settings › Privacy › Export data, a zip with `conversations.json`,
`projects.json` and `users.json`. Anthropic publishes no schema for it.

## 1. An imported conversation is an ordinary chat

- Each conversation becomes a row in `chats` with its messages in `chat_messages`, at Claude's own times:
  the user's prompts and Claude's answers as `user`/`assistant` rows, artifacts as `artifact` events (an
  `update` applied to the version before), thinking as `thinking` events, other tools as `tool_call` and
  `tool_result` events. Only the branch Claude shows is kept (the chain of `parent_message_uuid` from the
  newest message).
- It can go on in cockpit with any model: history is rebuilt from text rows without the provider's payload
  (`toModelMessages`), as for an answer kept as text. The chat's model is the one chosen at import.
- Attached documents (their `extracted_content`) go into the prompt they came with, fenced, so the model
  reads them when the chat goes on. Uploaded files are not in the export; a note names them.
- `ChatSummary.imported` marks it (a tag in the list, a line on top of the thread). Nothing else treats it
  differently.

## 2. The caller's, and only theirs

- The import makes chats owned by whoever imported (`claude_import` is a member request); a viewer cannot
  import. The owner sees them as they see every chat. `forward` is off: imported history never reaches
  Telegram or WhatsApp.
- The service never reads `users.json` (name, e-mail, phone). The file goes only to the service, never to
  a model or another host.
- Claude projects become private notes (description, instructions, documents) when asked, since their
  documents are reference text, not a conversation.

## 3. The file travels over the WebSocket

The client reads the file and sends it in 6 MB chunks as base64 (`import_upload`), and the service keeps
the bytes in memory (512 MB at most, dropped after 10 idle minutes) until `claude_import` reads them. A
path on the service's disk would work only for the owner's desktop app; chunks work the same from the
Settings picker, a drop on the window, a browser, the phone and a team member. The service reads the zip
with the harness's own reader (`openArchive`), no zip library.

## 4. Imports are remembered, so a newer export only brings what changed

`imports` keeps, per user, where each conversation (and project) came from, which chat (or note) holds it,
its `updated_at` in Claude and how many rows it wrote. A later export skips the same conversation, writes a
newer one into the same chat, or, when the chat was continued in cockpit since, adds the newer copy as a
chat beside it so nothing said here is lost. Deleting the chat forgets the import (a trigger); a later
export brings it back.

## 5. Found by search and recall

Imported user and assistant texts go into the FTS5 table `chat_search` (title and text), searched with the
designs' `searchQuery` and joined with `chats` on the caller as owner. `chat_search` answers the Recents
filter and the Import page; `/recall` and the agent's `memory recall` add the best three messages after the
memories and designs (`chat:<id>#<seq>` items). Chats made in cockpit are not indexed: that would be a
broader decision about search across all conversations.

## Consequences

- Protocol 52 (`import_upload`, `claude_import`, `chat_search`, `ChatSummary.imported`, the `import` page,
  `ChatHistoryMessage.chat`), schema v36 (`imports`, `chat_search`, a trigger on `chats`).
- `state.chats` lists the newest 200 chats, so most imported ones sit outside it; `chat_open` now answers
  with the chat itself, and a pane shows any chat its user may open. Sending a message brings it back to
  the top.
- The export's format may change without notice. The reader takes every field as optional, keeps the
  legacy shape (`text` with `<antArtifact>` tags) and reports what it could not read.
- Claude Code's own transcripts (`~/.claude/projects`) are a second source left for later: they could
  become Claude Code runs that resume their session.
