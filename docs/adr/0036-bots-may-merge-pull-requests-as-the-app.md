# Bots may merge pull requests as the app

ADR 0034 gave Vidar its own GitHub App but no tool that merges: a reviewer bot could read, comment and
review, and a person had to press Merge. The owner wants a reviewer bot that also takes the initiative to
merge a pull request it has reviewed, and wants that merge to show as the app (`<slug>[bot]`), not as the
owner. The owner's repositories already protect their default branch: no direct pushes, and a required CI
check must pass before anything merges.

## Decision

- **`github_merge`** (`packages/harness/src/github.ts`) merges a pull request through
  `GithubAccess.merge`, which the service implements as `PUT /repos/{owner}/{repo}/pulls/{number}/merge`
  with the installation token. It takes `method` (`squash` by default, `merge` or `rebase`), an optional
  `sha` and an optional commit `title`.
- **The reviewed head guards the merge.** `github_read` shows a pull request's head SHA; the model passes it
  as `sha`, and GitHub refuses (409) when new commits came after the review.
- **GitHub stays the guard.** Branch protection, required checks and required reviews are enforced by
  GitHub, not by Vidar. When GitHub refuses (405: a required check is missing or failing, a review is
  missing), the tool fails with GitHub's own reason and the rules tell the model to report it, never to
  work around it.
- **It asks like posting.** A merge waits for the owner by the bot's `github.post` setting, like comments
  and reviews: `ask` (the default) asks every time, `own` lets it go. Approving a pull request still always
  asks. The same repository check applies: a bot reaches only the repositories ticked on its page.
- **Still no deleting.** No tool deletes a branch or a repository or changes settings. A merged branch is
  removed only if the repository's own "Automatically delete head branches" is on.
- The rules say: merge only when the job says so, after reading the pull request with its checks green,
  and never a pull request of one's own.

## Consequences

- A reviewer bot set to post on its own can merge without the owner; the owner's protection rules on
  GitHub decide what can be merged at all. A repository without branch protection has no such guard.
- The app needs contents and pull requests write, which ADR 0034 already grants; no permission changes.
- The pull request's page shows `<slug>[bot]` as the one who merged it.
