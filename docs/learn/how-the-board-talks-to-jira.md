# How does the Board talk to Jira?

Vidar asks Jira what is assigned to you every few minutes, keeps a task for each issue, and writes back
only when you (or an agent you approved) tell it to. Jira never calls Vidar.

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
and when you press Sync on the board or run "Sync Jira now".

## Turning an issue into a task

For each issue `#mirror` finds the task linked to it in the `jira_issues` table (by Jira's numeric id,
because the key `ABC-12` changes when an issue moves project) or creates one. Jira's fields win: title,
description, priority. Your fields stay yours: folder, engine, model, labels. A new task's folder comes from
the project's default folder (the Jira page's Connection), so its runs work in the right repository.

Every status in Jira belongs to one of three *categories*: To Do, In Progress, Done. The category picks the
column. The column only follows Jira when the category *changes*, so a card you moved to Review stays there
until someone moves the issue on in Jira.

An issue that drops out of the search keeps its task, marked "no longer assigned".

## Descriptions and comments: ADF

Jira stores rich text as ADF, a JSON tree: a `doc` holds `paragraph`s, which hold `text` nodes with marks
like `strong`. `adfToMarkdown` in `adf.ts` walks that tree and writes Markdown (headings, lists, code,
quotes, links, mentions, tables), which the app shows with its usual Markdown view. `markdownToAdf` goes
the other way when you post a comment.

## Moving a card means a transition

Jira does not let you set a status directly: from each status it offers *transitions* ("Start progress",
"Resolve"). When you drop a Jira card on Done, `move` asks `/issue/{key}/transitions` what is allowed and
keeps the ones that lead into the Done category:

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
