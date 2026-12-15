# Who can see my notes?

Open **Notes** on the rail (or **Memory**: both open the same app, ADR 0048). The sidebar lists all notes,
pinned ones, notes with open to-dos, and every `#tag` you wrote with how many notes carry it; below it, the
memory cards bots read. The middle column lists the notes, pinned first; the right one is the open note.

Only you read your notes. The service reads and writes them for the authenticated connection (`note_list`,
`note_read`, `note_save`, `note_delete`, `note_pin`, `note_search` in `apps/service/src/server.ts`), keyed by
your user in the `notes` table. Notes never go into workspace broadcasts, agent prompts or team messages,
and an agent's `vidar_*` tools refuse every `note_*` request (`NEVER` in `apps/service/src/vidar-control.ts`).
The one way a note's words reach a bot is **Add to memory**: select text, pick the kind (decision, lesson,
preference, project) and it becomes a memory card whose source is the note. Like the rest of the local
database, notes are not encrypted against someone with access to the service's disk.

**The editor** (`apps/desktop/src/noteEditor.ts`) is CodeMirror 6 over the note's Markdown. Decorations draw
it as it reads: `**`, `` ` `` and `[[ ]]` hide until the cursor reaches them, a heading keeps a faint `##` in
the margin, `- [ ]` is a checkbox whose click writes `[x]` back into the text, a code block shows its
language and a copy button, an image line shows the image, `[[Title]]` opens (or creates) that note, and
VID-123 and PR #12 become chips. Selecting text shows a bar: bold, italic, underline, strike, code, link,
heading, list, to-do and Add to memory. The text stays plain Markdown, so the rest below works on it.

**Tags** are the `#words` in the text (`readNote` in `packages/protocol/src/notes.ts`): the list carries each
note's tags, checklist count and whether it has an image, so the sidebar counts without reading every note.

A note saves itself a moment after you stop typing (Ctrl+S saves at once). Every save names the revision
it started from; when another window saved the note first, the service refuses the save and sends the
newer note back. The app then offers both: keep yours (saved on top of the newer one) or use the saved one.
Until a save succeeds the text also waits in the browser's local storage (`noteDrafts.ts`), so a reload or a
closed window brings it back. **Export** downloads the note as Markdown. A viewer can read but not write.

**Search** (Ctrl+K inside the app) asks the service for notes (`note_search`, the FTS5 table of migration 56,
folded so "isik" finds "IŞIK") and memory (`memory_list`), and shows both groups with the match marked.
