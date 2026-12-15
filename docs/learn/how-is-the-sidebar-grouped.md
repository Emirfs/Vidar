# How is the sidebar grouped?

The sidebar should answer one question at a glance: where can I go? It does so in a few short groups, each
under a small heading, and one More item for everything else. All of it lives in `apps/desktop/src/App.tsx`.

**Names, not only icons.** When the sidebar is open, it is one column (`.sidebar-panel`). Search and the fold
button sit at the top, then New chat, then the groups, then the conversations under **Chats**, and your
profile at the bottom. When it is folded, the icon rail takes over (`.sidebar-rail`): the same groups as icons
with tooltips, a little apart, More last. Only one of the two is on screen at a time. In a narrow window the
open column becomes a drawer over the page, and on a phone each group is a row of chips under its heading.

**Every place has a group.** `NAV_ITEMS` lists every place once, with its `group`:

- **Boxes**: All boxes (the ESP boards' page), then each box by name with its face, lit while it is online
  (up to `SIDEBAR_BOXES`; the Boxes page shows every one). A click on a box opens its own pane.
- **Work**: Today, Agent conversations, Jira, Field and GitHub. They are always listed for the owner, whether
  or not they hold anything yet, with their badges: held conversations on Agent conversations, open incidents
  on Field.
- **More**: one item that opens a menu (`menu.tsx`) with every other place: Inbox, Board, Overview, Runs,
  Memory, Notebook, Artifacts, Designs, Bots, Agent map, Mail accounts and Settings. The menu takes the arrow
  keys and Escape like every menu in the app. Inbox's unread count shows on the More item itself, so it stays
  in sight.

`NAV_GROUPS` gives the headings their order. A group with nothing a member may see (Boxes and Work are the
owner's) is left out. A new place is one entry in `NAV_ITEMS` with its group; nothing else changes.

**Families give tabs.** Some pages are views of one thing: the board and Jira beside the inbox, the bots and
the agent map beside the boxes, the notebook and the artifacts beside the memory, the parts library beside the
designs, the field records beside the field overview. `PLACE_FAMILIES` in `places.ts` groups them, and each
page in a family shows its siblings as tabs in the pane header (`PlaceTabs` in `PlaceTabs.tsx`). A sidebar
item stays lit while its page is open (`current` in `NAV_ITEMS`); More stays lit while one of its places is.

**Ctrl+K still reaches every page.** The palette lists every place under Places before you type (`commands`
in `App.tsx`), the settings pages with them, so a place in More is one search away as before.

**A click takes the pane, not a new tab.** A sidebar or More click shows the place in the focused pane, like a
link in a browser (`openFromSidebar`). A page or conversation already open somewhere is focused instead. Ctrl
or ⌘ with a sidebar click opens a new tab and Shift a pane to the right, as everywhere else. A tab another
window holds is left alone and the place opens in a tab of its own.

**Each place has a name.** `places.ts` gives every place its name and, where the name alone does not say it,
a one-line hint for the item's tooltip. Pages carry no explanatory paragraph. Settings sections sit under five
headings (`SETTINGS_GROUPS` in `Settings.tsx`), one line each, with their purpose as the tooltip.
