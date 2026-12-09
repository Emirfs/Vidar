# How do tabs and panes work?

Vidar's window works like a terminal multiplexer (tmux, herdr) or Tern: **tabs** along the top, and in
each tab one or more **panes**, split right or down. Each pane shows one thing: a chat, a run, the start
screen, or a page such as Runs.

## The layout is a tree
A tab's panes are stored as a tree (`PaneNode` in `packages/protocol/src/layout.ts`). A leaf is a pane;
a split has two children and a direction:

```text
split row 0.5            ┌──────────┬──────────┐
├─ pane  (chat)          │          │   run    │
└─ split column 0.6      │   chat   ├──────────┤
   ├─ pane (run)         │          │   Runs   │
   └─ pane (Runs page)   └──────────┴──────────┘
```

`row` puts the second child to the right, `column` below; `ratio` is how much room the first child gets.
Splitting a pane replaces its leaf with a split of the old pane and a new one. Closing a pane replaces its
parent split with the sibling, so the sibling takes the space.

## Every change is a function
`apps/desktop/src/layout.ts` holds the changes: `splitPane`, `closePane`, `setRatio`, `toggleZoom`,
`addTab`, `neighbor`. Each takes a layout and returns a new one; nothing is changed in place. That keeps
them easy to test (`layout.test.ts`) and easy to send.

`neighbor` is what Alt+arrow uses: it lays the tree out in a unit square, finds the panes whose edge
touches the current one on that side, and picks the one that overlaps most, so "right" means what you see.

## Who keeps it
The service does (ADR 0007). The window applies a change at once, then sends the whole layout with
`layout_set`; the service saves it in SQLite and sends it to every window in the next `state`. That is why
a second window, or the app after a restart, shows the same tabs. Which tab you are looking at is the one
thing each window keeps for itself.

## Mouse
Everything the keys do can be done with the mouse:

- **Drag a conversation** from the list onto a pane. Dropped in the middle it replaces what the pane
  shows; on the right or bottom edge it splits the pane. A blue frame shows where it will land. Dropped on
  the tab bar it opens in a new tab.
- **Right-click** a conversation, a tab or a pane header for a menu of what you can do there; each entry
  shows its keys, so the menu also teaches them. The "…" button on a list row opens the same menu.
- **Drag a pane by its header** to move it. Over another pane of the tab, a blue half shows where it
  lands: near an edge it goes beside that pane (`movePane` in `layout.ts` takes it out of its place and
  splits the target there); in the middle the two swap. Dropped on the tab bar it gets a tab of its own.
  The header's buttons stay clickable; a lone or zoomed pane has nowhere to go, so it does not drag.
- **Double-click** a pane header to zoom it, again to restore; double-click the empty tab bar for a new tab
  (in the desktop window the tab bar is the title bar, so there a double click maximizes the window).
- The split buttons sit once, at the right of the tab bar, and split the focused pane; the header's
  right-click menu and Ctrl+D do the same. Pane headers carry zoom and close.
- A pane header names what the pane shows, and for a conversation its project by name (`projectName` in
  `ui.tsx`; a worktree adds its own name). The folder, model, tokens and cost show on hover. A lone pane
  among several tabs leaves its name out on a computer screen, since its tab already says it. A page of a
  family shows the family's tabs there instead of its name, and a lone pane leaves a page's name to the
  page's own title (see "How does each page say what it is for?"). A lone pane's buttons are always in
  view; beside other panes they show on hover and on the focused pane.
- Tabs close with their × or a middle click and are reordered by dragging.
- **Drag a tab** out of the window for a window of its own, onto another window's tab bar to move it there,
  or onto a pane to put it beside that pane. Right-click a tab to pin it. See
  [How do tabs move between windows?](how-do-tabs-move-between-windows.md).

A conversation is never open in two panes. A plain click on one that is already open jumps to it; asking
for a place (a menu entry, a drop) moves it there.

## Keys
| Keys (desktop app) | In a browser | Does |
| --- | --- | --- |
| Ctrl+T | Alt+T | New tab |
| Ctrl+W | Alt+W | Close pane (the last pane closes the tab) |
| Ctrl+D / Ctrl+Shift+D | same | Split right / down |
| Alt+arrows | same | Move to the pane on that side |
| Ctrl+Shift+Enter | same | Zoom the pane to the whole tab, and back |
| Ctrl+Tab, Alt+] / Alt+[ | Alt+] / Alt+[ | Next / previous tab |
| Ctrl+1…9 | Alt+1…9 | Go to a tab |
| Ctrl+B | same | Show or hide the sidebar |
| Ctrl+K | same | Every command, by name |

In the sidebar, a click opens a place or a conversation in a new tab (or jumps to the tab already showing
it, in any window; a tab still on the start screen gives way to it), and Shift+click opens it in a pane to
the right. On the phone a click shows it in the one pane there is.
