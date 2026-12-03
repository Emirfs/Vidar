# How does Vidar find the git repositories on my computer?

You never have to type a repository's path. Open the folder chip under the message box and every git repository on the computer is listed under **Repositories**; type part of its name to narrow the list.

## The walk

`RepositoryScanner` in `apps/service/src/repository-scan.ts` walks the disks in the background:

- **Where it starts.** On Windows, every local fixed disk (`C:\`, `D:\`…). `defaultScanRoots` asks Windows for the disks of type "fixed" (`Win32_LogicalDisk`, `DriveType=3`), so network shares, CD drives and USB sticks are left alone. Elsewhere it starts at the home folder. `VIDAR_PROJECT_ROOTS` (separated like `PATH`) replaces all of this with your own list.
- **How deep.** Six folders below a root, so `C:\Users\me\Documents\GitHub\team\repo` is found.
- **What counts.** A folder with a `.git` inside. A `.git` file counts too: that is a worktree or a submodule. The walk does not go into a repository it found, so a repository's own `node_modules` or submodules never fill the list.
- **What it skips.** Hidden folders (`.cache`), system folders (`$Recycle.Bin`, `Windows`, `Program Files`, `ProgramData`, `AppData`) and build or package folders (`node_modules`, `dist`, `target`, `venv`). Links and junctions are not followed, so `Documents and Settings` cannot send the walk in circles.
- **How fast.** Sixteen folders are read at a time with `fs/promises`, so the service keeps answering meanwhile. A ceiling of 200 000 folders stops a huge disk from keeping it busy.

## Kept between starts

The last list is written to `repositories.json` in Vidar's data folder. When the service starts, the list is there at once; the walk runs again right away and every 30 minutes. Only when the list changes does the service send the app a new state, where it arrives as `suggestions`.

## Opening one in the Git client

The Git client works on projects, so a found repository becomes a project the first time you open it there (`useOpenRepository` in `apps/desktop/src/repositories.tsx` sends `project_add`, then opens the pane). Three ways lead there:

- pick a repository in the folder chip: a **Git** chip appears beside it and opens the Git client next to the chat;
- **Git** on a repository under Settings › Projects, or **Git: name** in Ctrl+K;
- the repository's name at the top of the Git client is a switcher: pick another repository and it opens in the same pane, like Fork's repository list.

Splitting a pane mounts its start screen again, which would forget the folder you just chose. `leaveStart` and `takeLeftFolder` in `apps/desktop/src/newStart.ts` carry it over when the new screen appears within two seconds.
