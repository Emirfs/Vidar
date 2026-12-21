# How can a turn be undone after a restart?

A checkpoint is what a turn changed, with the files' contents from before, so the Undo button under the
turn can put them back. Until now it had two gaps: it only saw files changed by Vidar's own file tools
(`ToolContext.beforeWrite`), never what a shell command changed, and it lived in the engine's memory, so a
restart, or a run's agent being released, lost it.

## 1. A picture of the folder, in Vidar's own git store
`packages/harness/src/shadow.ts`. A **shadow repository** is a git object store under the service's data
folder (`<data>/snapshots/repos/<hash of the folder>`), with its own index. Every git call names it with
`GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE`, so the folder's own `.git` (history, index, stash, hooks) is
never read or written, and a folder that is not a git repository works the same. The user's and the
system's git configuration are switched off (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`, `core.fsmonitor=false`),
so nothing of theirs runs.

- `track()` asks git which files changed since the last picture (`ls-files --others --modified
  --exclude-standard`), adds them and writes a tree: the picture is a tree id.
- The folder's `.gitignore` files apply, plus `.git`, `node_modules`, virtual environments, caches and
  `*.log`. A file over 8 MB is left out.
- `diff(before, after)` lists added, modified and deleted files with their line counts (`--numstat`).
- `restore(tree, paths)` checks the paths out of the old picture and deletes those it did not have.

## 2. A turn between two pictures
`packages/harness/src/checkpoints.ts`. As a turn starts, the engine pictures its working folder
(`beginTurn`); as it ends, again (`endTurn`). The difference is the checkpoint, shell changes included.
What the pictures cannot hold (a file in another folder, an ignored file such as `.env`, a big file) still
comes from `beforeWrite`, as before, and its old content is stored as a git blob.

The first picture of a folder takes seconds (measured on 2026-12-18: 3.4 s for this repository's 1 007
files, 5.9 s for a checkout holding 60 worktrees), so it runs in the background and that first turn keeps
only what tools wrote. Later pictures only add what changed: 110–340 ms each, measured on the same folders.
The store for this repository took 12 MB.

Not pictured: the home folder and a drive's root (chats start in the home folder), and a folder with more
than 30 000 files or 512 MB at its first picture (remembered in the store, so it is not walked again).
Those keep tool-only checkpoints. All three limits are provisional.

## 3. On disk, by session
Each session (a chat or a run, by its id) has `<data>/snapshots/sessions/<id>.json`: its checkpoints, their
state (kept, undone, dropped), the folder and the turn's start picture, and blobs for the tool-only files.
A ref (`refs/vidar/<checkpoint>`) keeps each start picture from git's cleanup; undoing or dropping a
checkpoint deletes it, and `git gc --auto` tidies in the background. A session keeps at most 200
checkpoints (provisional).

The service points the harness at the folder once (`setSnapshotRoot`, `server.ts`). `keptCheckpoints(id)`
tells the service which checkpoints can be undone without the agent running, so the Undo button stays after
a restart (`ChatSummary.undoable`, `RunSummary.undoable`). Undo then starts the chat's agent at rest
(`ChatManager.undo`) or wakes the run's (`RunManager.undo`), which reads the same file and puts the files
back; later checkpoints are undone first, as before.

## 4. When something fails
No git, a git call that fails or takes over a minute, a folder too large: that turn's checkpoint is the
tool-only one, as before this change. Without a snapshot folder (the harness's own tests, a second PC's
worker) everything stays in memory.

## 5. What it does not do
- A file the owner changed during the turn, in his editor, is part of the turn's checkpoint and is undone
  with it.
- A nested git repository inside the folder (a worktree, a submodule) is pictured as a link, not as files.
- The stored contents are in the data folder, `.env`-like files a tool changed included, like the in-memory
  snapshots were before.
