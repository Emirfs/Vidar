# How do tabs move between windows?

Vidar's tabs work like a browser's: drag one out of the tab bar and it opens in a window of its own, drag
it onto another window's tab bar and it moves there, pin it and it stays at the left. This note explains
how, using `apps/desktop/src/tabWindows.ts`, `layout.ts`, `Workspace.tsx` (`TabBar`) and `App.tsx`
(`Shell`).

## Two kinds of state
The **layout** (every tab and its panes) is the service's: every window and every device gets the same one
in each `state` frame (see [How do tabs and panes work?](how-tabs-and-panes-work.md)). A pinned tab is
part of it (`LayoutTab.pinned` in `packages/protocol/src/layout.ts`), so a pin comes back after a restart
and on the phone.

**Which window shows a tab** is not. Your laptop's second window means nothing to your phone, so it is kept
in `localStorage` under `vidar.tabWindows`: a map from tab id to the window that claimed it and when.
Every window of the app shares that storage, and the browser's `storage` event tells the other windows the
moment it changes. A tab nobody claims belongs to the **main window**.

```text
layout (service)            vidar.tabWindows (this computer)
  tab a  (pinned)             b → tab-3f9c… at 10:42
  tab b                       c → tab-3f9c… at 10:43
  tab c
  tab d
main window shows a, d      window tab-3f9c… shows b, c
```

`windowOf` in `tabWindows.ts` decides: a claim counts while its window is open (the shell's list of
windows in the desktop app, `getAllWebviewWindows`; a recent heartbeat in a browser) or for 15 seconds after
it was made, while the new window starts. A claim by a window that is gone counts for nothing, so after a
restart, or a crash, every tab is back in the main window without anyone cleaning up.

## Tearing a tab off
`TabBar` puts the tab's id on the drag (`application/x-vidar-tab`). When the drag ends with nobody taking
it (`dropEffect` is `none`) and the pointer outside every window of the app, `Shell` claims the tab for a new label
(`tab-…`) and opens a window there: a Tauri `WebviewWindow` without decorations, like the main one, or a
popup in a browser. The new window loads the same app, reads its own label, and shows only the tabs it
claims. The tab menu's "Move to new window" does the same without the drag. A window's only tab does not
tear off, so no window is left empty.

## Moving a tab
Dropped on another tab bar, the drop reads the id from the drag and claims the tab for that window; the
layout only changes order (`moveTabTo`, before or after the tab under the pointer). That needs the drag
data to reach the other window's page, which the desktop app's windows do not always pass on. So when a
drag ends with nobody taking it, `dropTarget` asks the shell where the cursor is and where each window
lies (`cursorPosition`, `outerPosition`, `outerSize`): over another window of the app, the tab moves there;
outside every window, it tears off. That is how a torn-off tab goes back: drag it onto the main window. "Move to the main window" (or to another window) in the
tab menu claims it for that window and asks it to show the tab: a small `vidar.windowCall` message in
storage, and the desktop app brings that window forward.

Dropped on a pane instead, the whole tab moves into the tab you are looking at, beside that pane:
`mergeTab` puts the dropped tab's tree at that edge of the pane, half and half, and removes the tab.

## Pinning
`pinTab` sets `pinned` and moves the tab to the end of the pinned ones; `addTab`, `moveTab` and `moveTabTo`
keep every pinned tab before every other one, so no drag can mix them. A pinned tab shows only its icon,
has no × and ignores a middle click; "Close other tabs" (`closeOtherTabs`) leaves pinned tabs and the tabs
of other windows open.

## Closing
In the desktop app, closing a torn-off window closes its tabs, as a browser does: its `onCloseRequested`
sends the layout without them before the window goes. A window whose last tab left closes itself. Closing
the main window quits: the other windows go too, and their tabs are the main window's next time. In a
browser, a closed popup's tabs go back to the main window a few seconds later (its heartbeat runs out),
because a page cannot reliably talk to the service while it unloads; a reload keeps them.

## The sidebar opens tabs
A plain click on a place or a conversation in the sidebar opens it in a new tab (`openFromSidebar` in
`App.tsx`), like a link opened in a new browser tab: if it is open already, in any window, that tab is
shown instead, and a tab still on the start screen gives way to it. Ctrl+click and Shift+click keep their
meaning (new tab, pane to the right), and a narrow window (the phone) keeps replacing what it shows.
