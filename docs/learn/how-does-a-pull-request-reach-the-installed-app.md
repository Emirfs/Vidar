# How does a pull request reach the installed app?

In five stages: it is opened, its checks (CI) pass, it is merged into `main`, a release pull request
carries it into a release, and the app here updates to that release. The GitHub page is a board of one
repository's pull requests (Vidar's unless you pick another) showing where each one is on that way. How the
last stage works is in [How does Vidar update itself?](how-does-vidar-update-itself.md).

## What it reads

The desktop sends `github_prs` with the repository; the answer comes back on the ack (`githubPrs`).
`PrTimeline` (`apps/service/src/pr-timeline.ts`) reads GitHub through your own `gh` login and never writes:

- `gh pr list --repo <repo> --state all` gives every author's pull requests updated in the last 14 days:
  their checks (`statusCheckRollup`), the review decision and each reviewer's latest review, whether they
  conflict, who opened them, their head branch and commit, and the lines and files they change (the three
  most changed are kept).
- `gh api user` gives your login once, so the page knows which pull requests are yours.
- `gh search prs --author @me` and your saved projects' `origin`s give the repositories offered in the
  picker, with Vidar's always first.
- For Vidar's repository only: the release pull requests (release-please's branch), the releases
  (`gh release list`) and the release workflow's runs (`gh run list --workflow release.yml`).

Each repository's reading is kept in memory for two minutes. Every window of yours reads the picked
repository again every two minutes, which keeps the count on the rail's GitHub icon current; ↻ reads
GitHub now.

## Which release a pull request went into

Merging the release pull request tags `main` as it is at that moment. So a pull request merged at time *t*
is in the oldest release whose release pull request was merged after *t* (`releaseFor`). When no release
was merged after it, the open release pull request will carry it. A release pull request is in its own
release. The release workflow's run for the release pull request's merge commit builds the installer, so
that run's result is the installer's state.

A release is installed here when the running service's version is that version or newer. The service
remembers when it first ran each version (`prs:installs` in `github_state`), the time shown under Installed.

## Where it stands

`prSteps.ts` puts each pull request at one stage of the track and says what stands there:

| Stage | What stands there |
| --- | --- |
| Open | a draft |
| CI | checks running, a run held for approval (yours to approve), or a failed check |
| Merged | a conflict, changes asked for, a review the branch requires, or nothing: ready for you to merge |
| Release | on `main` waiting for the next release, its installer being built, or that build failed |
| Installed | the release is out and this computer runs an older version: update to get it |

Through every stage, it is installed. A repository whose releases Vidar does not follow stops at Merged.
A pull request closed without merging is left out. What waits for you is every pull request ready to merge
or with a run to approve, and one release to install.

## The board

`PrBoard.tsx` shows one row per pull request: the face of the bot working its branch (`vidar/<handle>/…`
from `github_checkout`, `bot/<handle>` for an engineer's own copy), else a truck for a release pull request,
a bot's head for an app like dependabot, or a plain face for a person; the title without its Conventional
Commits type, the number, the track, the one thing at its stage (Merge, CI 1/2, the failed check's name,
draft), and how long since it last moved. The rows fall in three groups: Pending (open), On the way (merged,
with the release they wait for and how it goes) and Installed here (folded until opened). My own (yours,
your bots', Vidar's app's and the release pull requests), Still open and This week filter them, each with
its count. A repository whose releases Vidar does not follow has Merged instead of Installed here.

j/k or the arrows move through the rows and Esc lets go. The selected one is a tab of the right panel: the
big track with its times, what comes next in one sentence, the checks, the files with their added and
removed lines, the reviews, and Open on GitHub, Go to the chat (the bot's) and Merge.

## Merging from the page

Merge sends `github_pr_merge` with the head commit the board showed. The service merges through Vidar's
GitHub App, the same path a bot's `github_merge` takes, squashing, and GitHub refuses when the head moved
or branch protection is not met. When the app is not set up or not installed on that repository, the page
opens the pull request on GitHub instead and says so. Agents cannot send `github_pr_merge`: they merge with
`github_merge` when their job says so.
