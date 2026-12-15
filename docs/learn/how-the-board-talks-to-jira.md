# How does the Jira page talk to Jira?

Vidar asks Jira what is assigned to you every few minutes, keeps a task for each issue, and writes back
only when you (or an agent you approved) tell it to. The Jira page reads Jira's own board each time it
opens. Jira never calls Vidar.

## Logging in without a password

Jira Cloud accepts an *API token* instead of a password: a long random string you create at
id.atlassian.com. Every request carries `Authorization: Basic <base64 of "e-mail:token">`. `JiraClient` in
`apps/service/src/jira.ts` builds that header once and adds it to each `fetch`. The token lives in Windows'
credential store under `jira:main`; the database only knows the site, the e-mail and the settings, so a
copied database file leaks nothing. Errors are written by Vidar (`Jira answered HTTP 404: …`), never by
echoing the request, so the token cannot slip into a message.

## Asking what is assigned to you

Jira has a small query language, JQL. `JiraManager.sync` sends

```
assignee = currentUser() AND (statusCategory != Done OR resolved >= -14d)
```

to `/rest/api/3/search/jql`. Jira answers one page at a time with a `nextPageToken`; `search` follows the
tokens until `isLast`. That happens when the service starts, every 5 minutes (the Jira page's Connection changes it),
and when you press Sync on the Jira page or run "Sync Jira now".

## Turning an issue into a task

For each issue `#mirror` finds the task linked to it in the `jira_issues` table (by Jira's numeric id,
because the key `ABC-12` changes when an issue moves project) or creates one. Jira's fields win: title,
description, priority. Your fields stay yours: folder, engine, model, labels. A new task's folder comes from
the project's default folder (the Jira page's Connection), so its runs work in the right repository.

Every status in Jira belongs to one of three *categories*: To Do, In Progress, Done. The category picks the
column. The column only follows Jira when the category *changes*, so a card you moved to Review stays there
until someone moves the issue on in Jira.

An issue that drops out of the search keeps its task, marked "no longer assigned". These tasks are Vidar's
own copy for runs and hand-offs; they never show on the shared task board.

## Jira's own board

Jira Software (the part of Jira with boards and sprints) has a second API, `/rest/agile/1.0`. When the
Jira page opens, `JiraManager.board` asks it:

1. `/board?projectKeyOrId=ABC`: the project's boards. The page shows the one you picked in its board list
   (kept in the `jira` settings row), else the first *scrum* board.
2. `/board/{id}/configuration`: the columns, in the board's order. Each column lists the *status ids* it
   holds, so "Devam Ediyor" and "İncelemede" can be two columns even though both are In Progress. An issue
   goes to the column holding its status id (`placeIssues` in `jiraBoard.ts`); a status no column holds is
   left off, as in Jira.
3. A scrum board: `/board/{id}/sprint?state=active`, then `/sprint/{id}/issue` for each active sprint.
   Issues of finished sprints are never asked for, so they never show. A kanban board: `/board/{id}/issue`
   with `statusCategory != Done OR resolved >= -14d`.

"Only mine" adds `assignee = currentUser()` to the query. The backlog (`/board/{id}/backlog`) is read only
when you open its section under the board, so it never mixes into the columns.

An issue someone else has has no task in Vidar: it opens in the side panel by its key, read only, without
an assignment. If the agile API answers 404, the site has no Jira Software, and the page shows your own
issues in columns named after their statuses instead.

## Descriptions and comments: ADF

Jira stores rich text as ADF, a JSON tree: a `doc` holds `paragraph`s, which hold `text` nodes with marks
like `strong`. `adfToMarkdown` in `adf.ts` walks that tree and writes Markdown (headings, lists, code,
quotes, links, mentions, tables), which the app shows with its usual Markdown view. `markdownToAdf` goes
the other way when you post a comment.

## Moving a card means a transition

Jira does not let you set a status directly: from each status it offers *transitions* ("Start progress",
"Resolve"), each naming the status it leads to. When you drop a card on a column of the Jira page, the app
asks `/issue/{key}/transitions` what is allowed and keeps the ones that lead to one of the column's status
ids:

- exactly one: Vidar applies it and reads the issue back;
- several: nothing happens yet, and the app shows a small menu to pick one;
- none: the move is refused with what Jira does offer, and the card stays.

## The agent and Jira

Vidar's own agent gets two tools from `packages/harness/src/jira.ts`: `jira_issue` reads the issue and its
latest comments; `jira_comment` posts one. The harness only sees a `JiraAccess` object the service hands it,
never the token. `jira_comment` always stops for your approval, and the approval card (or the Telegram
message with buttons) shows the exact text. "Draft a comment with AI" on the task page starts such a run in
the task's folder: it reads the card, looks at the repository, and proposes a short progress comment.

Claude Code and omp runs do not have these tools; they see the issue only through the task's prompt.
