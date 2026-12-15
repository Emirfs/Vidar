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
- **tools**: Mail accounts, Notebook, Memory and Designs, under the divider. Artifacts is a tab of the
  Notebook (`PLACE_FAMILIES` in `places.ts`, drawn by `PlaceTabs`).
- **tabs**: Board, Bots, Agent map, Agent conversations, Artifacts. They have no icon: they are tabs of
  their place, and Ctrl+K lists them.
- **settings**: the gear at the rail's foot. GitHub and Mail accounts are places, not Settings pages
  (`SETTINGS_PAGES` in `Settings.tsx` leaves them out), so they open without the Settings frame;
  Settings › Connections lists them and opens them as pages.

With the list hidden (`look.sidebar` is `rail`) the bots stand on the rail as their faces; a click opens
the bot's chat.

The **list** beside the rail holds New chat and the conversations (`ConversationList`): **Pinned** first,
then **Chats**, newest first. A chat is pinned from its row's menu: `chat_pin` sets `ChatSummary.pinned`,
which the service keeps in the chat's row, so every window agrees. The search button shows the filter and
the grouping: by project (folders and topics), status or date. Each row is one line (`RowLine`): the
conversation's face (`chatFace`: a bot's chat in its bot's colour, a box's in its box's, any other grey),
its title, bold while it has news, and at the right how long its agent has worked ("0:42"), "question"
while it waits on you, or when it last moved. A thin bar at the row's left edge is blue while it works and
amber while it waits.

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
