# How does the repository inspector read Git?

Projects → Inspect sends `project_inspect` with a view and the commit, path or text that view needs. `apps/service/src/repository.ts` runs one read-only Git command with fixed arguments, then turns its output into rows. No shell runs, nothing is written, and Git's stderr is never passed on, because remote URLs and credential helpers can contain secrets.

| View | Git command | What a row is |
| --- | --- | --- |
| History | `log --all --date-order --format=%H…%P…%T` | A commit with its full id, parents and tree |
| Commit | `show --format=… <commit>` | One line of the message or patch |
| File changes | `diff HEAD -- <path>` | One patch line with its old and new line number |
| Blame | `blame --porcelain <commit> -- <path>` | One line of the file with the commit, author, date and summary that last changed it |
| Search | `grep -F -e <text> <HEAD> --` | A matching line in a tracked file at HEAD |

**Arguments.** The protocol rejects any path that starts with `-` or `/`, has a drive letter, a backslash or `..`. Each path comes after `--`, so it cannot become an option or leave the work tree. Search uses `-F -e`, so the text is a literal pattern even when it looks like an option. `git grep` exits with 1 when nothing matches; `command(…, noMatchExit)` treats only that code as an empty result.

**Lanes.** The history graph is drawn in the app (`lanes()` in `RepositoryInspector.tsx`) from each row's parent ids. A lane waits for the commit it points to: ● marks a commit, ◆ a merge, and │ a branch whose next commit is further down. The lanes start again on every page of 30 commits, so a branch that crosses a page boundary begins as a new lane.

**Pages.** Lists come in pages of 30 rows. Diff and blame come in pages of 200 lines.

## The writes it allows

`project_git` (owner only) makes one of three local changes through `changeRepository`:

| Change | Git command |
| --- | --- |
| Stage a file | `git add -- <path>` |
| Unstage a file | `git restore --staged -- <path>`, or `git rm --cached` before the first commit, when there is no HEAD to restore from |
| Stage or unstage one hunk | `git apply --cached [--reverse] <patch file>`, using the file header and that hunk from `git diff` (or `git diff --cached`) |
| Take one side of a conflict | `git checkout --ours\|--theirs -- <path>`, then `git add -- <path>` |
| Commit what is staged | `git commit -q -m <message>` |

**Hunks.** A hunk is named by its position among the file's hunks and its exact `@@` header line, both as the inspector showed them. Before applying, the service reads the same diff again. If the hunk at that position now has a different header, because the file changed in between, the change is refused, so a different hunk is never staged. Conflicted files show a combined diff (`diff --cc`) and never offer hunks; they are resolved as a whole.

A commit with nothing staged is refused before Git runs. The repository's hooks and identity settings apply as they do for the user, and a refusal is reported in plain words without Git's output. Nothing is fetched, pushed, amended or rebased.
