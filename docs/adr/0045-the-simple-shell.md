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
