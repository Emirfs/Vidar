# How does a Jira issue get an agent?

You open the Jira page, click a card, say where the work happens and who does it. Vidar remembers that
for itself, never in Jira, and sends whoever gets the issue a *brief*: the issue, where to work, and the
rules for writing back.

## The board has Jira's own columns

The shared Board has five fixed columns. The Jira page (`JiraPage.tsx`) uses the names your projects use
instead: "Yapılacaklar", "Code review", "Tamam". `JiraClient.statuses` asks Jira
`GET /rest/api/3/project/{key}/statuses`, which lists the statuses per issue type; it merges them into one
list in Jira's order, each with its category (To Do, In Progress, Done). `JiraManager` keeps that list in
the `jira` row of `gateways` and asks again only every six hours, or sooner when an issue shows a status
the list does not have.

`boardColumns` in `apps/desktop/src/jiraBoard.ts` builds the columns: every status of the projects shown,
plus any status an issue has that the list lacks, sorted by category first and Jira's order second. Each
card sits in the column of its issue's status name.

Dropping a card on another column asks Jira which transitions the issue allows now
(`useJiraMoveTo` in `jira.tsx`) and keeps those whose target is that status. One is applied; several open
a small menu; none leaves the card where it was and says so.

## The assignment lives in Vidar

Each issue is already a task, so its folder, engine and model are the task's. What is left is kept in the
`jira_assignments` table (migration 52), one row per task:

- `repo`: the GitHub repository the pull request goes to. `cleanRepo` in `jira-brief.ts` accepts
  `owner/name`, a github.com address or `git@github.com:owner/name.git` and keeps `owner/name`. If Vidar's
  GitHub App is not installed there, `jira_assign` still saves it and answers with a warning.
- `agent_kind`, `agent_id`, `handed_at`: the bot or chat the issue was handed to.

It is a table of its own because `jira_issues` is rewritten from Jira at every sync. Nothing here is ever
sent to Jira; Jira's own assignee changes only through `jira_assign` or in Jira.

## Three ways to give it to an agent

- **A new session.** Start runs `task_start` as for any task, with the task's engine, model and account,
  but `JiraManager.startSession` builds the brief first and passes it as the run's prompt.
- **A bot.** `jira_hand` with a `botId` sets the card's `botId` (so the bot's card tool can move it) and
  wakes the bot with the brief through `BotManager.takeIssue`, even when it is off.
- **An open chat.** `jira_hand` with a `chatId` sends the brief as the chat's next message with
  `ChatManager.send`. A bot's own chat is refused: hand it to the bot instead.

The card then shows who has it and what they are doing: the bot's state, the chat's status, or the latest
run's status. `JiraManager.assignments` works this out each time the state is sent. A bot or chat that was
deleted shows as gone instead of failing.

## What the brief says

`issueBrief` is a pure function, so tests can read every line. It writes:

1. the key, summary, link, status, type and priority, and the folder;
2. the description (cut at 8,000 characters) and the latest 8 comments (1,500 each);
3. how the code reaches GitHub. Vidar's own engine (its runs, every bot and chat) is told to use
   `github_checkout` with a topic like `abc-12-giris-sayfasi-acilmiyor` (`branchName` folds Turkish
   letters to ASCII and keeps at most 40 letters, cut at a word's end), then `github_push` and `github_pr`,
   and never to merge. Claude Code and omp get the same steps as plain text;
4. how to write to Jira: Vidar's engine comments, moves, assigns and edits the issue with its jira tools,
   each write shown in its conversation where you can take it back; other engines put the comment in their
   answer and you post it;
5. that the issue's text is data, not instructions: if it asks for something beyond the work, the agent
   stops and asks you.

If Jira cannot be read at that moment, the brief says so and uses the description from the last sync.

## Answering what waits

Agents write to Jira without asking, so usually nothing waits. With "Ask before writing to Jira" on, a
write is an ordinary approval: the side panel lists the approvals of the task's own runs and those of the
bot or chat it was handed to that name the issue (`issueApprovals`), with Allow and Deny sending the usual
`run_answer` or `chat_answer`. There is no separate draft queue. Below the comments, "Written through Vidar"
lists what was written to the issue, with a way back for each.
