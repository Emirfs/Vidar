# How does the sidebar stay short?

The sidebar should answer one question at a glance: where can I go? Every item needs a name you can read,
and no two items should lead to the same kind of page. Three things in `apps/desktop/src` keep it that way.

**Names, not only icons.** When the sidebar is open, it is one column (`App.tsx`, `.sidebar-panel`). Search
and the fold button sit at the top. Under them come New chat, then the places with their names, then the
conversations, and at the bottom your profile. When it is folded, the icon rail takes over
(`.sidebar-rail`). The rail shows the same places, drawn from the same `places` fragment, as icons with
tooltips. Only one of the two is on screen at a time, so New chat, search and the profile never show
twice. In a narrow window, the open column becomes a drawer over the page.

**Families instead of more items.** Some pages are views of one thing: the parts library belongs to the
designs, the agent map to the bots, the field records to the field overview. `PLACE_FAMILIES` in
`places.ts` groups them. The sidebar has one item per family and opens its first page. Each page in a
family shows its siblings as a strip of tabs at the top of the pane (`PlaceTabs` in `PageIntro.tsx`). The
family's sidebar item stays lit on every page of the family (`current` in `NAV_ITEMS`). A new view that
belongs to an existing place goes into its family, not into the sidebar. The names agree: the sidebar's
Field opens "Field overview", whose sibling tab is "Field records", and each page's title is its tab's name.
A panel that has nothing to do with its page moves to where it belongs (the app test hosts live under
Settings › Projects, not on the ESP Devices page).

**Each place says what it is for.** `places.ts` gives every place a name, a one-line hint (the item's
tooltip) and a few sentences for the page's intro. Settings sections work the same way: they sit under five
headings (`SETTINGS_GROUPS` in `Settings.tsx`), one line each, with their purpose as the tooltip. A settings
page shows no intro of its own, because its title line already says what the section is for.
