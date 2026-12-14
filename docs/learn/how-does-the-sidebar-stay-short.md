# How does the sidebar stay short?

The sidebar should answer one question at a glance: where can I go? Every item needs a name you can read,
and no two items should lead to the same kind of page. Four things in `apps/desktop/src` keep it that way.

**Names, not only icons.** When the sidebar is open, it is one column (`App.tsx`, `.sidebar-panel`). Search
and the fold button sit at the top. Under them come New chat, then the places with their names, then the
conversations, and at the bottom your profile. When it is folded, the icon rail takes over
(`.sidebar-rail`). The rail shows the same places, drawn from the same `places` fragment, as icons with
tooltips. Only one of the two is on screen at a time, so New chat, search and the profile never show
twice. In a narrow window, the open column becomes a drawer over the page.

**Families instead of more items.** Some pages are views of one thing: the board belongs with the inbox
(Inbox), the bots and the agent map with the devices, the notebook and the artifacts with the memory, the
parts library with the designs, the field records with the field overview. `PLACE_FAMILIES` in
`places.ts` groups them. The sidebar has one item per family and opens its first page. Each page in a
family shows its siblings as tabs in the pane header, in place of its title (`PlaceTabs` in `PageIntro.tsx`). The
family's sidebar item stays lit on every page of the family (`current` in `NAV_ITEMS`). A new view that
belongs to an existing place goes into its family, not into the sidebar. The names agree: the sidebar's
Field opens "Field overview", whose sibling tab is "Field records", and each page's title is its tab's name.
A panel that has nothing to do with its page moves to where it belongs (the app test hosts live under
Settings › Projects, not on the ESP Devices page).

**Only places that hold something.** A place can say when it is in use (`inUse` in `NAV_ITEMS`): Designs
when there is a design, Field when there is a site, a box or an incident, Agent conversations once two
agents wrote to each other (its badge counts the held ones). Until then it is not in the
sidebar, unless it is the page open now. So the list is Inbox, Devices and Memory on a new computer, and the
conversations get the room. Every page stays one Ctrl+K away (`OTHER_PAGES` lists the ones without an item
of their own). A place appears by itself the moment it has something in it.

**A click takes the pane, not a new tab.** A sidebar click shows the place in the focused pane, like a link
in a browser (`openFromSidebar`). A page or conversation already open somewhere is focused instead. Ctrl or
⌘ with the click opens a new tab and Shift a pane to the right, as everywhere else, so tabs pile up only when
you ask for them. A tab another window holds is left alone and the place opens in a tab of its own.

**Each place says what it is for.** `places.ts` gives every place a name, a one-line hint (the item's
tooltip) and a few sentences for the page's intro. Settings sections work the same way: they sit under five
headings (`SETTINGS_GROUPS` in `Settings.tsx`), one line each, with their purpose as the tooltip. A settings
page shows no intro of its own, because its title line already says what the section is for.
