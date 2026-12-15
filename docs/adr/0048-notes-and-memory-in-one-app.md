# 0048. Notes and memory in one app

Status: accepted (2026-12-15)

## Context

The notebook and the memory page were two places that did not look alike: a split Markdown editor with a
preview beside it, and a form-heavy list of cards. The owner approved a prototype that puts both in one
notes app with three columns like Bear: a sidebar of filters, a list, and the open note or card.

## Decision

- **One app, two groups.** `PaneView` `notebook` and `memory` both render `NotesPage`; each takes an optional
  `filter` (`pinned`, `todo`, `tag:<tag>`; `claude-code`, a card kind, `graph`, `pool`). The rail keeps an icon
  for each; from one, the other's icon switches the same pane. While the app is in the focused pane the
  sidebar's list shows its filters (`NotesNav`) in place of the conversations.
- **Tags come from the text.** A `#tag` in a note is its tag; there are no folders. The service sends each
  note's tags, checklist count and image flag with the list (`readNote` in the protocol), so the sidebar and
  the list need no note's whole text.
- **The editor is CodeMirror 6 with live-preview decorations** (`noteEditor.ts`). The text stays Markdown:
  revision-checked saves, local drafts and the full-text search (`note_search`) work on plain text as
  before. A contenteditable renderer would have to turn HTML back into Markdown on every keystroke, which
  loses marks and fights the caret; CodeMirror only changes how the text is drawn (marks hidden until the
  cursor reaches them, checkboxes, code headers, images, chips) and is small next to the rest of the app.
- **Notes stay private.** Agents cannot read or write notes: the `note_*` requests are never sent by an
  agent (`vidar-control.ts`). Only a selection the user adds with "Add to memory" becomes a card, with the
  kind the user picks and `note:<id>` as its source.
- **A Claude Code session opens read-only.** A card distilled from Claude Code opens the session it came from
  (`claude_code_session`); such a chat shows no composer, since its work already became cards (ADR 0047).

## Consequences

The old notebook and memory pages are gone. The memory graph and the team pool are views of the app
(`graph`, `pool`); recent changes, Undo and the memory route live in its Info panel.
