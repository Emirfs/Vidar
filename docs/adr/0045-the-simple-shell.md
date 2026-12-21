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

## Amendment (2026-12-18): Home's summary in the sidebar, the right panel a viewer

The owner asked for the fixed sections of the right panel to go: Document, Plan and Home stood there
whether he needed them or not. Home should show smaller at the foot of the left panel and grow when there
are notifications. Documents and the like should open in the side panel the way an artifact does.

- **Home's summary.** Home left the right panel: there is no Home tab, and `HomeCards` and `UsageBars`
  only draw the board. `SideHome.tsx` puts a summary of Home at the foot of the sidebar's list: under the
  conversations, under the notes list, and in the phone's drawer. While nothing needs the owner it is one
  quiet row, "Home" with "N working" or "Nothing waits". While something does, it grows by itself into a
  short list of notices (three, then "and N more"), each with who and what on two lines and a dot: amber
  for what waits, red for a Health error, a hollow amber ring for a Health warning. Its head carries an
  amber count of what waits and a second count of Health's items. It shrinks again once they are answered.
  A click opens the Home page (`{ page: "home" }`); while the Home board is on screen the summary stays
  small. A notice (`sideNotices.ts`) is everything in Home's Waiting for you lane (`waitingFor`: a
  conversation's approvals and questions as one line per conversation, goals in review, held agent
  conversations, stopped bots, open incidents, box faults, budgets, a downloaded update) and every Health
  item, errors before warnings. Agents at work and finished answers are not notices. The rail keeps its
  Home icon with its badges. With the list out of sight (the sidebar hidden, or the phone's drawer closed)
  the tab strip's sidebar button carries the waiting count.
- **Right panel.** A viewer, not a row of tabs (`RightPanel.tsx`, its store `panelViews.ts`). Whoever owns
  something to show beside the panes offers it as a view while it is on screen (`publishPanelViews(owner,
  views, front)`), and `showPanelView(id)` opens one. The panel is on screen only while a view is open:
  nothing is fixed, there are no tabs, and nothing is remembered across restarts (the localStorage keys
  `vidar.rightPanel` and `vidar.rightPanel.tab` are no longer used). ✕ closes the view and tells its owner
  (`closePanel`, the view's `onClose`). Ctrl+. (`right-panel`) and the tab strip's right-panel button
  (`togglePanel`) hide what is open, else bring back what was closed last, else open the first view on
  offer, the focused pane's first. The button is disabled while nothing is on offer. A view's id is
  `<scope>/<name>` (`chat:<id>/doc`, `crew/talk`, `github/pull`, `usage/who`, `file/doc`), so one
  conversation's document never opens on another conversation. A view that goes away with its owner (a
  chat switch, a page left) closes and does not come back by itself. A view may draw its own head with the
  ✕ in it (`bare`, as the artifact view does) and may ask for a wider column for reading (`wide`:
  `clamp(470px, 44%, 760px)`, else 470 px). On a phone the panel is still a sheet over the chat. The Crew
  page (`crew/talk`, `crew/bot`), the GitHub board (`github/pull`) and the Usage page (`usage/who`) offer
  their views as before.
- **A conversation's views** (`ConversationPanel.tsx`, ids from `conversationViews.ts`, which replaced
  `panelTabs.ts`). Changes (`ChangesTab.tsx`), opened by a file chip under an agent turn. Document
  (`ArtifactPanel`), opened by an artifact card; its head holds the title, Preview or Code, copy, download
  and ✕ in one row. Flow (`WorkflowPanel.tsx`, the Flow panel), opened by the Flow button on the plan
  line. Every conversation on screen offers its own views, the focused pane's first, each only while it
  has something to show. None opens by itself, with one exception: a new artifact arriving in the focused
  conversation opens on itself, as in Claude.
- **The plan** has one place: the line above the message box (`Plan` in `RunView.tsx`, editable in a
  chat). The right panel has no Plan tab. The Flow panel is an on-demand view of the tool calls under each
  step, opened from the plan line's Flow button.
- **Markdown files.** One `.md` file opened (double-clicked in Windows, dropped on the window, or "Open a
  Markdown file…" in Ctrl+K) opens in the right panel beside what is on screen (`openDocs` in `App.tsx`,
  view `file/doc`). "Open in a tab" in its head moves it into a doc pane (`{ page: "doc", path }`). A link
  to another Markdown file inside it replaces it there. A file already open in a tab is shown in that tab,
  and several files opened at once still get a tab each. The panel's document is kept in memory only: it
  is gone after a restart, unlike a doc tab.
- **Usage bars.** They are no longer always in view beside the chat (they stood at the foot of the panel's
  Home). They stay on the Home board, the Usage page and the status bar's plan line.
- Amends the two 2026-12-15 amendments. Their "Right panel" bullet no longer holds, nor does "While the
  Home page is on screen the right panel leaves its Home tab out" with what follows it, nor "the panel's
  ⤢" as a way to the Home page. The tab strip's right-panel toggle no longer shows the waiting count. "A
  fresh workspace and a new window start on a new chat, with Home in the panel beside it" no longer holds:
  they start on a new chat, with Home's summary at the foot of the sidebar's list. No protocol change.
