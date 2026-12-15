# The simple shell

The owner used the installed app for a week (0.4.0) and said it plainly: too many places and tabs, pages
added just to be added, walls of text, nothing feels finished. Hiding pages behind Ctrl+K is not
simplifying: a page you cannot see does not exist for you. Useless pages go; useful ones merge.

What he does every day: talks to a box's bot, watches boxes, works the Jira sprint and approves an agent's
comment, runs a coding agent in a folder, chats, gives bots long goals, checks things from the phone, keeps
an eye on spend and plan limits, and uses the Git client.

## Decision

### 1. Removed pages

| Page | Why it goes | Where its use went |
| --- | --- | --- |
| Overview (`overview`) | Counters and lists repeated from other places | Home |
| Runs (`runs`) | A second list of the conversations the sidebar already lists | Sidebar › Chats; approvals on Home |
| Inbox (`inbox`) with Project messages | A list of news that mostly pointed elsewhere | Home's rows, each with its buttons |
| Today (`today`) | A page for one line of reading | Home's day line and its "Today's flow" fold |
| Field overview (`operations`) with its reports | A dashboard of what Field and Home already show | Field (one page, under Boxes once it has records); open incidents on Home |

The components, their styles and Turkish lines are deleted. The service keeps everything that feeds the
gateways and the phone: inbox items, rooms, the day collector and its summary, reach (reports, quiet hours,
escalation). The ringing banner for a critical incident nobody took up stays above every page
(`EscalationAlert.tsx`).

A stored layout, a layout template or an old notification that names a removed page opens **Home** there:
`PaneView` maps `overview`, `today`, `runs`, `inbox` and `operations` to `{ page: "home" }` before it
checks the view (`REMOVED_PAGES` in `packages/protocol/src/layout.ts`). Protocol 94.

### 2. Home

A new page kind `home`, where a fresh workspace starts. A greeting with the owner's name; one plain line of
the day (the first line of its summary, else what was counted) with the day's flow folded under it; then
**What waits for you**: one row per thing, the agent's face, a title line, one detail line and its buttons
in place: approvals (Allow/Deny; a Jira comment draft says Send/Deny) and questions of runs and chats, goals
in review (Approve), conversations the loop guard held (Let it continue/Drop), stopped bots (Try again), open
incidents and box faults (Open the box), budgets past 80 %, a downloaded update (Restart). Nothing waiting is
one calm line. Under it, the team as faces with a state word; a click opens the bot's chat. The status bar's
"working · need you" opens Home, and its count is Home's.

### 3. The sidebar

New chat, then **Home** (with the count of things waiting), **Boxes** (each box as a row with its face and
state, and **Field** under them once the field has records), **Jira**, **GitHub**, **Usage**; the
conversations under **Chats**; at the foot a **Tools** row of icons (Mail, Designs, Memory, Notebook,
Artifacts), **Settings** and you. The collapsed rail shows the same in icons (each box as its face, Chats
opening the sidebar). The group headings and the More menu are gone. Pages that belong to a place are its
tabs: Board beside Jira; Bots, Agent map and Agent conversations beside Boxes.

### 4. Faces

A bot or a box wears a face (`Face.tsx`): a soft tile in its colour with two eyes; the eyes look aside while
it works and close while it sleeps or its box is offline, a corner dot in the state's colour (live, attention,
grey).

## Consequences

- Amends ADR 0043 §4 and its 2026-12-15 amendment: the sidebar has no groups or More menu; the places are
  the list above.
- Amends ADR 0012 §2: the inbox stays stored and still drives the gateways, but no page lists it; Home is
  where the owner answers what waits.
- Usage (`spend`) is a place of its own, no longer a Settings section.
- Requests without a page now: `inbox_read`, `inbox_archive`, `room_send`, `room_read`, `room_retract`,
  `room_membership`, `report_make`. Their service code stays for the gateways and agents.

## Amendment (2026-12-15): the rail and list, the tab strip and the right panel

The owner approved a unified design (Birleşik): Atölye's sidebar, Kontrol's cards beside the chat.

