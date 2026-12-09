# How does each page say what it is for?

Every place in the app has a short description in one table, `PLACES` in `apps/desktop/src/places.ts`:
its name, one line about what you find there, and two or three sentences on what it is for and how to use
it. Three things read it.

**The sidebar.** Under Inbox the places come in two groups (`NAV_GROUPS` in `App.tsx`): "Your work"
(Board, Notebook, Designs, Artifacts, Memory) and, for the owner, "Automation" (Bots, Agent map, Devices,
Operations, Field records). Automation starts folded so the everyday places stand out; a click on its name
unfolds it, and it shows anyway while one of its pages is open or the sidebar is an icon rail. Which groups
are folded is kept in the browser. Hovering an item shows its name and the one line from `PLACES`.

**The page intro.** Above a page's own content, `PageIntro` (`PageIntro.tsx`) shows the sentences about it
with "Got it". That folds the intro for that page; the ⓘ button in the pane's header (`IntroButton`)
brings it back or folds it again. Folded pages are kept in the browser. Conversations, a task, a design, a
document and Git show their own content and have no intro.

**The pane's title.** `describeView` in `Workspace.tsx` names a page by its `PLACES` name, so the sidebar,
the pane header and the tab agree. A chosen bot keeps its own name.

## Saying the name once

A page's name could show four times: on the tab, in the pane header, in the intro and as the page's
title. Now each says something else:

- A page of a family shows the family's tabs in the pane header (`PlaceTabs`), in place of the pane's
  title: the lit tab is the name.
- A lone pane (`lone` in `Pane`, a phone's included) leaves the name to the page's own title. A pane beside
  others keeps it, so it still reads once the page scrolls. The header then holds the pane's buttons, which
  a lone pane shows all the time instead of on hover.
- The intro is only the sentences, without the name.
- The line under the page's title stays when it carries live numbers ("0 of 2 online"). When it only says
  what the page is for in other words, the page marks it `data-about`, and it steps aside while the intro
  shows (`.pane-body:has(> .page-intro) [data-about]` in `styles.css`). After "Got it" the title and that
  one line are left.

All three texts go through `t`, so they read in the user's language (see "How does the app speak
Turkish?").
