# How does the engineer bot work on code?

The firmware engineer bot (`@engineer`) fixes the code behind the boxes the way a developer would. It works
on its own copy and leaves yours alone. `EngineeringManager` (`apps/service/src/engineering.ts`) sets that
up and keeps an eye on GitHub for it.

## Its own working copy

On the engineer bot's Repository tab (Bots › the engineer, `BotRepository.tsx`) you give it a repository:

- **A local git folder:** Vidar runs `git worktree add` into the bot's folder on a `bot/<handle>` branch.
  The bot shares the repository's history but has its own checkout and branch, so your working tree and
  current branch never change.
- **A GitHub `owner/name`:** Vidar clones it into the bot's folder (`gh repo clone`) and creates the same
  branch.

The bot then works in that copy (it becomes its folder), and the repository's GitHub name is read from the
`origin` remote. A folder that is not a git repository is refused; give its GitHub name instead.

## What the watcher looks at

Once you turn the watcher on, every 5 minutes it uses your own `gh` login to check three things:

- **CI on the main branch** (`gh run list`):
  - Each workflow's latest finished run counts.
  - A failure opens a "CI failed on main: build" incident and hands it to `@engineer` (to the lead when the
    engineer is off).
  - A later success resolves it.
  - Two failing workflows are two incidents.
- **Pull requests from `bot/` branches** (`gh pr list`): when one is merged or closed, its bot is woken
  ("[GitHub] Your pull request #4 … was merged"). For a firmware change it then builds the release and hands
  the rollout to `@tech`. A pull request seen for the first time is only remembered (in `github_state`), so a
  restart does not wake anyone again.
- **Issues for lasting incidents** (off unless you turn it on): an incident open for 2 hours, or seen 3 times,
  gets a GitHub issue with its title, box and evidence. A site's customer and contact details are never in
  it. When the incident is resolved, Vidar closes the issue with what fixed it.

You can also have Jira cards that come onto the board handed to the engineer automatically.

## How the bot uses it

The `repo` tool shows the bot its working copy, CI and pull requests. It reads a failing log with
`gh run view <id> --log-failed`, fixes the code, runs the tests, and opens a pull request from its branch with
`gh pr create`. It links that pull request to the incident.
