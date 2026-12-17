# What is in the sidebar, and what does Home show?

The sidebar answers "where can I go, and which conversations are there?", Home answers "what needs me?"
(ADR 0045 and its amendment). The sidebar lives in `App.tsx` and `Conversations.tsx`, Home in `Home.tsx` and
`RightPanel.tsx`; their styles in `styles/shell.css`.

## The sidebar: a rail and a list

The **rail** is the narrow column of icons, always there unless the sidebar is hidden. `NAV_ITEMS` lists
every place once, with its `spot`:

- **main**: Home, Boxes, Jira, GitHub, Usage, at the rail's top. Home's badge is the number of things
  waiting; Home opens the Home page, the board.
- **boxes**: Field, an icon under Boxes once the field has sites, incidents, maintenance or work orders
  (`shown`).
- **tools**: Notes under the divider, and Mail accounts, Memory and Designs once turned on. Artifacts is a
  tab of the Notebook (`PLACE_FAMILIES` in `places.ts`, drawn by `PlaceTabs`).
- **tabs**: Board, Bots, Agent map, Agent conversations, Artifacts. They have no icon: they are tabs of
  their place, and Ctrl+K lists them.
- **settings**: the gear at the rail's foot. GitHub and Mail accounts are places, not Settings pages
  (`SETTINGS_PAGES` in `Settings.tsx` leaves them out), so they open without the Settings frame;
  Settings › Connections lists them and opens them as pages.

Which places the rail shows is the owner's (Settings › Appearance › Places in the rail). Home, Crew, Boxes,
Jira, GitHub, Usage and Notes are on it by default; Field, Mail accounts, Memory and Designs are off.
`look.places` keeps only the places he switched (`{ "memory": true }`), and `onRail` (`railPlaces.ts`)
falls back to each place's default, so a preference saved before the setting existed shows the default
rail. A place off the rail is still in Ctrl+K and still opens from links.

With the list hidden (`look.sidebar` is `rail`) the bots stand on the rail as their faces; a click opens
the bot's chat.

The **list** beside the rail holds New chat and the conversations (`ConversationList`): **Pinned** first,
then **Chats**, newest first, the bots' and boxes' chats among them with their faces. A chat is pinned from
its row's menu: `chat_pin` sets `ChatSummary.pinned`, which the service keeps in the chat's row, so every
window agrees. The search button shows the filter and the grouping: newest first, or by project (folders
and topics). Working, waiting and done are not groupings here: Home's lanes show them. Each row is one line
(`RowLine`): the conversation's face (`chatFace`: a bot's chat in its bot's colour, a box's in its box's,
any other grey), its title, bold while it has news, and at the right how long its agent has worked
("0:42"), "question" while it waits on you, or when it last moved. A thin bar at the row's left edge is
blue while it works, amber while it waits and red when the run failed.

Three folds keep the list short (`foldList` in `listFolds.ts`, tested in `listFolds.test.ts`):

- A schedule's runs (`RunSummary.scheduleId`) are one row named after the schedule, with a clock. A
  follow-up schedule keeps one run, so the row is usually that run; with more, it shows the newest one's
  face and state and opens to the rest.
- What has not moved for 14 days goes under **Older** at the foot, folded, unless it is pinned or waits for
  you.
- Failed runs leave the rest and gather in one folded row at the very bottom, "3 failed", red. **Clear**
  asks once in place, then sends `run_remove` with all of them. A run's own menu has Delete too, with the
  same question, while the run rests.

Folder and topic headings start open and the three folds start closed; which ones you flipped is kept in
`localStorage` as `vidar.sidebar.folded` (`useFolded`). While you type in the filter, everything is open.

"News" comes from `seen.ts`: one store per window of when each conversation was last looked at. The shell
marks whatever its panes show as seen; anything that moved since is news, in the list and as a ✓ on its tab.

`Preferences.look.sidebar` picks full (rail and list), rail, or none; Ctrl+B goes round the three and the
list's own button collapses it to the rail. On a phone both columns are a drawer over the chat, opened by
the button at the tab strip's left.

## Opening things

`openFromSidebar` decides where a click from the sidebar or a Home card lands. An empty new chat in the
focused pane takes it (so the strip's "two panes" then a click fills the second pane). Otherwise a page or
conversation already open is shown where it is, its tab brought forward; anything else opens in a tab of its
own, one chat per tab. Ctrl or ⌘ opens a new tab and Shift a pane to the right, as everywhere else.

## Home

`waitingFor(workspace, update)` collects what waits for you, loudest first: approvals and questions of the
runs and chats you may answer, bots whose goal is in review, held agent conversations, stopped bots, open
incidents, boxes with faults, budgets past 80 %, a downloaded update. The rail's badge, the right panel's
toggle, the status bar and the window title count that list (`useWaitingCount`).

Home draws it as cards in three lanes (`HomeCards`): **Waiting for you** (a conversation's asks gathered on
one card, then the other kinds, each with its own buttons, which send the same requests the conversation
would: `run_answer`, `chat_answer`, `goal_review`, `talk_resume`, `talk_drop`, `bot_retry`, …; a
`jira_comment` approval shows the comment it would post, with Send and Deny), **Working** (the conversations
whose agent works now) and **Done** (those that answered in the last 12 hours). How a card knows what an
agent does is in [how-does-home-know-what-an-agent-is-doing.md](how-does-home-know-what-an-agent-is-doing.md).

The **Home page** (`{page: "home"}`) is the board: three columns of full cards, every card in view, with
the owner's day in one line (`dayLine` in `DayFlow.tsx`) and "Today's flow" folded under it. The rail's
Home, the right panel's ⤢, the status bar's count and a notification about what waits open it through
`openFromSidebar` (`openHome` in `App.tsx`); Ctrl+K opens it in the focused pane, like any place.

Home is also the first tab of the **right panel** (`RightPanel.tsx`), beside the panes of every window: the
compact cards with the usage bars at their foot. Whether the panel is open and which tab it shows are kept
per window in localStorage (`useRightPanel`); Ctrl+. and its ✕ close it. While the Home page is on screen
the panel leaves its Home tab out (`homeShown`), so the cards never show twice; with no other tab the
panel stays away, its open flag kept, and the strip's toggle shows the waiting count until the page goes.
On a phone the panel is a sheet over the chat. More tabs join Home in the panel through
`publishPanelTabs`: the focused conversation's Changes, Document and Plan (see
[how-does-the-right-panel-show-what-a-chat-changed.md](how-does-the-right-panel-show-what-a-chat-changed.md)).

A stored layout that names a removed page (Overview, Runs, Inbox, Today, Field overview) opens Home there:
`PaneView` maps them before it checks the view. A fresh workspace starts on a new chat, with Home in the
panel beside it (`defaultLayout`).
