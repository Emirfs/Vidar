# How does a pull request reach the installed app?

In six steps: it is opened, its checks pass, it is merged into `main`, a release pull request carries it,
merging that pull request tags a release and builds the installer, and the app here updates to that
release. The GitHub page's first tab, My pull requests, shows where each of your pull requests is on that
way. How the last two steps work is in [How does Vidar update itself?](how-does-vidar-update-itself.md).

## What it reads

The desktop sends `github_prs`; the answer comes back on the ack (`githubPrs`). `PrTimeline`
(`apps/service/src/pr-timeline.ts`) reads GitHub through your own `gh` login and never writes:

- `gh search prs --author @me` finds the repositories you opened pull requests in over the last 14 days.
  With Vidar's repository and the repositories of your saved projects (their `origin`), at most 12 are read.
- `gh pr list --author @me` in each of them gives the pull requests, their checks
  (`statusCheckRollup`), the review decision and whether they conflict.
- In Vidar's repository only: the release pull requests (release-please's branch), the releases
  (`gh release list`), and the release workflow's runs (`gh run list --workflow release.yml`).

The reading is kept in memory for two minutes. The page asks again every two minutes while it is open, and
Refresh reads GitHub now.

## Which release a pull request went into

Merging the release pull request tags `main` as it is at that moment. So a pull request merged at time *t*
is in the oldest release whose release pull request was merged after *t* (`releaseFor`). When no release
was merged after it, the open release pull request will carry it. The release workflow's run for the
release pull request's merge commit builds the installer, so that run's result is the installer's state.

A release is installed here when the running service's version is that version or newer. The service
remembers when it first ran each version (`prs:installs` in `github_state`). That is where a pull request's
bar turns solid. The version it ran when it first kept this list came earlier, at an unknown time, so it
gets no install time.

## The stages

Each pull request is in one stage:

| Stage | When |
| --- | --- |
| Needs you | open with a failed check, a run held for approval, changes requested or a conflict; or in a release whose installer failed |
| Open | open, nothing waiting on you |
| Merged, not in a release | merged into Vidar's `main`, no release merged since |
| In a release, not installed | released, and this computer runs an older version |
| Installed | this computer runs that release or a newer one |
| Merged | merged in a repository whose releases Vidar does not follow |

A pull request closed without merging is left out.

## The view

`PrTimeline.tsx` shows one row per pull request, grouped by stage. Each row has its title, number and
repository, the chips that say what is going on, and a bar on a time axis. The bar has one stretch each for
open, merged, released and installed. The axis starts a little before your oldest pull request, at most 14
days back, and ends just after the Now line. A row that needs you has one button: the failed check, the
held run on GitHub, or the failed build.

Clicking a row opens it beside the list: the steps so far with their times, every check, Open on GitHub and
the release pull request. When the page is narrower than 1000 px, it opens under the row instead. On a phone
(under 720 px) the axis is left out.