- **Sidebar (§3).** Two columns. A 56 px **rail** is always there: the logo; Home (its badge the waiting
  count), Boxes (Field under it once the field has records), Jira, GitHub, Usage; a divider; Mail accounts,
  Notebook (Memory and Artifacts are its tabs) and Designs; the bots as faces while the list is hidden;
  Settings at the foot. Beside it a 244 px **list**: Vidar with a filter button and a collapse button, New
  chat, **Pinned** (`ChatSummary.pinned`, `chat_pin`, a column on the chat; Pin and Unpin in a row's menu),
  then **Chats**, newest first; the filter button shows the filter and the grouping (project, status, date).
  A row is one line: the conversation's face (`chatFace`, a box's or bot's chat in its colours), its title
  (bold while it has news), and at the right how long its agent works, "question" while it waits on you, or
  when it last moved; a thin bar at its left edge is blue while it works, amber while it waits. The box rows
  and the Field row under Boxes, the Tools row and the profile menu are gone: a box's chat is a row with its
  face, Boxes and its tabs list the boxes, and the theme is in the palette and Settings. `Preferences.look.
  sidebar` picks full (rail and list), rail or none; Ctrl+B goes round the three. On a phone both columns
  are a drawer over the chat, opened from the tab strip.
- **Tab strip.** The layout's tab bar is always shown, one tab per open chat or page, each with its state:
  a spinner while it works, an amber dot while it waits on you, ✓ when it finished unseen. At its right the
  1/2 toggle (two splits the focused pane, one closes the other), the Look button (`LookPopover`, no longer
  in the status bar) and the right panel's toggle with the waiting count while the panel is closed. A chat
  opened from the sidebar or a Home card shows its tab if it has one, else gets a tab of its own; an empty
  new chat in the focused pane takes it instead (so "two" then a click fills the second pane).
- **Right panel.** One per window (`RightPanel.tsx`; open flag and tab in localStorage), beside the panes.
  Home is its first tab, always there: Home's compact cards with the usage bars at their foot. ⤢ widens Home
  into the board over the panes, with "Back to the chat · Esc"; ✕ or Ctrl+. (`right-panel`, rebindable:
  `KeyCombo` takes a period) closes it. The rail's Home opens and closes it. Other tabs come from
  `publishPanelTabs`: the focused conversation's Changes (its files with their diffs, Undo, Commit in a
  project), Document (its artifacts with a v1 v2 v3 switch) and Plan (the Flow panel, while the agent keeps
  a plan), each there while it has something to show and closable until that changes. They replace the
  conversation's own side column (ADR 0043), its Flow strip and focus; the thread's file chips and
  artifact cards open them. On a phone the panel is a sheet over the chat.
- **Pane header.** A conversation's face, its title and folder, and a pill with its turn's time while it
  works ("question" while it waits).
- A fresh workspace and a new window start on a new chat, with Home in the panel beside it. Protocol 100.

## Amendment (2026-12-15): Home is a page again, and every pane has a way back

The owner used 0.7.0 on his own data: there was no Home screen (the rail's Home only toggled the panel),
the board over the panes and the panel's Home showed the same cards twice, Memory had no place on the rail,
GitHub opened inside Settings, and an opened Jira issue had no way back.

- **Home.** The rail's Home opens the Home page (`{ page: "home" }`) like any place: the board of three
  columns, every card in view (the Done lane is not cut on the board). The panel's ⤢, Ctrl+K, the status
  bar's count and a notification about what waits open the same page. The board over the panes is gone.
  While the Home page is on screen the right panel leaves its Home tab out; with no other tab it stays
  away (its open flag kept, the toggle showing the waiting count) until the page goes.
- **Memory** is a place on the rail again, under Notebook; Artifacts stays Notebook's tab.
- **GitHub and Mail accounts** are pages of their own, not Settings pages: no Settings frame around them;
  Settings › Connections still lists them and opens them.
- **A pane's Back** (`paneHistory.ts`): ← at the left of the pane header, Ctrl+[ (`back`, rebindable) and
  the mouse's back button. A page may register a step of its own (`usePaneBack`), undone first: an open
  Jira issue closes back to the board. Otherwise the pane shows its previous view (leaving an empty new chat
  does not count), scrolled where it was. Kept in memory per window, never in the layout. An open Jira
  issue also has ← Back with Esc in its head, which stays in view while a narrow pane scrolls; the Jira page
  keeps its project, "only mine" and last board while the window lives, so coming back finds the sprint.
