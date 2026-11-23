# Fork comparison: inspection versus operation

Baseline: Fork's [published Mac and Windows feature overviews and screenshots](https://git-fork.com/). **Listed** means the vendor advertises the capability, not that we installed or tested that edition. **Not listed** is not evidence of absence. Cockpit status below refers to the **Projects → Inspect** surface, not shell commands an agent could run.

| Surface | Fork for Mac | Fork for Windows | Cockpit inspector | Missing to match |
| --- | --- | --- | --- | --- |
| Commit list, history and graph | Listed | Listed | Paginated commits, parent IDs and tree navigation | Branch lanes, file/folder history and search |
| Working directory and commit view | Listed | Listed | Index vs. working tree status | Side-by-side text and image diffs; line/hunk staging and unstaging; commit, amend, recent messages |
| Branches, tags, remote refs | Listed | Listed | Local and remote-tracking refs | Checkout, create/delete refs and remotes, fetch/pull/push |
| Integration and rewriting | Listed | Listed | No operations | Merge, conflict resolver, cherry-pick, revert, interactive rebase and squash |
| Blame and revision tree | Listed | Listed | Browse a commit's folders and object IDs without checkout | File content at revision and line attribution |
| Stashes and reflog | Listed | Listed | Separate lists, subject and ref transitions | Stash changes in graph, preview/apply/drop, recover a commit |
| Submodules | Listed | Listed | Dirty state in status | Inspect nested repo, initialize/update and change tracked commit |
| Repository manager | Listed | Listed | Register a folder and inspect it | Recent repository manager with statistics and workspace overview |
| Create/clone/add | Listed as a group | Not listed as a group | Register an existing local folder | Create/clone and error recovery |
| Git-flow and Git LFS | Listed | Listed | No dedicated interface | Workflow operations and large-file state |
| GPG | Listed | Not listed in Windows overview | Not exposed | Verification, signing identity and errors |
| GitHub notifications | Vendor highlights feature; per-platform detail unspecified | Same | Issues, pull requests, files, reviews, checks and quota read on demand | Account notification stream and read state |

The local worktree list is useful but does not establish parity for operating linked checkouts. Reflog records ref updates, not every user or agent action. No installed Fork edition was used as an acceptance oracle. Before enabling a write action, test it in a disposable repo and compare its working tree, index and refs with Git; a matching button or screenshot is not sufficient.
