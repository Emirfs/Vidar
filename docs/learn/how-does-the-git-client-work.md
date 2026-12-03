# How does the Git client work?

Open **Settings → Projects** and choose **Git** on a project or a repository found on the computer, press Ctrl+K and pick **Git: <name>**, or pick a repository in the composer's folder chip and press the **Git** chip beside it. The name at the top switches to another repository. The pane looks like Fork, with the commit graph taking the whole pane. **History** and **Local changes** (staging and committing) switch at the top. The sidebar button shows the branches beside the graph, or as a drawer over it when the pane is narrow; the choice is remembered. Clicking a commit opens its files and diff below the graph: drag the bar above it to resize, Esc or × closes it. Only the owner can open it.

## Reading the branches

Each branch keeps one colour: its line in the graph, its badge on its tip commit and its dot in the sidebar are the same colour, so a name and its line read as one. A local branch level with its remote shows the remote inside its badge (`main | origin`) instead of a second badge. Names with a folder (`feature/login`) are grouped under the folder; the current branch is marked **current**, and ↑/↓ count the commits to push and to pull. Clicking a branch scrolls the graph to its tip.

The lanes are laid out in `GitClient.tsx` (with `graphRows` from `GitLanes.ts`) rather than inside the graph, so the sidebar can ask which colour each branch's tip got.

## Reading

The page asks the service with `git_read` (`packages/protocol/src/git.ts`). `apps/service/src/git.ts` answers four questions:

- **overview**: the current branch, every local branch with its upstream and ahead/behind counts (`for-each-ref … %(upstream:track)`), remote branches grouped by remote, tags (annotated ones peeled to their commit), stashes, worktrees, `git status`, and whether a merge, rebase, cherry-pick or revert is waiting (the files Git keeps in the `.git` folder while it waits, such as `MERGE_HEAD`).
- **log**: one page of 200 commits of every branch, remote branch and tag, `--date-order`, so a child always comes before its parents. `skip` asks for the next page; with a `path` it is that file's history (`--follow`).
- **commit**: message, author, parents and the files changed against the first parent.
- **diff**: one file's unified diff, already split into hunks and numbered lines (`parseDiff`).

The graph never has a fixed length. `GitGraph.tsx` draws only the rows on screen (each row is 28 px, placed by its index) and asks for the next page when the end comes near, so a history of 100 000 commits scrolls like one of 100.

## Drawing the lanes

`graphRows` in `GitLanes.ts` walks the commits top to bottom with a list of "lanes", each waiting for one commit. A commit takes the lane that waits for it (or a free one, if it is a branch tip nobody waited for). Every lane that waited for it ends at its dot; its first parent continues its lane, and each other parent (a merge) gets a lane of its own, or joins one already waiting for it. Each row keeps only its own line pieces: top half into the dot, bottom half out of it. The row draws them as an SVG, so a virtualized list needs nothing from rows above.

## Changing

Every button is a `git_run` with an `action` such as `merge`, `push` or `stash_save`. The service turns it into argument arrays and starts `git` with `Bun.spawn`: never a shell, branch and tag names checked against Git's own rules and passed after `--end-of-options`, so `--orphan` stays a name. Hooks run as they would in a terminal and Git may use your credential helper, but nothing waits for a terminal: `GIT_TERMINAL_PROMPT=0` and `GIT_EDITOR=:` (Git keeps its prepared message for merges and continues).

There is no timeout. Instead each run carries an `opId` the page chose; **Cancel** sends `git_cancel`, and `GitOperations` aborts that command (on Windows `taskkill /t` also ends `git-remote-https` or ssh under it). What Git printed comes back in the ack and shows above the graph, with `user:password@` in URLs masked.

Destructive steps ask first, in the page: discarding changes, amending, deleting a branch or tag, a hard reset, a force push (always `--force-with-lease`, so Git refuses if the remote moved since your last fetch). Staging, hunks, resolving a conflict by side and committing still go through the inspector's `project_git`.
