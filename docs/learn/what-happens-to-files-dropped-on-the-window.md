# What happens to files dropped on the window?

Drag files from Explorer onto Vidar's window. What they become depends on what they are and where they
land (`planDrop` in `apps/desktop/src/dropRoute.ts`):

| Dropped on | CAD file (STEP, IGES, STL, KiCad, `.sc`) | Any other file or folder |
|---|---|---|
| a conversation (a pane with a message box) | brought in as a new design | its path goes into the message box |
| anywhere else | brought in as a new design | Markdown opens as a document; the rest is skipped with a note |

While the files hover, the window says which of the two will happen.

**Getting the paths.** A web page never learns where a dropped file lives, and every case above needs the
path: the service reads the file, not the page. So `FileDrop.tsx` catches file drags on the window before
anything else (capture phase; internal drags such as board cards carry no files and pass untouched),
remembers the message box under the drop (`composerIn` in `Composer.tsx`), and hands the `File`s to the
desktop shell with `chrome.webview.postMessageWithAdditionalObjects("vidar:files-dropped", files)`.
`accept_dropped_files` in `src-tauri/src/lib.rs` reads each file's path from WebView2 and sends the
existing ones back to the page as a `files-dropped` event (`onDroppedFiles` in `desktop.ts`). See "How
the Markdown reader opens a file" for why the message has to be a string.

**What each case does.**
- A CAD file goes to the service as `design_import`, which brings it in through SolidCraft's command-line
  program (see "How does a design get made without a window?"). The last one opens beside the pane, or in
  it when the Designs page was showing.
- On a conversation, the paths go into its message box, one quoted path a line, at the end of what is
  already typed. Nothing is sent: you add what the agent should do with them. The agent of your own chats
  and runs may read any path, so it opens them with its file tools.
- Markdown elsewhere opens in the reader, as a double-click does: one file in the right panel beside what
  is on screen, several in a tab each.

This works in the Windows desktop app only; a browser or the phone app never sees the paths.
