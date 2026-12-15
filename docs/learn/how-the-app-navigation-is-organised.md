# How is the app's navigation organised?

The sidebar holds what you come back to many times a day, and nothing else:

1. **New conversation** and **Search and commands** (Ctrl+K) at the top.
2. **The conversation list**: every chat and run, newest first, grouped by day. Runs that are waiting on
   you (an approval, a question, or a finished turn that takes a follow-up) are pinned above the days in a
   **Waiting for you** group with their count. This count used to be a badge on the Runs page.
3. **The places in groups**: Boxes, Work and a More menu with every other place, Inbox and Settings
   included ("How is the sidebar grouped?").

The list of places is a small array, `NAV_ITEMS` in `apps/desktop/src/App.tsx`. Each entry says its group,
which view it opens, when it counts as the current one, and an optional badge. Adding a place is one entry.

## Settings is a frame, not a new page
Accounts, Telegram & WhatsApp, Schedules, Projects, Spend, Remote access and Team are still separate page
kinds in the layout (`{ page: "accounts" }` and so on). Stored layouts, links between pages and the
service's protocol therefore did not change. `PaneBody` (`apps/desktop/src/Workspace.tsx`) renders each
of them inside `SettingsFrame` (`apps/desktop/src/Settings.tsx`). The frame puts the list of sections
beside the page, each with one line saying what it is for. In a narrow pane the list moves above the page
as a row of chips.

The section list is `SETTINGS_SECTIONS`. Owner-only sections are hidden from members and viewers, as
before; the service refuses them anyway. The frame remembers the section you last opened
(`vidar.settingsSection` in localStorage), so the sidebar's Settings item opens that section. The first
time, it opens Accounts, or the first section you may see.

## Pages in More
Overview and Runs sit in More's menu. Ctrl+K has "Open Overview" and "Open Runs", and the status bar's
"working" figure opens Runs, as before. Every settings section also has its own Ctrl+K entry ("Open
Accounts", "Open Telegram & WhatsApp", …).

## What Ctrl+K shows
Ctrl+K (`CommandPalette.tsx`) reaches every command in the app, but it does not list them all at once.
Before you type, it shows two short groups:

- **Recent**: this window's other tabs (picking one switches to it), then the five conversations that
  changed last.
- **Places**: the sidebar's places and every settings page, the settings pages marked "Settings".

Everything else (Git, devices, tasks, schedules, the pane commands) appears once you type. The typed
words are matched against each command's title and the name of the thing it opens (`rank` in
`paletteMatch.ts`): an exact name first, then a name or title that starts with the words, then a word
inside the title that starts with them, then the words anywhere.

A command can say what it opens (`Command.target`: `page:spend`, `chat:<id>`, `git:<folder>`), and the
palette lists each target once (`unique`): an open tab wins over opening the same page again, and a
repository the service found is not listed twice when it is a project already. A task is started from
its page or its card, so the palette only opens tasks; layout snapshots are restored from Settings ›
Appearance.

## Choosing what a conversation starts
The composer has no drop-downs. Under the text, a row of **chips** picks the mode: Chat, Vidar agent,
Claude Code or omp. An engine that cannot run here is disabled, and its tooltip gives the reason. The
chips are native radio buttons, so the arrow keys move between them. The bar below holds two chips that
open a searchable picker (`Picker` in `apps/desktop/src/Picker.tsx`):

- **Folder**: recent folders, projects and the git repositories the service found. Its search field is the
  same `FolderInput` the dialogs use, so typing a path and pressing Enter uses that path.
- **Model**: grouped by provider, with the last used model first. A model no account offers any more is
  marked unavailable, and so is a provider whose every account needs a login or is rate-limited. When the
  provider has more than one account, the account choice ("Any account" or one of them) sits under the
  list. Claude Code and omp pick their own model, so they show no model chip.

A picker keeps focus in its search field: type to filter, use the arrows to move, Enter to choose and
Escape to close. Focus then goes back to the chip. The picker opens above the chip when there is more
room above, and closes on a click outside it.
