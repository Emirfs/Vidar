# Jira Cloud on the board: REST with an API token, polling, Jira owns its fields

The owner tracks work in Jira Cloud and already reads it through a Tern plugin (`todo-jira`). cockpit's
board should show the issues assigned to them, let them comment and change status from cockpit, let
cockpit's agent read an issue and leave a comment, and run agents in the repository each issue is about.

## 1. Jira Cloud's REST API v3 with the owner's API token

cockpit's `JiraClient` (`apps/service/src/jira.ts`) calls the REST API over `fetch` with Basic auth (e-mail
and API token), the same calls the Tern plugin makes: `/myself`, `/search/jql` (page tokens), `/issue/{key}`,
`/issue/{key}/comment`, `/issue/{key}/transitions`. No SDK and no new dependency: a few calls and a small
ADF ↔ Markdown converter (`adf.ts`) cover it.

- **Credentials:** site, e-mail and token are one JSON entry in the OS credential store under `jira:main`.
  The token never reaches SQLite, a frame, a log or an error message; a redirect is refused so the header
  cannot follow it elsewhere. Settings › Jira can import the e-mail and token from the Tern plugin's
  `~/.jira_token.txt` (two lines), read by the service on its own computer only.
- **Why not OAuth 2.0 (3LO):** it needs an Atlassian developer app with a registered callback, and cockpit
  has no public address to receive it. An API token is what the user already has, and it can be revoked at
  id.atlassian.com at any time.

## 2. Polling, not webhooks

The service searches `assignee = currentUser() AND (statusCategory != Done OR resolved >= -14d)` on start,
every few minutes (5 by default) and on demand ("Sync Jira now"). Webhooks would need a public HTTPS address
and an admin to register them; polling a few dozen issues every five minutes is well within Jira's limits.
The board can lag Jira by up to one interval; anything the user does in cockpit re-reads the issue at once.

## 3. One task per issue; Jira owns its fields

Each issue becomes a task, linked in `jira_issues` by Jira's issue id (the key changes when an issue moves
to another project).

- **Jira's:** title, description (ADF shown as Markdown), priority, and the status with its category. A
  client's `task_set` cannot change them; the next sync overwrites them.
- **cockpit's:** folder (from the project's default folder, editable per task), engine, model, account and
  labels.
- **Columns:** To Do → Todo, In Progress → In progress, Done → Done. Backlog and Review are cockpit's: the
  user (or a run's turn) can put a Jira task there, and it stays until Jira's status category changes. A
  card enters Jira's columns only through a transition: one transition into the column is applied; with
  several the user picks; with none the move is refused with what Jira offers.
- **Out of scope:** an issue that leaves the search (reassigned, or done more than 14 days ago) keeps its
  task, marked "no longer assigned". Removing a Jira task while the issue is still assigned brings it back
  at the next sync.

## 4. The agent comments only with approval

cockpit's own engine gets `jira_issue` (read the issue and its recent comments) and `jira_comment` through a
narrow `JiraAccess` the service hands it (`packages/harness/src/jira.ts`); the harness never sees the
credentials. Only the owner's runs and chats get them while Jira is connected; a run of a Jira task uses its
issue by default, and any explicit key must be an issue in the synced scope. Every `jira_comment` needs the
user's approval, in the app or with Telegram's buttons, and the approval shows the exact text that will be
posted (at most 3,000 characters, so it fits one Telegram message). "Draft a comment with AI" starts such a
run in the task's folder; it leaves the task's column alone.

Claude Code and omp have no Jira tools: their runs of a Jira task get the issue key, title and description in
the prompt only.

## Consequences

- **Every write is in the owner's name.** Comments and transitions appear in Jira as the token's account.
- **The board can be up to one interval behind Jira.** "Sync Jira now" and opening a task page read it at once.
- **A Jira write that times out may still have happened.** The error says so; the user checks the issue
  before trying again.
- **One Jira site and account per cockpit.** Members of the team never see the connection and cannot use
  any Jira request.
