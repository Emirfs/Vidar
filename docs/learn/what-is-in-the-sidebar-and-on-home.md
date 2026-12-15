# What is in the sidebar, and what does Home show?

The sidebar answers "where can I go?", Home answers "what needs me?" (ADR 0045). Both live in
`apps/desktop/src`: the sidebar in `App.tsx`, Home in `Home.tsx`.

## The sidebar

`NAV_ITEMS` lists every place once, with its `spot`:

- **main**: Home (its badge is the number of things waiting), Boxes, Jira, GitHub, Usage. Under Boxes each
  box is a row with its face and its state in a word (`boxState` in `Face.tsx`), up to `SIDEBAR_BOXES`.
- **boxes**: Field, listed under the boxes only once the field has sites, incidents, maintenance or work
  orders (`shown`).
- **tools**: Mail accounts, Designs, Memory, Notebook, Artifacts: one row of icons at the foot.
- **tabs**: Board, Bots, Agent map, Agent conversations. They have no row: they are tabs of their place
  (`PLACE_FAMILIES` in `places.ts`, drawn by `PlaceTabs`), and Ctrl+K lists them.
- **settings**: the Settings row above your profile.

The conversations sit under **Chats** between the places and the foot. Folded, the sidebar is a rail of
icons (`.sidebar-rail`): Home, a Chats icon that opens the sidebar, Boxes with each box's face, the other
places, the tools in a column, Settings. On a phone the open column is a drawer over the page.

A click shows the place in the focused pane, like a link (`openFromSidebar`); a place already open is focused
instead. Ctrl or ⌘ opens a new tab, Shift a pane to the right.

## Home

`waitingFor(workspace, update)` collects what waits for you, loudest first: approvals and questions of the
runs and chats you may answer, bots whose goal is in review, held agent conversations, stopped bots, open
incidents, boxes with faults, budgets past 80 %, a downloaded update. Each becomes one row with a face, a
title, one detail line and its own buttons, which send the same requests the conversation would
(`run_answer`, `chat_answer`, `goal_review`, `talk_resume`, `talk_drop`, `bot_retry`, …). A `jira_comment`
approval is shown as the comment it would post, with Send and Deny. The sidebar badge, the status bar and the
window title count the same list (`useWaitingCount`).

Above the rows, a greeting and the day in one line (`dayLine` in `DayFlow.tsx`): the first line of the day's
summary, else what `TodayManager` counted. "Today's flow" unfolds `DayFlow`: other days by arrow or date, the
summary in full with its button and its daily time, and the timeline with a filter per kind. Below the rows,
the team: each bot's face and state word; a click opens its chat.

A fresh workspace starts on Home (`defaultLayout`). A stored layout that names a removed page (Overview,
Runs, Inbox, Today, Field overview) opens Home there: `PaneView` maps them before it checks the view.
