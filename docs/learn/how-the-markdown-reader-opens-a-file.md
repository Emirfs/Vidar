# How does the Markdown reader open a file?

Vidar can be the program that opens `.md` files: double-click one in Explorer and it shows up in Vidar's
right panel, beside what is on screen and set for reading. The reader only reads the file; edit it in your
editor and Vidar shows the new text when you come back to its window.

## From a double-click to the right panel
1. **Windows starts Vidar with the file's path.** The installer registers Vidar for `.md` and
   `.markdown` (`bundle.fileAssociations` in `apps/desktop/src-tauri/tauri.conf.json`). Windows then runs
   `vidar.exe "C:\…\notes.md"`. The first time, Windows asks which app should open Markdown files; choose
   Vidar once.
2. **Only one Vidar runs.** If Vidar is already open, the new process would be a second window. The
   single-instance plugin (`tauri-plugin-single-instance`) stops it at once and hands its arguments to the
   running Vidar, which brings its window to the front.
3. **The shell keeps the paths until the UI asks.** The Rust side (`apps/desktop/src-tauri/src/lib.rs`)
   collects every argument that is an existing file into a list. The UI may still be loading, so the shell
   does not push paths into it; it emits a small `open-files` event, and the UI calls the
   `take_open_files` command, which returns the list and empties it. The UI calls it once at startup and
   again on every event, so no path is lost and none is opened twice.
4. **The UI opens it.** `apps/desktop/src/desktop.ts` does the asking; `App.tsx` waits until the service
   has sent the layout (otherwise a new tab would land in a layout the service then replaces). `openDocs`
   then shows one file in the right panel (the view `file/doc`), or focuses the tab that already shows
   that file. Several files at once get a tab each, with the view `{ page: "doc", path }`. In a browser or
   the phone app none of this runs: there is no shell to ask.

The panel's head has **Open in a tab**, which moves the document into a **document** pane. The panel's
document is kept in memory only, so it is gone after a restart; a document tab is part of the layout and
stays.

You can also open a file by hand: Ctrl+K, "Open a Markdown file…", type a path (`~` is your home folder).

## Dragging files onto the window
Drag one or more `.md` or `.markdown` files from Explorer onto Vidar, anywhere but a conversation: let
go and they open as after a double-click: one in the right panel, several in a tab each. (Dropped on a
conversation, their paths go into its message box instead; CAD files become designs. See "What happens to
files dropped on the window?")

This takes a detour, because two things are in the way:

- **Tauri's own file drop is off** (`dragDropEnabled: false`). On Windows it would take every drag away
  from the page, and Vidar needs the page's drag and drop: board cards, conversations dragged onto panes
  and the tab bar.
- **A page never learns a dropped file's path.** It gets a `File` it can read, not where the file lives,
  and the reader needs the path (the service reads the file, and Reload reads it again).

WebView2, the browser engine inside the Windows app, has a way through: the page may hand `File` objects
to the program hosting it, and the program sees each one with its path.

1. **The page catches file drags.** `apps/desktop/src/FileDrop.tsx` listens on the window before anything
   else does (capture phase) and acts only when the drag carries files. Internal drags never do, so they
   reach the board and the panes untouched.
2. **It hands the files over.** On the drop it calls
   `chrome.webview.postMessageWithAdditionalObjects("vidar:files-dropped", files)`.
3. **The shell reads the paths.** `accept_dropped_files` in `src-tauri/src/lib.rs` listens to WebView2's
   web messages. It takes only that exact message from Vidar's own page (`http://tauri.localhost`, or the
   dev server), reads each file's path and sends the existing ones back to the page as a `files-dropped`
   event. The page opens the Markdown ones with the same `openDocs` a double-click reaches in step 4.

Why a string message: Tauri listens to the same WebView2 messages for its own calls and is asked first.
Its listener fails on anything that is not a string, and WebView2 then stops asking the rest, so an object
would never reach Vidar's listener. With a string, Tauri tries to read it as one of its calls, cannot,
and writes one `JSON error` line to the page's developer console; that line is harmless and expected.

## Reading the file
The UI has no file access of its own; everything goes through the service, like the rest of Vidar:

```text
UI ──doc_read { path }──▶ service: resolve ~, check it is a file under 5 MB, read it
UI ◀──ack { doc: { path, text, mtime } }──
```

`apps/service/src/docs.ts` returns the file's canonical path (the OS's own spelling, so one file has one
path), its text and when it last changed. Only the owner may ask (`apps/service/src/team.ts`): a path can
name any file on the computer, so a team member's phone must not be able to read one.

The pane (`apps/desktop/src/DocView.tsx`) asks again on Reload, on "Reload documents" in Ctrl+K and every
time the window gets the focus back; if the modification time did not change, nothing is redrawn.

## Showing it
The text goes through the same Markdown renderer as chats and runs (`apps/desktop/src/markdown.tsx`:
`react-markdown` with GitHub's tables and task lists). The reader adds three things:

- **Links.** `#anchor` scrolls to the heading with that id (each heading gets GitHub's id: lower case,
  spaces to hyphens). A link to another `.md` file is resolved against the document's folder and opens in
  a new tab from a pane, or in the document's place in the right panel. An `http(s)` link opens in your
  browser through the service (`open_external`).
- **Images.** The desktop app's security policy allows only `data:` images, so a picture next to the
  document is fetched with `doc_asset { path }`, which returns it as a `data:` URL (png, jpg, gif, svg,
  webp, up to 5 MB). Images from the web are shown as a link instead.
- **Reading layout.** About 72 characters a line, centred, larger headings; wide tables and code blocks
  scroll inside their own box, never the pane.

The service must be running: without it the reader has nothing to read with.
