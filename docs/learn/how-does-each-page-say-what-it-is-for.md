# How does each page say what it is for?

By its name, and little else. Pages used to open with a paragraph explaining them (a "page intro" with
"Got it" and an ⓘ button to bring it back) and a line under the title saying the same in other words. The
owner found it too much text, so both are gone: a page starts with its title and its content.

`PLACES` in `apps/desktop/src/places.ts` holds every place's name and, only where the name alone does not
say it, a one-line `hint`. Three things read it.

**The sidebar.** Hovering an item shows its name, and its hint when it has one ("Boxes: ESP boards: status
and controls"). "Runs" or "Connections" need none.

**The family tabs.** A page that shares its sidebar item with others shows them as tabs in the pane header
(`PlaceTabs` in `PlaceTabs.tsx`); a tab's tooltip is the hint.

**The pane's title.** `describeView` in `Workspace.tsx` names a page by its `PLACES` name, so the sidebar,
the pane header and the tab agree. A chosen bot keeps its own name.

## Saying the name once

- A page of a family shows the family's tabs in the pane header, in place of the pane's title: the lit tab
  is the name.
- A lone pane (`lone` in `Pane`, a phone's included) leaves the name to the page's own title. A pane beside
  others keeps it, so it still reads once the page scrolls.
- The line under a page's title stays only when it carries live information: "3 unread.", "2/5 online ·
  1/1 brokers", "Next: Morning summary, tomorrow 08:00.", the board's "2 to review · 1 in progress". An
  empty page shows no line at all.

Every text goes through `t`, so it reads in the user's language (see "How does the app speak Turkish?").
