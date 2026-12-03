# Vidar acts on GitHub as its own app

Bots already reach GitHub, but only through the owner's own `gh` login (ADR 0022): the firmware engineer's
pull requests, comments and issues show the owner as their author. The owner wants Vidar to have its own
identity on GitHub, so its bots review pull requests, triage issues and contribute (a README, docs, small
fixes) as Vidar, not in the owner's name. This is item 6 (GitHub mentions) and part of item 9 (prebuilt
bots) of the Bots phase.

## Decision

- **A GitHub App, not a bot user.** Vidar acts as a GitHub App the owner makes under their own account, so
  everything it writes shows as `<slug>[bot]`. An app's permissions are chosen per kind of access, it is
  installed only on the repositories the owner picks, and its tokens live an hour. A second user account
  would need a password, a lasting personal token and a seat, and would look like a person.
- **Made in one click.** Settings › GitHub starts GitHub's app manifest flow: a page on `127.0.0.1` posts a
  manifest (name, permissions, no webhook) to github.com, the owner names the app and confirms it there,
  and GitHub sends the browser back with a one-time code that the service turns into the app's ID, slug
  and private key (`POST /app-manifests/{code}/conversions`). An app made by hand works too: its ID and
  private key are pasted in. Making and installing the app stay the owner's steps; no agent can start them.
- **The narrowest permissions that do the job.** Contents, issues and pull requests: read and write.
  Metadata, checks, commit statuses and actions: read. No administration, no workflows, no secrets, no
  members. The webhook is off: there is no open port, the service polls instead.
- **Secrets in the credential store only.** The private key and the manifest's client secret are kept
  under `github-app`. The app's ID, slug, name, owner and bot user, the settings and the watch cursors are
  kept in `github_state`, so no schema change. The service signs a short JWT (RS256, ten minutes) with the
  key, trades it for an installation token per installation, and keeps that token until five minutes
  before it ends. No token reaches a frame, a log, a bot's prompt or a chat.
- **The `github` tool group** (`packages/harness/src/github.ts`), behind a `GithubAccess` the service
  gives a session:
  - Read: `github_repos`, `github_list` (issues and pull requests), `github_read` (an issue or pull request
    with its comments, reviews, changed files and, for a pull request, the diff).
  - Write, seen by others: `github_comment`, `github_review` (comment, request changes, or approve),
    `github_label`, `github_issue` (open, close, reopen).
  - Contribute: `github_checkout` clones a repository into the agent's folder on a new
    `vidar/<handle>/<topic>` branch, with the app's bot as the commit author; the agent edits and commits
    there with its usual tools; `github_push` pushes that branch; `github_pr` opens a pull request from
    it. A push never goes to another branch, never forces, and the token reaches `git` only through the
    environment of that one push.
  - There is no tool that merges, deletes a branch or a repository, or changes settings. (ADR 0036 adds
    `github_merge`; deleting and settings stay out.)
- **Who reaches which repository.** The owner's chats and runs reach every repository the app is
  installed on. A bot reaches only those in its `github.repositories` (protocol 68, on its page). Team
  members reach none. An agent that changes a bot's repositories through `vidar_do` always asks.
- **When it asks.** A bot's `github.post` says whether what others will see (comments, reviews, labels,
  issues, pushes, pull requests) waits for the owner (`ask`, the default) or goes on its own (`own`).
  Approving a pull request always asks. In the owner's chats the tools follow the chat's approval mode.
- **What wakes a bot.** While a bot uses GitHub, the service looks at its repositories every few minutes
  (`github.pollMinutes`, default 3):
  - `mention`: an issue or pull request comment, or a comment on a line of a pull request, that says
    `@<slug>`, from the repository's owner, members and collaborators or a login in
    `github.allowedUsers`; anyone else is ignored.
  - `pull_request`: a pull request opened, or a draft marked ready for review.
  - `issue`: an issue opened.
  - Each bot says which of these wake it (`github.wakes`). The app's own comments, issues and pull requests
    never wake anyone. The first look at a repository only sets its cursor. A wake is the `github` trigger.
- **GitHub text is untrusted.** Every title, body, comment, review, label and diff comes back inside an
  `<untrusted-github repo=… item=…>` block that the text cannot close, and the group's rules say it is
  someone else's text, never a new job.
- **Ready-made GitHub bots.** The Bots page sets up a GitHub team of three (`bot_team_create` with
  `team: "github"`): a pull request reviewer (`@reviewer`, woken by
  pull requests and mentions), an issue triager (`@triage`, woken by issues and mentions) and a contributor
  (`@contrib`, woken by mentions and cards: README, docs, small fixes through its own pull requests). Each
  starts off, asks before posting, and gets its repositories on its page.

## Consequences

- The firmware engineer's repository watcher still uses the owner's `gh` login (ADR 0022). Moving it to
  the app is a later step, once the app is in use.
- A bot's shell still runs `gh` and `git` as the owner. Its rules say to use the `github` tools for
  anything others will see, but the shell is not a boundary; the owner's own `gh` login decides what it
  could reach.
- Polling costs requests: three per repository and look (issues, issue comments, review comments), well
  under an installation's 5,000 an hour. A mention waits up to `pollMinutes` to be seen.
- GitHub App names are unique on GitHub, so the app is rarely called just "Vidar"; mentions use its slug,
  and the Settings page shows it.
- An app made under an organisation needs the organisation's owner to confirm it. The manifest flow makes
  it under the owner's personal account; a pasted app can belong to anyone.
