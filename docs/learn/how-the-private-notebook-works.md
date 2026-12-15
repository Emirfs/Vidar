# Who can see my notebook?

Open **Notebook** in the sidebar. It is a notes app: your notes on the left, pinned ones first and then the
most recently changed, with a search over titles and text; the open note on the right with its title and
text. **Write** shows only the editor, **Read** only the rendered Markdown, **Split** both side by side.

Only you. The service reads and writes notes for the authenticated connection (`note_list`, `note_read`,
`note_save`, `note_delete`, `note_pin` in `apps/service/src/server.ts`), keyed by your user in the `notes`
table, never by a user id the page sends. Notes never go into workspace broadcasts, agent prompts or team
messages, so no agent can read them. Like the rest of the local database, they are not encrypted against
someone with access to the service's disk. Removing a team user deletes their notes.

A note saves itself a moment after you stop typing (Ctrl+S saves at once). Every save names the revision
it started from; when another window saved the note first, the service refuses the save and sends the
newer note back instead of writing over it. The page then shows both choices: keep yours (saved on top of
the newer one) or use the saved one.

Until a save succeeds, the text also sits as a draft in the browser's local storage, keyed by the service,
your user and the note (`apps/desktop/src/noteDrafts.ts`), so a reload, a closed window or a restarted app
brings it back with a note saying so. A successful save, "Use the saved one" or deleting the note drops
the draft. If the note was saved elsewhere while the draft waited, the page offers both choices as above.
**Export** downloads the open note as a Markdown file. A viewer can read notes but not write them.

The search asks the service (`note_search`), because the list only carries the first 160 characters of
each note. The service keeps a full-text index, the FTS5 table `note_search` (migration 56,
`apps/service/src/note-search.ts`), holding each note's title and whole text folded the way memory folds
words: lowercase, accents dropped, Turkish "ı" and "i" the same, so "isik" finds "IŞIK" and "kusada" finds
"Kuşadası". SQLite's own tokenizer leaves "ı" apart from "i", so the service writes the folded copy itself
on every save; a trigger removes it when the note goes. Every word of the search must start a word in the
title or text. Each match comes back with the words around its first place in the text, and the list shows
them under the note's title with the matching word marked.

The notebook used to be one text per user. When the service updated its database (migration 24), each
non-empty old notebook became that user's first note, titled "Notebook".
