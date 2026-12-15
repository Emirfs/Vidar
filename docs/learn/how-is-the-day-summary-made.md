# How is the day summary made?

At the end of a day you want to know what happened: which projects you worked on, what the boxes did, what
moved in Jira. Home shows one day like that: a line from its summary, and folded under it ("Bugünün akışı") everything
the summary was written from. The service side is `TodayManager` in `apps/service/src/today.ts`; Home shows it through
`apps/desktop/src/DayFlow.tsx`.

## 1. Collecting a day

A day is local time, midnight to midnight (`dayRange`). `collect(day)` reads only what Vidar already keeps,
by time range, through `db.day` (`dayStore` in `apps/service/src/db.ts`):

- **Your conversations.** Prompts and answers from your runs and chats. The query picks only the rows whose
  event starts with `{"kind":"message"` and cuts each text to 2,000 characters, so big tool results never
  leave the database.
- **Agents' messages.** `agent_message` events, each once, from the sender's side.
- **Commits.** The folders worked in that day come from the runs and chats above and from the ledger's
  `usage` rows. Each folder is turned into its repository root (`git rev-parse --show-toplevel`), then
  `git log --all --since --until` runs once per repository. Prompts in a subfolder are shown under the
  repository's root, so a project's work sits together.
- **Boxes.** Every box's events of the day, except heartbeats and samples (an index on `device_events.at`
  makes this one query across all boxes), incidents opened or resolved that day, and each device home's
  `journal/<day>.md` (`DeviceHomes.journalOf`).
- **Jira.** Synced issues that changed that day, plus `jira_activity`: `JiraManager` writes a row there
  whenever a comment is posted, a transition is made, or the assignee or fields change (by you or by an
  agent); one that was taken back drops out. Jira itself keeps no "what I did today" list.
- **GitHub.** Your own pull requests, from `gh search prs --author @me`. This is read only, and the day goes
  on without it when `gh` is not installed.
- **Reports** made that day.

The list is capped at 1,500 items, newest kept.

## 2. Who writes the summary

The lead bot writes it, the same way it writes the morning report (see
`how-does-the-team-report-and-reach-me.md`). `make(day)`:

1. Collects the day. An empty day writes nothing and says so.
2. If a lead bot is on, it is woken with the day's material (`leadPrompt`). The material is grouped by folder,
   box, Jira, GitHub, agents' messages and reports, and cut to about 24,000 characters (a section that does
   not fit becomes a count). The lead is asked for plain Turkish with a heading per project and per box, and
   hands the text in with the `report` tool, `op publish, id day:<day>`. The server sends ids starting with
   `day:` to `TodayManager.publish` instead of `Reach`.
3. If there is no lead, or it has not answered within 20 minutes (`LEAD_WAIT_MS`, checked by `tick` every
   minute), the service keeps `plainSummary`: what happened, counted and grouped, so the day is never empty.

The ask waiting for the lead is stored (`today_settings.pending`), so a restart does not lose it. Summaries
are kept per day in `day_summaries`; making one again replaces the day's.

## 3. When

- **On demand:** "Prepare the summary" ("Özeti hazırla") in the fold sends `today_make`.
- **Every day:** after the set time (18:00 unless you change it), today's summary is made once by itself.
  `lastAuto` remembers the day, and the switch in the fold turns this off.
- **In the morning report:** with "Put the previous day's summary in the morning report" on (off by
  default), `Reach` adds yesterday's summary to its morning report (`morningExtra`).

When today's summary is ready, an inbox item of kind `day` says so. Through the inbox it reaches your phone
and the gateways, which send it under the same switch as reports.

## 4. The page

The page asks for a day with `today_get` and gets a `today` view back: the summary, the items, whether a
summary is being made, the settings and the days that have summaries. While a summary is being made, every
owner window gets the view again, so the button shows "Preparing…" everywhere. The arrows and the date picker
move between days. The filter chips show how many items of each kind there are. Long prompts, answers,
messages and journals are folded until clicked, and a conversation's item opens that conversation. Today has
the sidebar spot; the older Overview page is still in Ctrl+K.
