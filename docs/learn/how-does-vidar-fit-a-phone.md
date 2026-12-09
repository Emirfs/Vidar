# How does Vidar fit a phone?

On a phone, a narrow window, or a touch screen held sideways (`useNarrow` in `App.tsx`; the same media
query in `styles.css`, ADR 0039), the app is one pane and its header. There is no top bar and no tab
bar, so the page fills the screen.

## The pane header leads back
The header shows ← and the name of what the pane holds. A page names itself (its title under the header,
or its family's tabs in the header), so for a page the header shows the tabs or no name. Several things sit
next to the name:

- the project, for a conversation;
- the conversation's buttons;
- ×.

The ← (`pane-menu` in `Pane`, `Workspace.tsx`) calls `openMenu` in `PaneActions`, which opens the menu.
On a computer screen the arrow is hidden and the pane's icon shows instead.

## The menu
The menu is the sidebar laid over the whole screen. Top to bottom:

- Vidar's name, search and × to close it;
- New chat;
- the places as one row of chips (Tasks, Devices, Memory, and Designs or Field once they hold something);
- the conversations, which take the rest;
- your profile, with Settings behind it.

Picking a place or a conversation shows it in the pane and closes the menu. A conversation row keeps only
its ⋯. Its "Open on the right" button (`chat-open-beside`) is hidden, since one pane has no right side.

## Tabs are still there
The layout keeps its tabs: a phone only hides the strip. Opening something from the menu replaces what the
pane shows ("How does the sidebar stay short?"), so tabs do not pile up out of sight. A conversation left
in another tab is still in the menu's list.

## The desktop app in a narrow window
In the desktop app the tab bar is also the window's title bar, with its minimize, maximize and close
buttons. A narrow desktop window keeps it, and the menu opens under it (`.tabbar[data-window]`).
