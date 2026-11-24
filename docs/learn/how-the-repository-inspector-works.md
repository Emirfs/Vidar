# How does Cockpit inspect a repository?

Open **Settings → Projects**, add a working folder, and choose **Inspect**. Changes shows the Git index and working tree separately; History lists commits across refs, including short parent IDs. Branches and tags also lists remote-tracking refs. Navigate with Previous and Next. Refresh asks Git again; no network fetch or index write is requested.

In **History**, choose **Browse** on a commit. Each folder reads the children of its immutable Git tree object, not files from the current checkout. File mode distinguishes symlinks and submodule entries; neither is followed. **Back** returns to the previous folder or history page. A tree listing is not a blob preview or blame view.

**Worktrees** shows linked checkout paths, attached branches or detached heads, and lock/prune information. **Stashes** lists saved changes without applying them. **Reference updates** reads Git's local reflogs across refs; it is not an audit log of every operation. Clone, fetch and pull descriptions omit remote details. No `gh` login is needed for any of these views.

The GitHub view is a separate read. It resolves `origin` as a GitHub.com HTTPS or SSH repository, then asks the service computer's `gh` client for issues and pull requests, including closed ones. It does not copy login credentials into the app or send raw Git remotes or command errors to clients. Log in with `gh` on the service computer to see private repositories you may access. Only the workspace owner can inspect a saved project. Nothing in this inspector stages, commits, pushes or publishes anything.

Choose **Inspect PR** for changed files, review decisions and excerpts, check runs or legacy commit statuses. Checks and statuses are looked up against the current PR head SHA, not your local branch. An empty view means GitHub returned no entries, not that CI passed. **GitHub API quota** shows remaining API requests and reset times for the `gh` login, not model tokens. No data is fetched until a view opens or refreshes.

`project_inspect` in `packages/protocol` selects a project ID, a view and a page. `apps/service/src/repository.ts` runs Git and `gh` with fixed argument lists through `spawnText` (`git-process.ts`), with no deadline or output limit; `apps/desktop/src/RepositoryInspector.tsx` ignores obsolete replies when switching views. A 30-entry page is a window on the current repository, not a frozen snapshot: new commits or issues may change later pages. For branches, merges, pushes and the drawn graph, use the Git client (`how-does-the-git-client-work.md`).
